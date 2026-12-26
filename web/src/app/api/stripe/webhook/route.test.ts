// Unit tests for POST /api/stripe/webhook
//
// Added after the 2026-08-06 zenya@zenyatech.com.au incident, where the Stripe
// webhook endpoint was missing `checkout.session.completed` and paid Founding
// 100 + credit pack orders silently failed to grant entitlements. These tests
// exist to (a) fail loudly if any of the five checkout SKUs stops writing the
// row it's supposed to, and (b) prove that replaying an event does NOT double
// grant.
//
// The webhook route pulls in a lot of live infra (Supabase, Stripe, dataroom
// seeding, reseller integration). We stub every side-effect at the module
// boundary so this file exercises only the router-level branching + the
// idempotency contract.
//
// SKUs covered per assignment:
//   1. founding50           — subscription plan grant (writes app_users.plan)
//   2. credit_pack          — one-off credit purchase (calls grantCredits)
//   3. founder_package      — Startup Package (grantCredits + startup_package_purchases)
//   4. trust_report         — Path A report_order (writes report_orders + revenue_events)
//   5. svi_analysis         — per-analysis paywall (writes svi_accounts, svi_analysis_usage)
// Plus: replay of the same event.id → claim returns duplicate:true → no side
// effects fire twice.

import { describe, it, expect, vi, beforeEach } from "vitest";
import type Stripe from "stripe";

// ---------- Module-level mocks (must be declared before importing route) -----

vi.mock("server-only", () => ({}));

// Supabase: return a chainable proxy that resolves any terminal await to
// { data: [], error: null } and records every .from(table) call. Each mocked
// terminal method (insert / update / upsert / select / eq / …) returns the
// same chain so awaits at any depth resolve cleanly. Tests observe writes
// through the recorded fromCalls / insertCalls / upsertCalls arrays.
type Row = Record<string, unknown>;
const fromCalls: string[] = [];
const insertCalls: Array<{ table: string; row: Row | Row[] }> = [];
const updateCalls: Array<{ table: string; row: Row }> = [];
const upsertCalls: Array<{ table: string; row: Row | Row[] }> = [];
// Per-(table, opKind) preset responses. opKind is one of:
//   "select"  — chain started with .select() (used to look for existing rows)
//   "insert"  — chain started with .insert()
//   "update"  — chain started with .update()
//   "upsert"  — chain started with .upsert()
// Default when no preset is present: { data: null, error: null } → the code
// path treats it as "no existing row" for select, and "no data back" for
// insert. Tests can preset e.g. selectResponses.set("report_orders:insert",
// { data: { id: "order-new-1" }, error: null }).
const selectResponses = new Map<
  string,
  { data: unknown; error: null | { code?: string; message?: string } }
>();

function makeChain(table: string): unknown {
  const chain: Record<string, unknown> = {};
  let opKind: "select" | "insert" | "update" | "upsert" | "delete" | null = null;
  const terminal = (method: string) => (...args: unknown[]) => {
    if (method === "insert") {
      insertCalls.push({ table, row: args[0] as Row });
      opKind = "insert";
    } else if (method === "update") {
      updateCalls.push({ table, row: args[0] as Row });
      opKind = "update";
    } else if (method === "upsert") {
      upsertCalls.push({ table, row: args[0] as Row });
      opKind = "upsert";
    } else if (method === "select" && opKind === null) {
      opKind = "select";
    } else if (method === "delete" && opKind === null) {
      opKind = "delete";
    }
    return chain; // still awaitable + chainable
  };
  for (const m of [
    "select", "insert", "update", "upsert", "delete",
    "eq", "in", "gte", "lt", "lte", "gt", "neq", "is", "contains", "or",
    "order", "limit", "range", "single", "maybeSingle", "head",
  ]) {
    chain[m] = terminal(m);
  }
  // Make the chain a thenable so `await supabase.from(x).select(...)` resolves.
  chain.then = (resolve: (v: unknown) => unknown) => {
    const key = `${table}:${opKind ?? "select"}`;
    const preset = selectResponses.get(key) ?? selectResponses.get(table);
    resolve(preset ?? { data: null, error: null });
    return chain;
  };
  return chain;
}

const supabaseMock = {
  from: (table: string) => {
    fromCalls.push(table);
    return makeChain(table);
  },
};

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseAdmin: () => supabaseMock,
}));

// Stripe: only used by the webhook module for subscription lookups + plan-id
// mapping. We keep the SDK out of the tests entirely.
const stripeSessionsRetrieve = vi.fn();
const stripeSubscriptionsRetrieve = vi.fn();
const stripeSubscriptionsCancel = vi.fn();
const stripeSubscriptionsList = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: () => true,
  getStripe: () => ({
    // No session or invoice of ours by default: another site's payment.
    checkout: { sessions: { retrieve: stripeSessionsRetrieve, list: async () => ({ data: [] }) } },
    invoicePayments: { list: async () => ({ data: [] }) },
    subscriptions: { retrieve: stripeSubscriptionsRetrieve, cancel: stripeSubscriptionsCancel, list: stripeSubscriptionsList },
  }),
  STRIPE_PRICE_MAP: {
    founding50: "price_founding50_TEST",
  },
  // G18-D: the subscription.updated handler reconciles the add-on; none of
  // the fixtures here carry the Equity add-on price.
  isShareMgmtAddonPrice: () => false,
}));

// G37 D36: the follow-up consent recorder (dynamically imported by the guest handler).
const checkoutConsentMock = vi.hoisted(() => vi.fn(async () => "recorded"));
vi.mock("@/lib/guest-analysis/checkout-consent", () => ({ recordCheckoutFollowUpConsent: checkoutConsentMock }));

// Signature verification + idempotency claim.
const verifyWebhookSignature = vi.fn<(raw: string, sig: string) => unknown>();
const receiptFulfill = vi.hoisted(() => vi.fn());
const purchasePreflight = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe/credit-fulfillment", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/stripe/credit-fulfillment")>(),
  fulfillCreditCheckout: receiptFulfill, preflightLegacyCreditPurchase: purchasePreflight,
}));
const claimWebhookEvent = vi.fn<(event: unknown) => Promise<{ duplicate: boolean; inProgress?: boolean }>>();
const markWebhookEventProcessed = vi.fn<(id: string, err?: string) => Promise<undefined>>();
const releaseWebhookEvent = vi.hoisted(() => vi.fn<(id: string) => Promise<boolean>>(async () => true));
vi.mock("@/lib/stripe/verify", async (importOriginal) => ({
  // The real RetryableWebhookError class, so `instanceof` in the route holds.
  RetryableWebhookError: (await importOriginal<typeof import("@/lib/stripe/verify")>()).RetryableWebhookError,
  verifyWebhookSignature: (raw: string, sig: string) => verifyWebhookSignature(raw, sig),
  claimWebhookEvent: (event: unknown) => claimWebhookEvent(event),
  markWebhookEventProcessed: (id: string, err?: string) => markWebhookEventProcessed(id, err),
  releaseWebhookEvent: (id: string) => releaseWebhookEvent(id),
}));

// G37 F1-1: the guest runner start (tracked) — never the real runner here.
const startGuestRunnerMock = vi.hoisted(() => vi.fn(async (_id: string, _source: string) => ({ success: true as const })));
vi.mock("@/lib/guest-analysis/start-runner", () => ({
  startGuestAnalysisRunner: (id: string, source: string) => startGuestRunnerMock(id, source),
}));

const purchaseProofs: unknown[] = [];
// Credit grants — count invocations per SKU test.
const grantCreditsMock =
  vi.fn<(userId: string, amount: number, reason: string, detail: unknown) => Promise<{ ok: boolean }>>();
vi.mock("@/lib/credits", () => ({
  grantCredits: (userId: string, amount: number, reason: string, detail: unknown, proof?: unknown) => {
    if (reason === "credit_pack_purchase") purchaseProofs.push(proof);
    return grantCreditsMock(userId, amount, reason, detail);
  },
  PLAN_CREDITS: {
    founding50: { amount: 100 },
  },
}));

// Plans catalog (only sendPaymentConfirmation reads the returned name).
vi.mock("@/lib/plans", () => ({
  getPlan: (id: string) => ({ id, name: id }),
}));
// DB-backed catalogue — the subscription_created label lookup (W4 P3-c).
vi.mock("@/lib/plans-db", () => ({
  getPlansCached: async () => [
    { id: "founding50", name: "Founding 50" },
    { id: "investor_angel", name: "Scout" },
    { id: "accelerator_starter", name: "Cohort 25" },
  ],
}));

// Email side-effects — no-op in tests, but track that they were fired for the
// right SKUs. Errors are swallowed by the webhook anyway.
const emailMock = {
  sendPaymentConfirmation: vi.fn(async () => ({ ok: true })),
  sendPaymentFailed: vi.fn(async () => ({ ok: true })),
  sendPaymentReceipt: vi.fn(async () => ({ ok: true })),
  sendCreditPurchaseConfirmation: vi.fn(async () => ({ ok: true })),
  sendSubscriptionCancelled: vi.fn(async () => ({ ok: true })),
  sendAnalysisPurchaseConfirmation: vi.fn(async () => ({ ok: true })),
};
vi.mock("@/lib/email", () => emailMock);

// Dynamic import shims for optional side-effects the router `await import()`s.
vi.mock("@/lib/reseller/webhook-refund-integration", () => ({
  handleChargeRefunded: vi.fn(),
  handleChargeDisputeCreated: vi.fn(),
  handleChargeDisputeClosed: vi.fn(),
  handleCreditNoteCreated: vi.fn(),
  handleInvoiceVoided: vi.fn(),
}));
vi.mock("@/lib/audit/log", () => ({
  logUserAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/paywall/report-order-worker", () => ({
  enqueueOrder: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/startup-package/repo", () => ({
  insertPurchase: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/dataroom/seed-templates", () => ({
  seedDataroomTemplates: vi.fn(async () => ({ ok: true, failed: [], uploaded: [] })),
}));
vi.mock("@/lib/gst", () => ({
  splitGst: (cents: number) => ({
    gross_aud_cents: cents,
    gst_aud_cents: Math.round(cents / 11),
    net_aud_cents: cents - Math.round(cents / 11),
  }),
}));
vi.mock("@/lib/reseller/founder-attribution-linker", () => ({
  linkFounderAttribution: vi.fn(async () => ({ ok: true })),
}));

// Money Finder A$3 report (T0242) — the lifecycle is unit-tested in
// src/lib/funding/reports.test.ts; here we only pin the routing contract.
const handleFundingReportCompletedMock = vi.fn<
  (session: unknown, eventId: string) => Promise<{ ok: boolean; reportId: string | null; skipped?: string }>
>();
vi.mock("@/lib/funding/reports", () => ({
  handleFundingReportCompleted: (session: unknown, eventId: string) =>
    handleFundingReportCompletedMock(session, eventId),
}));


// ops alert is only used by the founding50 post-cutover guard's alert path
// (dynamic import). Provide a stub so the cutover test can pin that the alert
// fires without a real network call.
const sendOpsAlertMock = vi.fn<(msg: string) => Promise<void>>();
// G14-S33: server-side money events. Observe calls; never touch the sinks.
const emitCalls: Array<{ name: string; params: Record<string, unknown>; userId?: string | null; source?: string }> = [];
vi.mock("@/lib/analytics/server", () => ({
  emitEvent: (input: { name: string; params: Record<string, unknown>; userId?: string | null; source?: string }) => {
    emitCalls.push(input);
    return Promise.resolve();
  },
  emitEventSafe: (input: { name: string; params: Record<string, unknown>; userId?: string | null; source?: string }) => {
    emitCalls.push(input);
  },
}));

vi.mock("@/lib/ops-alert", () => ({
  sendOpsAlert: (msg: string) => sendOpsAlertMock(msg),
}));

// ---------- Test helpers -----------------------------------------------------

// Build a minimal Stripe.Event of type checkout.session.completed with the
// given metadata + amount_total. We cast through unknown because Stripe's own
// Event type is deeply optional and instantiating a real one adds no coverage.
function buildCheckoutEvent(args: {
  id: string;
  sessionId?: string;
  metadata: Record<string, string>;
  customerEmail?: string;
  amountTotal?: number;
  subscription?: string | null;
  customer?: string | null;
  /** Stripe session.created (unix seconds). Only set by the cutover tests. */
  created?: number;
}): Stripe.Event {
  const obj: Record<string, unknown> = {
    id: args.sessionId ?? `cs_test_${args.id}`,
    object: "checkout.session",
    metadata: args.metadata,
    customer_email: args.customerEmail ?? null,
    amount_total: args.amountTotal ?? 900,
    currency: "aud",
    subscription: args.subscription ?? null,
    customer: args.customer ?? null,
    payment_intent: `pi_${args.id}`,
  };
  if (typeof args.created === "number") obj.created = args.created;
  return {
    id: args.id,
    type: "checkout.session.completed",
    data: { object: obj },
  } as unknown as Stripe.Event;
}

async function invoke(): Promise<Response> {
  const { POST } = await import("./route");
  return POST(
    new Request("http://x/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=stub" },
      body: "{}",
    }),
  );
}

// ---------- Suite ------------------------------------------------------------

beforeEach(() => {
  vi.stubEnv("G30_CREDIT_RECEIPTS", "0");
  vi.stubEnv("G30_CREDIT_PURCHASES_PAUSED", "0");
  receiptFulfill.mockReset().mockResolvedValue({outcome:"completed"});
  purchasePreflight.mockReset().mockResolvedValue({kind:"legacy",proof:{}});
  stripeSessionsRetrieve.mockReset();purchaseProofs.length=0;
  emitCalls.length = 0;
  fromCalls.length = 0;
  insertCalls.length = 0;
  updateCalls.length = 0;
  upsertCalls.length = 0;
  selectResponses.clear();
  verifyWebhookSignature.mockReset();
  claimWebhookEvent.mockReset();
  claimWebhookEvent.mockResolvedValue({ duplicate: false });
  markWebhookEventProcessed.mockReset();
  markWebhookEventProcessed.mockResolvedValue(undefined);
  stripeSubscriptionsRetrieve.mockReset();
  stripeSubscriptionsList.mockReset().mockResolvedValue({ data: [] });
  stripeSubscriptionsCancel.mockReset().mockResolvedValue({ id: "sub_old", status: "canceled" });
  grantCreditsMock.mockReset();
  grantCreditsMock.mockResolvedValue({ ok: true });
  sendOpsAlertMock.mockReset();
  sendOpsAlertMock.mockResolvedValue(undefined);
  handleFundingReportCompletedMock.mockReset();
  handleFundingReportCompletedMock.mockResolvedValue({ ok: true, reportId: "fr-1" });
  for (const fn of Object.values(emailMock)) fn.mockReset();
});

describe("POST /api/stripe/webhook — checkout.session.completed routing", () => {
  it("founding50 subscription: grants plan credits + updates app_users.plan", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_founding50",
        metadata: {
          blockid_user_id: "user-zenya",
          blockid_plan: "founding50",
          blockid_email: "zenya@zenyatech.com.au",
        },
        customerEmail: "zenya@zenyatech.com.au",
        amountTotal: 100,
        customer: "cus_zenya",
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);

    // (a) app_users updated with plan=founding50
    const planUpdate = updateCalls.find(
      (c) => c.table === "app_users" && (c.row as Row).plan === "founding50",
    );
    expect(planUpdate).toBeTruthy();

    // (b) grantCredits called exactly once with 100 credits (PLAN_CREDITS.founding50)
    expect(grantCreditsMock).toHaveBeenCalledTimes(1);
    expect(grantCreditsMock.mock.calls[0][0]).toBe("user-zenya");
    expect(grantCreditsMock.mock.calls[0][1]).toBe(100);
    expect(grantCreditsMock.mock.calls[0][2]).toBe("plan_grant");

    // (c) claim + mark processed exactly once
    expect(claimWebhookEvent).toHaveBeenCalledTimes(1);
    expect(markWebhookEventProcessed).toHaveBeenCalledTimes(1);
  });

  it("credit_pack purchase: calls grantCredits with credit_pack_purchase reason exactly once", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_credit_pack",
        metadata: {
          type: "credit_purchase",
          blockid_user_id: "user-zenya",
          blockid_credits: "10",
        },
        customerEmail: "zenya@zenyatech.com.au",
        amountTotal: 900,
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);

    expect(grantCreditsMock).toHaveBeenCalledTimes(1);
    expect(grantCreditsMock.mock.calls[0][0]).toBe("user-zenya");
    expect(grantCreditsMock.mock.calls[0][1]).toBe(10);
    expect(grantCreditsMock.mock.calls[0][2]).toBe("credit_pack_purchase");

    // revenue_events row inserted with kind=credit_pack + plan_id=null
    const rev = insertCalls.find(
      (c) => c.table === "revenue_events" && (c.row as Row).kind === "credit_pack",
    );
    expect(rev).toBeTruthy();
    expect((rev!.row as Row).plan_id).toBeNull();
  });

  it("founder_package: grants 25 seed credits with package_seed reason", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_founder_pkg",
        metadata: {
          plan: "founder_package",
          blockid_user_id: "user-1",
          project_id: "proj-1",
          blockid_email: "founder@example.com",
        },
        amountTotal: 4900,
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);

    expect(grantCreditsMock).toHaveBeenCalledTimes(1);
    expect(grantCreditsMock.mock.calls[0][1]).toBe(25);
    expect(grantCreditsMock.mock.calls[0][2]).toBe("package_seed");

    // revenue_events with kind=startup_package + planId=founder_package
    const rev = insertCalls.find(
      (c) => c.table === "revenue_events" && (c.row as Row).kind === "startup_package",
    );
    expect(rev).toBeTruthy();
    expect((rev!.row as Row).plan_id).toBe("founder_package");
  });

  // T0247 — the Package's "3 months Founder Radar": app_users.money_radar_until
  // (migration 0319) is stamped now()+90d so can(user, "money_radar") holds
  // for the window via entitlements/timed-grants.
  it("founder_package: stamps app_users.money_radar_until = now() + 90 days", async () => {
    const before = Date.now();
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_founder_pkg_radar",
        metadata: {
          plan: "founder_package",
          blockid_user_id: "user-1",
          project_id: "proj-1",
          blockid_email: "founder@example.com",
        },
        amountTotal: 14900,
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);

    const stamp = updateCalls.find(
      (c) => c.table === "app_users" && typeof (c.row as Row).money_radar_until === "string",
    );
    expect(stamp).toBeTruthy();
    const until = Date.parse((stamp!.row as Row).money_radar_until as string);
    const ninetyDays = 90 * 24 * 60 * 60 * 1000;
    expect(until).toBeGreaterThanOrEqual(before + ninetyDays);
    expect(until).toBeLessThanOrEqual(Date.now() + ninetyDays + 1000);
    // It is only ever widened — the stamp is written next to the seed credits
    // and the purchase row, never instead of them.
    expect(grantCreditsMock).toHaveBeenCalledTimes(1);
  });

  // Review 2026-09-10 #12: a second package EXTENDS the live window —
  // max(existing, now) + 90d — instead of restarting it from now.
  it("founder_package re-purchase: a live money_radar_until is extended by 90 days from its current end", async () => {
    const existing = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(); // 60 days left
    selectResponses.set("app_users:select", { data: { money_radar_until: existing }, error: null });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_founder_pkg_radar_again",
        metadata: { plan: "founder_package", blockid_user_id: "user-1", project_id: "proj-1" },
        amountTotal: 14900,
      }),
    );
    const res = await invoke();
    expect(res.status).toBe(200);
    const stamp = updateCalls.find(
      (c) => c.table === "app_users" && typeof (c.row as Row).money_radar_until === "string",
    );
    expect(stamp).toBeTruthy();
    const until = Date.parse((stamp!.row as Row).money_radar_until as string);
    const ninetyDays = 90 * 24 * 60 * 60 * 1000;
    // 60 days left + 90 = 150 days out, not 90.
    expect(until).toBe(Date.parse(existing) + ninetyDays);
    expect(until).toBeGreaterThan(Date.now() + ninetyDays + 30 * 24 * 60 * 60 * 1000);
    selectResponses.delete("app_users:select");
  });

  it("founder_package: skips the radar stamp (and everything else) when blockid_user_id is missing", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_founder_pkg_nouser",
        metadata: { plan: "founder_package", project_id: "proj-1" },
        amountTotal: 14900,
      }),
    );
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(updateCalls.find((c) => c.table === "app_users")).toBeUndefined();
  });

  it("trust_report (report_order): inserts report_orders + revenue_events(trust_report_5aud)", async () => {
    // The reconciliation branch does `.insert(...).select("id").single()` and
    // expects a real row back. Preset the terminal await for report_orders so
    // the handler proceeds past the insert-verify guard.
    selectResponses.set("report_orders:insert", { data: { id: "order-new-1" }, error: null });

    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_trust_report",
        metadata: {
          bid_scope: "report_order",
          bid_business_id: "biz-1",
          bid_user_id: "user-1",
          bid_sku: "sku_trust_report_5aud",
        },
        amountTotal: 300,
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);

    // Report order inserted (reconciliation path — no pre-existing row).
    const reportRow = insertCalls.find((c) => c.table === "report_orders");
    expect(reportRow).toBeTruthy();
    expect((reportRow!.row as Row).status).toBe("PAID");

    // revenue_events with kind=trust_report_5aud and plan_id null (legacy).
    const rev = insertCalls.find(
      (c) => c.table === "revenue_events" && (c.row as Row).kind === "trust_report_5aud",
    );
    expect(rev).toBeTruthy();
    expect((rev!.row as Row).plan_id).toBeNull();

    // No plan grant, no credit pack for this SKU.
    expect(grantCreditsMock).not.toHaveBeenCalled();

    // G14-S33: server-side GA4 truth — trust_report_purchased (reconciled: the
    // row was re-created from session metadata in this fixture).
    const purchased = emitCalls.find((c) => c.name === "trust_report_purchased");
    expect(purchased).toBeTruthy();
    expect(purchased!.params).toMatchObject({ sku: "sku_trust_report_5aud", gross_aud_cents: 300, reconciled: true, user_id: "user-1" });
    expect(purchased!.params.qa).toBeUndefined();
    expect(purchased!.userId).toBe("user-1");
    expect(purchased!.source).toBe("webhook:stripe");
  });

  // G16-A — a QA purchase (bid_qa stamped by /api/reports/checkout, or a
  // qa-live-* customer e-mail on the session) carries qa:true so the daily
  // funnel never reports it as the first dollar.
  it("trust_report (report_order): trust_report_purchased carries qa:true for a QA buyer (metadata flag or e-mail)", async () => {
    for (const variant of [
      { id: "evt_trust_report_qa_meta", metadata: { bid_qa: "1" }, customerEmail: undefined },
      { id: "evt_trust_report_qa_email", metadata: {}, customerEmail: "qa-live-20260919-0415@blockid.au" },
    ]) {
      selectResponses.set("report_orders:insert", { data: { id: `order-${variant.id}` }, error: null });
      verifyWebhookSignature.mockReturnValue(
        buildCheckoutEvent({
          id: variant.id,
          metadata: { bid_scope: "report_order", bid_business_id: "biz-1", bid_user_id: "user-qa", bid_sku: "sku_trust_report_5aud", ...variant.metadata },
          customerEmail: variant.customerEmail,
          amountTotal: 300,
        }),
      );
      expect((await invoke()).status).toBe(200);
      const purchased = emitCalls.filter((c) => c.name === "trust_report_purchased").pop();
      expect(purchased, variant.id).toBeTruthy();
      expect(purchased!.params).toMatchObject({ user_id: "user-qa", qa: true });
    }
  });

  it("svi_analysis: inserts svi_accounts + svi_analysis_usage rows for a new email", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_svi_analysis",
        metadata: {
          blockid_type: "svi_analysis",
          blockid_email: "buyer@example.com",
        },
        amountTotal: 500,
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);

    const acct = insertCalls.find((c) => c.table === "svi_accounts");
    expect(acct).toBeTruthy();
    expect((acct!.row as Row).email).toBe("buyer@example.com");
    expect((acct!.row as Row).svi_analysis_credits).toBe(1);

    const usage = insertCalls.find((c) => c.table === "svi_analysis_usage");
    expect(usage).toBeTruthy();
    expect((usage!.row as Row).credits_remaining).toBe(1);

    // No credit grant for the per-analysis path.
    expect(grantCreditsMock).not.toHaveBeenCalled();
  });

  it("funding_report (T0242): routes to handleFundingReportCompleted with the event id, records revenue, no credits", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_funding_report",
        metadata: {
          scope: "funding_report",
          funding_report_id: "fr-1",
          sku: "sku_funding_report_3aud",
          email: "founder@example.com",
        },
        customerEmail: "founder@example.com",
        amountTotal: 300,
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);

    expect(handleFundingReportCompletedMock).toHaveBeenCalledTimes(1);
    const [session, eventId] = handleFundingReportCompletedMock.mock.calls[0];
    expect((session as { id: string }).id).toBe("cs_test_evt_funding_report");
    expect(eventId).toBe("evt_funding_report");

    const revenue = insertCalls.find((c) => c.table === "revenue_events");
    expect(revenue).toBeTruthy();
    expect((revenue!.row as Row).kind).toBe("funding_report_3aud");
    expect((revenue!.row as Row).gross_aud_cents).toBe(300);
    expect(((revenue!.row as Row).detail as Row).funding_report_id).toBe("fr-1");

    // Guest paywall: no plan grant, no credit pack, no app_users write.
    expect(grantCreditsMock).not.toHaveBeenCalled();
    expect(updateCalls.find((c) => c.table === "app_users")).toBeUndefined();

    // G14-S33: funding_report_paid emitted server-side for the guest rail.
    const paid = emitCalls.find((c) => c.name === "funding_report_paid");
    expect(paid).toBeTruthy();
    expect(paid!.params).toMatchObject({ paid_via: "one_off", report_id: "fr-1", gross_aud_cents: 300 });
    expect(paid!.source).toBe("webhook:stripe");
  });

  it("funding_report replay: an already-processed row records no second revenue event", async () => {
    handleFundingReportCompletedMock.mockResolvedValueOnce({ ok: true, reportId: "fr-1", skipped: "already_processed" });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_funding_report_replay",
        metadata: { scope: "funding_report", funding_report_id: "fr-1" },
        amountTotal: 300,
      }),
    );
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(insertCalls.find((c) => c.table === "revenue_events")).toBeUndefined();
    expect(emitCalls.find((c) => c.name === "funding_report_paid")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// G25 (2026-09-21) — the paid Cohort Validation Pilot is retired. A session
// still carrying metadata.kind === "cohort_pilot" (none can exist — the
// prices were never minted) is acknowledged and ignored: no plan write, no
// credits, no revenue row, no money event, no fulfilment module.
// ---------------------------------------------------------------------------

describe("POST /api/stripe/webhook — cohort_pilot sessions are ignored (G25)", () => {
  it("a cohort_pilot session → 200 with no app_users write, no credits, no revenue_events row, no checkout_completed; lib/pilots/paid-orders is gone", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_pilot_retired_1",
        metadata: { kind: "cohort_pilot", sku: "cohort_pilot_25", applicants_cap: "25", blockid_user_id: "user-1", blockid_plan: "cohort_pilot_25" },
        customerEmail: "program@uni.edu.au",
        amountTotal: 150000,
      }),
    );
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(updateCalls.find((c) => c.table === "app_users")).toBeUndefined();
    expect(grantCreditsMock).not.toHaveBeenCalled();
    expect(insertCalls.find((c) => c.table === "revenue_events")).toBeUndefined();
    expect(insertCalls.find((c) => c.table === "pilot_orders")).toBeUndefined();
    expect(emitCalls.find((c) => c.name === "checkout_completed")).toBeUndefined();
    expect(emailMock.sendPaymentConfirmation).not.toHaveBeenCalled();
    expect(markWebhookEventProcessed).toHaveBeenCalledWith("evt_pilot_retired_1", undefined);
    const fs = await import("node:fs");
    const path = await import("node:path");
    expect(fs.existsSync(path.resolve(__dirname, "../../../../lib/pilots/paid-orders.ts"))).toBe(false);
    expect(fs.existsSync(path.resolve(__dirname, "../../../../lib/pilots/conversion.ts"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// G14-S33 — customer.subscription.created → subscription_created (GA4 truth)
// ---------------------------------------------------------------------------

describe("POST /api/stripe/webhook — customer.subscription.created (G14-S33)", () => {
  function buildCreatedEvent(overrides: Record<string, unknown> = {}): Stripe.Event {
    return {
      id: "evt_sub_created_1",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_new_1",
          object: "subscription",
          customer: "cus_new_1",
          status: "trialing",
          trial_start: 1_789_000_000,
          trial_end: 1_789_604_800,
          cancel_at_period_end: false,
          metadata: {},
          items: { data: [{ price: { id: "price_founding50_TEST", recurring: { interval: "month" } } }] },
          ...overrides,
        },
      },
    } as unknown as Stripe.Event;
  }

  it("emits subscription_created with the plan resolved from the price map, trialing flag, interval and the user found by stripe_customer_id — no DB writes", async () => {
    selectResponses.set("app_users:select", { data: { id: "user-new-1" }, error: null });
    verifyWebhookSignature.mockReturnValue(buildCreatedEvent());

    const res = await invoke();
    expect(res.status).toBe(200);

    const ev = emitCalls.find((c) => c.name === "subscription_created");
    expect(ev).toBeTruthy();
    expect(ev!.params).toMatchObject({ plan: "founding50", plan_label: "Founding 50", status: "trialing", trialing: true, interval: "month", user_id: "user-new-1" });
    expect(ev!.userId).toBe("user-new-1");
    expect(ev!.source).toBe("webhook:stripe");
    expect(insertCalls).toHaveLength(0);
    expect(updateCalls).toHaveLength(0);
    expect(upsertCalls).toHaveLength(0);
    expect(markWebhookEventProcessed).toHaveBeenCalledWith("evt_sub_created_1", undefined);
  });

  it("prefers metadata.blockid_plan / blockid_user_id, and an unknown price without a user is still emitted (no throw, no lookup failure)", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCreatedEvent({ status: "active", metadata: { blockid_plan: "investor_angel", blockid_user_id: "user-meta" }, items: { data: [{ price: { id: "price_unmapped", recurring: { interval: "year" } } }] } }),
    );
    const res = await invoke();
    expect(res.status).toBe(200);
    const ev = emitCalls.find((c) => c.name === "subscription_created");
    expect(ev!.params).toMatchObject({ plan: "investor_angel", plan_label: "Scout", status: "active", trialing: false, interval: "year", user_id: "user-meta" });
    expect(fromCalls).not.toContain("app_users");
  });

  // W4 review P3-c (S-IA5): checkout stamps `plan_id` + `user_id` on
  // subscription_data.metadata — the handler read only `blockid_plan`, so
  // every Checkout-minted subscription fell through to the price map.
  it("reads checkout's `plan_id` (over blockid_plan) + `user_id`, and resolves the label via getPlansCached", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCreatedEvent({
        status: "trialing",
        metadata: { plan_id: "accelerator_starter", blockid_plan: "investor_angel", user_id: "user-checkout" },
        items: { data: [{ price: { id: "price_unmapped", recurring: { interval: "month" } } }] },
      }),
    );
    const res = await invoke();
    expect(res.status).toBe(200);
    const ev = emitCalls.find((c) => c.name === "subscription_created");
    expect(ev!.params).toMatchObject({ plan: "accelerator_starter", plan_label: "Cohort 25", user_id: "user-checkout" });
    expect(fromCalls).not.toContain("app_users");
  });

  it("an unknown plan id keeps the id as its label (no throw)", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCreatedEvent({ metadata: { plan_id: "mystery_plan" }, items: { data: [{ price: { id: "price_unmapped", recurring: { interval: "month" } } }] } }),
    );
    await invoke();
    const ev = emitCalls.find((c) => c.name === "subscription_created");
    expect(ev!.params).toMatchObject({ plan: "mystery_plan", plan_label: "mystery_plan" });
  });
});

// ---------------------------------------------------------------------------
// G25 — the pilot → annual coupon conversion is retired: a subscription that
// still carries pilot_order_id metadata never touches pilot_orders and the
// subscription_created event carries no pilot channel.
// ---------------------------------------------------------------------------

describe("POST /api/stripe/webhook — pilot conversion retired (G25)", () => {
  const ORDER_ID = "3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b";
  it("customer.subscription.created with stray pilot_order_id metadata → 200, no pilot_orders read / write, plain subscription_created", async () => {
    verifyWebhookSignature.mockReturnValue({
      id: "evt_sub_conv_retired",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_conv_1",
          object: "subscription",
          customer: "cus_conv_1",
          status: "trialing",
          cancel_at_period_end: false,
          metadata: { plan_id: "accelerator_starter", user_id: "user-prog", interval: "annual", pilot_order_id: ORDER_ID, pilot_sku: "cohort_pilot_25" },
          items: { data: [{ price: { id: "price_c25_y", recurring: { interval: "year" } } }] },
        },
      },
    } as unknown as Stripe.Event);
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(fromCalls).not.toContain("pilot_orders");
    expect(updateCalls.find((c) => c.table === "pilot_orders")).toBeUndefined();
    await new Promise((r) => setTimeout(r, 20));
    const created = emitCalls.filter((c) => c.name === "subscription_created");
    expect(created).toHaveLength(1);
    expect(created[0]!.params).toMatchObject({ plan: "accelerator_starter", interval: "year" });
    expect(created[0]!.params.channel).toBeUndefined();
    expect(created[0]!.params.pilot_id).toBeUndefined();
    expect(markWebhookEventProcessed).toHaveBeenCalledWith("evt_sub_conv_retired", undefined);
  });
});

describe("POST /api/stripe/webhook — idempotency (replay)", () => {
  it("replaying the same event.id short-circuits: no grants, no inserts, no update processed", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_dup",
        metadata: {
          type: "credit_purchase",
          blockid_user_id: "user-zenya",
          blockid_credits: "10",
        },
        customerEmail: "zenya@zenyatech.com.au",
      }),
    );
    // Simulate stripe_webhook_events UNIQUE(id) conflict.
    claimWebhookEvent.mockResolvedValueOnce({ duplicate: true });

    const res = await invoke();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.duplicate).toBe(true);

    // Zero side-effects on replay.
    expect(grantCreditsMock).not.toHaveBeenCalled();
    expect(insertCalls.length).toBe(0);
    expect(updateCalls.length).toBe(0);
    expect(markWebhookEventProcessed).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Trial cancelled before day 8 (G12 §3b, S7-C)
// ---------------------------------------------------------------------------
// An evaluator who cancels during the card-required trial receives
// customer.subscription.deleted with status='trialing' still on the object
// (or 'canceled'). Either way the mirror row must read status='canceled' —
// report-quota.ts derives the 1-included-report allowance from
// subscription_trial_state.status === 'trialing', so a stale 'trialing' here
// would keep handing out the free report after the card was withdrawn.
// ---------------------------------------------------------------------------

describe("POST /api/stripe/webhook — customer.subscription.deleted during trial", () => {
  function buildDeletedEvent(status: string, extra: Record<string, unknown> = {}): Stripe.Event {
    return {
      id: `evt_sub_deleted_${status}`,
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_trial_1",
          object: "subscription",
          customer: "cus_trial_1",
          status,
          trial_start: 1_789_000_000,
          trial_end: 1_789_604_800,
          cancel_at_period_end: false,
          items: { data: [] },
          ...extra,
        },
      },
    } as unknown as Stripe.Event;
  }

  it("ended before trial_end → the cancellation e-mail says no charge (wasTrial)", async () => {
    selectResponses.set("app_users:select", { data: { id: "user-trial-1", email: "eva@fund.vc", plan: "investor_angel" }, error: null });
    verifyWebhookSignature.mockReturnValue(buildDeletedEvent("canceled", { ended_at: 1_789_100_000 }));
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(emailMock.sendSubscriptionCancelled).toHaveBeenCalledWith({ to: "eva@fund.vc", wasTrial: true });
  });

  for (const status of ["trialing", "canceled"]) {
    it(`status='${status}' on the deleted subscription → app_users.plan=free + subscription_trial_state.status='canceled'`, async () => {
      selectResponses.set("app_users:select", { data: { id: "user-trial-1", email: "eva@fund.vc", plan: "investor_angel" }, error: null });
      verifyWebhookSignature.mockReturnValue(buildDeletedEvent(status));

      const res = await invoke();
      expect(res.status).toBe(200);

      const downgrade = updateCalls.find((c) => c.table === "app_users");
      expect(downgrade?.row).toMatchObject({ plan: "free", plan_started_at: null });

      const mirror = upsertCalls.find((c) => c.table === "subscription_trial_state");
      expect(mirror?.row).toMatchObject({
        user_id: "user-trial-1",
        stripe_subscription_id: "sub_trial_1",
        status: "canceled",
        cancel_at_period_end: false,
      });
      expect((mirror?.row as { status?: string }).status).not.toBe("trialing");
      expect(emailMock.sendSubscriptionCancelled).toHaveBeenCalledWith({ to: "eva@fund.vc" });
      expect(markWebhookEventProcessed).toHaveBeenCalledWith(`evt_sub_deleted_${status}`, undefined);
    });
  }
});

// ---------------------------------------------------------------------------
// G36 — a superseded subscription's deletion must not downgrade the user
// ---------------------------------------------------------------------------
// The handler used to set app_users.plan='free' BY CUSTOMER on any deletion.
// After a plan change (new subscription, old one cancelled) the old one's
// deletion can arrive late or out of order; the user is still paying on the
// new subscription and must stay on their plan.
// ---------------------------------------------------------------------------

describe("POST /api/stripe/webhook — customer.subscription.deleted out of order (G36)", () => {
  function deletedEvent(subId: string, id = `evt_del_${subId}`): Stripe.Event {
    return {
      id,
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: subId,
          object: "subscription",
          customer: "cus_switch_1",
          status: "canceled",
          cancel_at_period_end: false,
          items: { data: [] },
        },
      },
    } as unknown as Stripe.Event;
  }

  beforeEach(() => {
    selectResponses.set("app_users:select", { data: { id: "user-switch-1", email: "fund@vc.test", plan: "investor_firm" }, error: null });
  });

  const downgrades = () => updateCalls.filter((c) => c.table === "app_users" && (c.row as Row).plan === "free");
  const trialSnapshots = () => upsertCalls.filter((c) => c.table === "subscription_trial_state");

  it("late deletion of the old subscription after a plan change: Stripe lists the new one active → plan kept", async () => {
    selectResponses.set("subscription_trial_state:select", { data: { stripe_subscription_id: "sub_new", status: "active" }, error: null });
    stripeSubscriptionsList.mockResolvedValue({
      data: [
        { id: "sub_new", status: "active", items: { data: [] } },
        { id: "sub_old", status: "canceled", items: { data: [] } },
      ],
    });
    verifyWebhookSignature.mockReturnValue(deletedEvent("sub_old"));

    const res = await invoke();
    expect(res.status).toBe(200);
    expect(stripeSubscriptionsList).toHaveBeenCalledWith({ customer: "cus_switch_1", status: "all", limit: 100 });
    expect(downgrades()).toHaveLength(0);
    expect(trialSnapshots()).toHaveLength(0); // the record still points at sub_new
    expect(emailMock.sendSubscriptionCancelled).not.toHaveBeenCalled();
  });

  it("out of order: the record was overwritten by the old subscription's update event, but Stripe lists the new one → plan kept", async () => {
    // customer.subscription.updated(sub_old, cancel_at_period_end) landed after
    // sub_new was recorded, so the record now names sub_old.
    selectResponses.set("subscription_trial_state:select", { data: { stripe_subscription_id: "sub_old", status: "active" }, error: null });
    stripeSubscriptionsList.mockResolvedValue({
      data: [
        { id: "sub_old", status: "canceled", items: { data: [] } },
        { id: "sub_new", status: "trialing", items: { data: [] } },
      ],
    });
    verifyWebhookSignature.mockReturnValue(deletedEvent("sub_old"));

    expect((await invoke()).status).toBe(200);
    expect(downgrades()).toHaveLength(0);
  });

  it("Stripe unreachable: the recorded current subscription is a different live one → plan kept", async () => {
    selectResponses.set("subscription_trial_state:select", { data: { stripe_subscription_id: "sub_new", status: "active" }, error: null });
    stripeSubscriptionsList.mockRejectedValue(new Error("stripe down"));
    verifyWebhookSignature.mockReturnValue(deletedEvent("sub_old"));

    expect((await invoke()).status).toBe(200);
    expect(downgrades()).toHaveLength(0);
  });

  it("the current subscription is deleted and nothing else is live → downgraded to free + snapshot + email", async () => {
    selectResponses.set("subscription_trial_state:select", { data: { stripe_subscription_id: "sub_new", status: "active" }, error: null });
    stripeSubscriptionsList.mockResolvedValue({
      data: [
        { id: "sub_new", status: "canceled", items: { data: [] } },
        { id: "sub_old", status: "canceled", items: { data: [] } },
      ],
    });
    verifyWebhookSignature.mockReturnValue(deletedEvent("sub_new"));

    expect((await invoke()).status).toBe(200);
    expect(downgrades()).toHaveLength(1);
    expect(trialSnapshots()[0]?.row).toMatchObject({ stripe_subscription_id: "sub_new", status: "canceled" });
    expect(emailMock.sendSubscriptionCancelled).toHaveBeenCalledWith({ to: "fund@vc.test" });
  });

  it("both deletions delivered in either order: the user ends on free only after the last live subscription ends", async () => {
    selectResponses.set("subscription_trial_state:select", { data: { stripe_subscription_id: "sub_new", status: "active" }, error: null });
    // 1) sub_new deleted first while sub_old is still (briefly) active → kept.
    stripeSubscriptionsList.mockResolvedValueOnce({
      data: [
        { id: "sub_new", status: "canceled", items: { data: [] } },
        { id: "sub_old", status: "active", items: { data: [] } },
      ],
    });
    verifyWebhookSignature.mockReturnValue(deletedEvent("sub_new"));
    await invoke();
    expect(downgrades()).toHaveLength(0);
    // 2) sub_old deleted next → nothing live remains → free.
    stripeSubscriptionsList.mockResolvedValueOnce({
      data: [
        { id: "sub_new", status: "canceled", items: { data: [] } },
        { id: "sub_old", status: "canceled", items: { data: [] } },
      ],
    });
    verifyWebhookSignature.mockReturnValue(deletedEvent("sub_old"));
    await invoke();
    expect(downgrades()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// G18-D — customer.subscription.updated / .deleted parity with the UI
// ---------------------------------------------------------------------------
// The billing page + trial banner read subscription_trial_state. A cancel
// scheduled from the UI or the portal arrives as .updated with
// cancel_at_period_end=true: the mirror must carry the flag, the plan must
// NOT drop to free yet (that happens on .deleted at the period end), and
// the plan_id must survive (v2 ladder prices are not in STRIPE_PRICE_MAP).
// ---------------------------------------------------------------------------

describe("POST /api/stripe/webhook — customer.subscription.updated (G18-D cancel parity)", () => {
  function buildUpdatedEvent(overrides: Record<string, unknown> = {}, previous: Record<string, unknown> = {}): Stripe.Event {
    return {
      id: `evt_sub_updated_${Math.random().toString(36).slice(2, 8)}`,
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_live_1",
          object: "subscription",
          customer: "cus_live_1",
          status: "active",
          trial_start: null,
          trial_end: null,
          cancel_at_period_end: true,
          metadata: { plan_id: "investor_angel", user_id: "user-live-1" },
          items: { data: [{ id: "si_1", price: { id: "price_unmapped_v2", recurring: { interval: "month" } }, current_period_end: 1_800_000_000 }] },
          ...overrides,
        },
        previous_attributes: { cancel_at_period_end: false, ...previous },
      },
    } as unknown as Stripe.Event;
  }

  it("cancel_at_period_end=true → mirror carries the flag + period end + the metadata plan_id; app_users.plan untouched", async () => {
    selectResponses.set("app_users:select", { data: { id: "user-live-1" }, error: null });
    verifyWebhookSignature.mockReturnValue(buildUpdatedEvent());

    const res = await invoke();
    expect(res.status).toBe(200);

    const mirror = upsertCalls.find((c) => c.table === "subscription_trial_state");
    expect(mirror?.row).toMatchObject({
      user_id: "user-live-1",
      stripe_subscription_id: "sub_live_1",
      status: "active",
      cancel_at_period_end: true,
      current_period_end: new Date(1_800_000_000 * 1000).toISOString(),
      plan_id: "investor_angel",
    });
    expect(updateCalls.find((c) => c.table === "app_users")).toBeUndefined();
  });

  it("an unmapped price with no metadata plan leaves plan_id alone (no NULL clobber)", async () => {
    selectResponses.set("app_users:select", { data: { id: "user-live-1" }, error: null });
    verifyWebhookSignature.mockReturnValue(buildUpdatedEvent({ metadata: {} }));
    await invoke();
    const mirror = upsertCalls.find((c) => c.table === "subscription_trial_state");
    expect(mirror).toBeTruthy();
    expect("plan_id" in (mirror!.row as Row)).toBe(false);
  });

  it("resume (cancel_at_period_end back to false) mirrors false", async () => {
    selectResponses.set("app_users:select", { data: { id: "user-live-1" }, error: null });
    verifyWebhookSignature.mockReturnValue(buildUpdatedEvent({ cancel_at_period_end: false }, { cancel_at_period_end: true }));
    await invoke();
    const mirror = upsertCalls.find((c) => c.table === "subscription_trial_state");
    expect(mirror?.row).toMatchObject({ cancel_at_period_end: false });
  });

  it("a trialing sub scheduled to cancel keeps status=trialing + trial_end in the mirror (portal cancel during trial)", async () => {
    selectResponses.set("app_users:select", { data: { id: "user-live-1" }, error: null });
    verifyWebhookSignature.mockReturnValue(buildUpdatedEvent({ status: "trialing", trial_start: 1_789_000_000, trial_end: 1_789_604_800 }));
    await invoke();
    const mirror = upsertCalls.find((c) => c.table === "subscription_trial_state");
    expect(mirror?.row).toMatchObject({ status: "trialing", cancel_at_period_end: true, trial_end: new Date(1_789_604_800 * 1000).toISOString() });
  });
});

// ---------------------------------------------------------------------------
// Founding 100 cutover race hole (2026-09-01 UTC)
// ---------------------------------------------------------------------------
// The webhook is the LAST line of defence. Even if checkout guard + /api/lead
// guard + reconcile guard all pass, if a founding50 session somehow gets
// CREATED after cutover (Stripe-dashboard mistake, env drift, guard
// regression), the webhook must NOT grant lifetime access + 50 credits for
// A$5. Uses session.created (Stripe's own timestamp) so any downstream
// delivery delay does not confuse the check.
// ---------------------------------------------------------------------------

describe("POST /api/stripe/webhook — Founding 100 cutover race hole", () => {
  const CUTOVER_SEC = Math.floor(
    new Date("2026-09-01T00:00:00Z").getTime() / 1000,
  );

  it("REFUSES founding50 grant when session.created >= cutover (post-cutover)", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_founding50_post",
        metadata: {
          blockid_user_id: "user-late",
          blockid_plan: "founding50",
        },
        customerEmail: "late@example.com",
        amountTotal: 500,
        created: CUTOVER_SEC + 5, // 5s past cutover
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200); // acked to Stripe

    // No plan update, no credit grant, no revenue event.
    expect(
      updateCalls.some((c) => c.table === "app_users"),
    ).toBe(false);
    expect(grantCreditsMock).not.toHaveBeenCalled();
    expect(
      insertCalls.some((c) => c.table === "revenue_events"),
    ).toBe(false);

    // ops alert fired so ops can force-refund.
    expect(sendOpsAlertMock).toHaveBeenCalledTimes(1);
    expect(String(sendOpsAlertMock.mock.calls[0][0])).toMatch(/cutover/i);
    expect(String(sendOpsAlertMock.mock.calls[0][0])).toMatch(/founding50/);
  });

  it("STILL grants founding50 for a legitimate late-webhook race (session.created < cutover)", async () => {
    // Founder checked out at 23:59:58, webhook fires 5s late at 00:00:03.
    // Session.created is pre-cutover → grant proceeds.
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_founding50_race",
        metadata: {
          blockid_user_id: "user-race",
          blockid_plan: "founding50",
        },
        customerEmail: "race@example.com",
        amountTotal: 500,
        created: CUTOVER_SEC - 2, // 2s before cutover
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);
    expect(grantCreditsMock).toHaveBeenCalled();
    expect(
      updateCalls.some(
        (c) => c.table === "app_users" && (c.row as { plan?: string }).plan === "founding50",
      ),
    ).toBe(true);
    expect(sendOpsAlertMock).not.toHaveBeenCalled();
  });

  it("skips the cutover guard entirely for non-founding50 plans", async () => {
    // A growth checkout post-cutover date must proceed normally — the guard
    // is scoped to planId === "founding50".
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({
        id: "evt_growth_post",
        metadata: {
          blockid_user_id: "user-growth",
          blockid_plan: "growth",
        },
        customerEmail: "growth@example.com",
        amountTotal: 9900,
        created: CUTOVER_SEC + 1000,
      }),
    );

    const res = await invoke();
    expect(res.status).toBe(200);
    // No cutover ops alert for a growth plan.
    expect(sendOpsAlertMock).not.toHaveBeenCalled();
    // Plan update DID happen for growth (guard did not fire).
    expect(
      updateCalls.some(
        (c) => c.table === "app_users" && (c.row as { plan?: string }).plan === "growth",
      ),
    ).toBe(true);
  });
});

// QA-3 P1-13 (2026-09-12): change-plan → one-off Checkout stamps
// `cancel_subscription_id`; the superseded subscription is cancelled HERE,
// after payment — never before.
describe("checkout.session.completed — cancel_subscription_id (QA-3 P1-13)", () => {
  function paidPackageEvent(extra: Record<string, string> = {}, customer = "cus_1") {
    return buildCheckoutEvent({
      id: `evt_pkg_${Math.random().toString(36).slice(2)}`,
      metadata: {
        blockid_user_id: "user-1",
        blockid_plan: "founder_package",
        cancel_subscription_id: "sub_old",
        ...extra,
      },
      customer,
      amountTotal: 14900,
    });
  }

  it("cancels the superseded subscription once the one-off session is paid (same customer)", async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({ id: "sub_old", customer: "cus_1", status: "active" });
    verifyWebhookSignature.mockReturnValue(paidPackageEvent());
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(stripeSubscriptionsRetrieve).toHaveBeenCalledWith("sub_old");
    expect(stripeSubscriptionsCancel).toHaveBeenCalledWith("sub_old");
    // The plan grant still happened.
    expect(updateCalls.some((c) => c.table === "app_users" && (c.row as Row).plan === "founder_package")).toBe(true);
  });

  it("is idempotent: an already-cancelled subscription is not cancelled again", async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({ id: "sub_old", customer: "cus_1", status: "canceled" });
    verifyWebhookSignature.mockReturnValue(paidPackageEvent());
    await invoke();
    expect(stripeSubscriptionsCancel).not.toHaveBeenCalled();
  });

  it("refuses to cancel a subscription that belongs to a different customer", async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({ id: "sub_old", customer: "cus_other", status: "active" });
    verifyWebhookSignature.mockReturnValue(paidPackageEvent());
    await invoke();
    expect(stripeSubscriptionsCancel).not.toHaveBeenCalled();
  });

  it("a Stripe error on cancel never fails the webhook (200, plan still granted)", async () => {
    stripeSubscriptionsRetrieve.mockRejectedValue(new Error("No such subscription"));
    verifyWebhookSignature.mockReturnValue(paidPackageEvent());
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(stripeSubscriptionsCancel).not.toHaveBeenCalled();
    expect(markWebhookEventProcessed).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the session carries no cancel_subscription_id", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_plain", metadata: { blockid_user_id: "user-1", blockid_plan: "founder_package" }, customer: "cus_1", amountTotal: 14900 }),
    );
    await invoke();
    expect(stripeSubscriptionsRetrieve).not.toHaveBeenCalled();
    expect(stripeSubscriptionsCancel).not.toHaveBeenCalled();
  });
});

describe("receipt-compatible webhook routing", () => {
  it("fulfills marked receipts before legacy claim with creation disabled", async () => {
    verifyWebhookSignature.mockReturnValue(buildCheckoutEvent({id:"marked",metadata:{type:"credit_purchase",credit_receipt_version:"1",blockid_user_id:"user",blockid_credits:"25"}}));
    const response=await invoke(); expect(response.status).toBe(200);
    expect(receiptFulfill).toHaveBeenCalledWith("cs_test_marked");
    expect(claimWebhookEvent).not.toHaveBeenCalled(); expect(grantCreditsMock).not.toHaveBeenCalled();
  });
  it("pause blocks marked and legacy purchases before claiming events", async () => {
    vi.stubEnv("G30_CREDIT_PURCHASES_PAUSED","1");
    for(const metadata of [{type:"credit_purchase"},{type:"credit_purchase",credit_receipt_version:"1"}]) {
      verifyWebhookSignature.mockReturnValue(buildCheckoutEvent({id:"paused",metadata}));
      expect((await invoke()).status).toBe(503);
    }
    expect(receiptFulfill).not.toHaveBeenCalled(); expect(claimWebhookEvent).not.toHaveBeenCalled(); expect(grantCreditsMock).not.toHaveBeenCalled();
  });
  it("ambiguous receipt refuses ACK and never falls back to a legacy grant", async () => {
    receiptFulfill.mockRejectedValue(new Error("ambiguous"));
    verifyWebhookSignature.mockReturnValue(buildCheckoutEvent({id:"ambiguous",metadata:{type:"credit_purchase",credit_receipt_version:"1"}}));
    expect((await invoke()).status).toBe(503);
    expect(claimWebhookEvent).not.toHaveBeenCalled(); expect(grantCreditsMock).not.toHaveBeenCalled();
  });
});

it("legacy transient Stripe retrieval retries same event before claim, then grants with no second lookup",async()=>{
 const actual=await vi.importActual<typeof import("@/lib/stripe/credit-fulfillment")>("@/lib/stripe/credit-fulfillment");
 purchasePreflight.mockImplementation(actual.preflightLegacyCreditPurchase);
 const event=buildCheckoutEvent({id:"legacy_retry",metadata:{type:"credit_purchase",blockid_user_id:"user",blockid_credits:"25"}});
 verifyWebhookSignature.mockReturnValue(event);
 stripeSessionsRetrieve.mockRejectedValueOnce(new Error("Stripe transient"))
  .mockResolvedValueOnce({id:"cs_test_legacy_retry",mode:"payment",status:"complete",payment_status:"paid",metadata:{type:"credit_purchase",blockid_user_id:"user",blockid_credits:"25"}});
 grantCreditsMock.mockImplementation(async(user,credits,_reason,metadata)=>{
  await actual.guardLegacyCreditPackGrant(user,credits,(metadata as {session_id:string}).session_id,purchaseProofs.at(-1) as import("@/lib/stripe/credit-fulfillment").LegacyCreditPurchaseProof);
  return {ok:true};
 });
 expect((await invoke()).status).toBe(503);expect(claimWebhookEvent).not.toHaveBeenCalled();expect(grantCreditsMock).not.toHaveBeenCalled();
 expect((await invoke()).status).toBe(200);expect(claimWebhookEvent).toHaveBeenCalledTimes(1);expect(grantCreditsMock).toHaveBeenCalledTimes(1);
 expect(stripeSessionsRetrieve).toHaveBeenCalledTimes(2); // first failed preflight, second successful preflight only
});

// ---------- G35 Pricing v5 (P3) ---------------------------------------------
// The fulfilment itself (PAID flip, enqueue, upgrade, refund, idempotency on
// event + session) is unit-tested in src/lib/pricing/payg-fulfilment.test.ts;
// here we pin the routing contract only.
const paygFulfilMock = vi.hoisted(() => vi.fn());
const paygRefundMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pricing/payg-fulfilment", () => ({
  fulfilPaygReportCheckout: (...a: unknown[]) => paygFulfilMock(...a),
  refundReportOrderForCharge: (...a: unknown[]) => paygRefundMock(...a),
}));
vi.mock("@/lib/email/report-order-emails", () => ({
  sendReportOrderPaid: vi.fn(),
  sendReportOrderReady: vi.fn(),
  sendReportOrderInReview: vi.fn(),
}));

describe("POST /api/stripe/webhook — G35 Pricing v5 routing", () => {
  beforeEach(() => {
    paygFulfilMock.mockReset().mockResolvedValue({ ok: true, orderId: "o-v5", sku: "report_full", kind: "report", status: "PAID", duplicate: false });
    paygRefundMock.mockReset().mockResolvedValue({ handled: true, orderId: "o-v5", from: "READY", to: "REFUNDED", badgeRemoved: false, tierReverted: false });
  });

  it.each(["report_snapshot", "report_full", "report_verified", "upgrade_snapshot_full", "upgrade_full_verified"])(
    "bid_sku %s → payg fulfilment (the A$3 path writes nothing)",
    async (sku) => {
      verifyWebhookSignature.mockReturnValue(
        buildCheckoutEvent({ id: `evt_${sku}`, metadata: { bid_scope: "report_order", bid_business_id: "biz-1", bid_user_id: "user-1", bid_sku: sku, order_id: "o-v5", pricing_version: "v5" } }),
      );
      const res = await invoke();
      expect(res.status).toBe(200);
      expect(paygFulfilMock).toHaveBeenCalledTimes(1);
      expect(paygFulfilMock.mock.calls[0][3]).toBe(sku);
      // The legacy handler's report_orders insert / trust_report revenue row never ran.
      expect(insertCalls.filter((c) => c.table === "report_orders")).toHaveLength(0);
      expect(emitCalls.find((e) => e.name === "trust_report_purchased")).toBeUndefined();
    },
  );

  it("legacy sku_trust_report_5aud keeps the A$3 path", async () => {
    selectResponses.set("report_orders:insert", { data: { id: "order-legacy" }, error: null });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_legacy_v5", metadata: { bid_scope: "report_order", bid_business_id: "biz-1", bid_user_id: "user-1", bid_sku: "sku_trust_report_5aud" } }),
    );
    await invoke();
    expect(paygFulfilMock).not.toHaveBeenCalled();
    expect(insertCalls.find((c) => c.table === "revenue_events")?.row).toMatchObject({ kind: "trust_report_5aud" });
  });

  it("a duplicate event id never reaches the fulfilment (outer claim)", async () => {
    claimWebhookEvent.mockResolvedValue({ duplicate: true });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_dup", metadata: { bid_scope: "report_order", bid_business_id: "biz-1", bid_user_id: "user-1", bid_sku: "report_full" } }),
    );
    const res = await invoke();
    expect(await res.json()).toMatchObject({ duplicate: true });
    expect(paygFulfilMock).not.toHaveBeenCalled();
  });

  it("charge.refunded → reseller commission handling AND the report order refund (G5)", async () => {
    const { handleChargeRefunded } = await import("@/lib/reseller/webhook-refund-integration");
    verifyWebhookSignature.mockReturnValue({
      id: "evt_refund",
      type: "charge.refunded",
      data: { object: { id: "ch_1", payment_intent: "pi_1", refunded: true, amount: 4900, amount_refunded: 4900 } },
    });
    const res = await invoke();
    expect(res.status).toBe(200);
    expect(handleChargeRefunded).toHaveBeenCalled();
    expect(paygRefundMock).toHaveBeenCalledTimes(1);
    expect(paygRefundMock.mock.calls[0][1]).toMatchObject({ id: "ch_1", payment_intent: "pi_1" });
  });

  it("Money Finder v5 session books revenue kind report_funding (A$3 keeps funding_report_3aud)", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_fund_v5", amountTotal: 1900, metadata: { scope: "funding_report", funding_report_id: "fr-1", sku: "report_funding", email: "a@b.au", pricing_version: "v5" } }),
    );
    await invoke();
    expect(insertCalls.find((c) => c.table === "revenue_events")?.row).toMatchObject({ kind: "report_funding", gross_aud_cents: 1900 });
    expect(emitCalls.find((e) => e.name === "payg_paid")?.params).toMatchObject({ tier: "funding", sku: "report_funding" });
  });

  it("guest v5 session books its tier's revenue kind", async () => {
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_guest_v5", amountTotal: 1900, metadata: { scope: "guest_analysis", guest_analysis_id: "g-1", sku: "report_snapshot", email: "a@b.au", bid_tier: "snapshot", pricing_version: "v5" } }),
    );
    await invoke();
    expect(insertCalls.find((c) => c.table === "revenue_events")?.row).toMatchObject({ kind: "report_snapshot", gross_aud_cents: 1900 });
  });

  it("G37 D36: a ticked follow-up box is recorded after payment, for the buyer on the order row", async () => {
    checkoutConsentMock.mockClear();
    selectResponses.set("guest_analyses:update", { data: [{ id: "g-2", email: "buyer@example.com", user_id: null }], error: null });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_guest_consent", amountTotal: 999, metadata: { scope: "guest_analysis", guest_analysis_id: "g-2", sku: "report_full", email: "buyer@example.com", bid_tier: "full", pricing_version: "v5", follow_up_consent: "2026-12-12.v3" } }),
    );
    await invoke();
    expect(checkoutConsentMock).toHaveBeenCalledTimes(1);
    expect(checkoutConsentMock.mock.calls[0][0]).toMatchObject({ order: { id: "g-2", email: "buyer@example.com" } });
  });

  it("G37 D36: no consent without the box, and none on a replay that did not flip the order", async () => {
    checkoutConsentMock.mockClear();
    selectResponses.set("guest_analyses:update", { data: [{ id: "g-3", email: "buyer@example.com", user_id: null }], error: null });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_guest_noconsent", amountTotal: 999, metadata: { scope: "guest_analysis", guest_analysis_id: "g-3", sku: "report_full", email: "buyer@example.com" } }),
    );
    await invoke();
    selectResponses.set("guest_analyses:update", { data: [], error: null });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_guest_replay", amountTotal: 999, metadata: { scope: "guest_analysis", guest_analysis_id: "g-3", sku: "report_full", email: "buyer@example.com", follow_up_consent: "2026-12-12.v3" } }),
    );
    await invoke();
    expect(checkoutConsentMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/stripe/webhook — G37 F1-1 guest order paid flip", () => {
  const guestEvent = (id: string) =>
    buildCheckoutEvent({ id, amountTotal: 999, metadata: { scope: "guest_analysis", guest_analysis_id: "g-9", sku: "report_full", email: "buyer@example.com", bid_tier: "full" } });

  beforeEach(() => {
    releaseWebhookEvent.mockReset().mockResolvedValue(true);
    startGuestRunnerMock.mockClear();
  });

  it("a failed pending→paid update answers 5xx and RELEASES the claim (never marks it processed) so Stripe's retry runs", async () => {
    selectResponses.set("guest_analyses:update", { data: null, error: { code: "57014", message: "statement timeout" } });
    verifyWebhookSignature.mockReturnValue(guestEvent("evt_guest_upd_fail"));
    const res = await invoke();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await res.json()).toMatchObject({ retry: true });
    expect(releaseWebhookEvent).toHaveBeenCalledWith("evt_guest_upd_fail");
    expect(markWebhookEventProcessed).not.toHaveBeenCalled();
    expect(startGuestRunnerMock).not.toHaveBeenCalled();
    expect(insertCalls.filter((c) => c.table === "revenue_events")).toHaveLength(0);
  });

  it("the retry (claim free again) flips the order and starts the tracked runner", async () => {
    selectResponses.set("guest_analyses:update", { data: [{ id: "g-9", email: "buyer@example.com", user_id: null }], error: null });
    verifyWebhookSignature.mockReturnValue(guestEvent("evt_guest_upd_fail"));
    const res = await invoke();
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(startGuestRunnerMock).toHaveBeenCalledWith("g-9", "stripe_webhook"));
    expect(markWebhookEventProcessed).toHaveBeenCalledWith("evt_guest_upd_fail", undefined);
    expect(releaseWebhookEvent).not.toHaveBeenCalled();
  });

  it("a failed release still answers 5xx and records why on the event row", async () => {
    releaseWebhookEvent.mockResolvedValueOnce(false);
    selectResponses.set("guest_analyses:update", { data: null, error: { message: "connection reset" } });
    verifyWebhookSignature.mockReturnValue(guestEvent("evt_guest_release_fail"));
    const res = await invoke();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(markWebhookEventProcessed).toHaveBeenCalledWith("evt_guest_release_fail", expect.stringContaining("retry_release_failed"));
  });

  it("other handler errors keep the old shape (500 + marked processed, no release)", async () => {
    handleFundingReportCompletedMock.mockRejectedValueOnce(new Error("boom"));
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_fund_boom", metadata: { scope: "funding_report", funding_report_id: "fr-1", email: "a@b.au" } }),
    );
    const res = await invoke();
    expect(res.status).toBe(500);
    expect(releaseWebhookEvent).not.toHaveBeenCalled();
    expect(markWebhookEventProcessed).toHaveBeenCalledWith("evt_fund_boom", "boom");
  });
});

// G42 lane D: a paid event is acked only once the purchase is recorded.
describe("POST /api/stripe/webhook — G42 paid but not recorded → Stripe retries", () => {
  const guest = (id: string) =>
    buildCheckoutEvent({ id, amountTotal: 999, metadata: { scope: "guest_analysis", guest_analysis_id: "g-42", sku: "report_full", email: "buyer@example.com", bid_tier: "full" } });
  const v5 = (id: string) =>
    buildCheckoutEvent({ id, metadata: { bid_scope: "report_order", bid_business_id: "biz-1", bid_user_id: "user-1", bid_sku: "report_full" } });

  beforeEach(() => {
    releaseWebhookEvent.mockReset().mockResolvedValue(true);
    startGuestRunnerMock.mockClear();
    paygFulfilMock.mockReset();
  });

  async function expectRetry(id: string) {
    const res = await invoke();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ retry: true });
    expect(releaseWebhookEvent).toHaveBeenCalledWith(id);
    expect(markWebhookEventProcessed).not.toHaveBeenCalled();
  }

  it.each(["lookup_failed", "paid_flip_failed", "reconcile_insert_failed"])("report order %s", async (reason) => {
    paygFulfilMock.mockResolvedValue({ ok: false, reason });
    verifyWebhookSignature.mockReturnValue(v5("evt_v5_fail"));
    await expectRetry("evt_v5_fail");
  });

  it("report order fulfilment throws", async () => {
    paygFulfilMock.mockRejectedValue(new Error("socket closed"));
    verifyWebhookSignature.mockReturnValue(v5("evt_v5_throw"));
    await expectRetry("evt_v5_throw");
  });

  it("a session that can never be fulfilled (missing identity) is acked, not retried for 3 days", async () => {
    paygFulfilMock.mockResolvedValue({ ok: false, reason: "missing_identity" });
    verifyWebhookSignature.mockReturnValue(v5("evt_v5_noid"));
    expect((await invoke()).status).toBe(200);
    expect(releaseWebhookEvent).not.toHaveBeenCalled();
  });

  it("legacy A$3 order insert fails", async () => {
    selectResponses.set("report_orders:insert", { data: null, error: { message: "timeout" } });
    verifyWebhookSignature.mockReturnValue(
      buildCheckoutEvent({ id: "evt_legacy_fail", metadata: { bid_scope: "report_order", bid_business_id: "biz-1", bid_user_id: "user-1", bid_sku: "sku_trust_report_5aud" } }),
    );
    await expectRetry("evt_legacy_fail");
  });

  it.each(["no_db", "row_missing", "update_failed"])("Money Finder %s", async (skipped) => {
    handleFundingReportCompletedMock.mockResolvedValueOnce({ ok: false, reportId: "fr-1", skipped });
    verifyWebhookSignature.mockReturnValue(buildCheckoutEvent({ id: "evt_fund_fail", metadata: { scope: "funding_report", funding_report_id: "fr-1" } }));
    await expectRetry("evt_fund_fail");
  });

  it("plan update fails", async () => {
    selectResponses.set("app_users:update", { data: null, error: { message: "timeout" } });
    verifyWebhookSignature.mockReturnValue(buildCheckoutEvent({ id: "evt_plan_fail", metadata: { blockid_user_id: "user-1", blockid_plan: "investor_angel" }, amountTotal: 7900 }));
    await expectRetry("evt_plan_fail");
  });

  it("credit pack balance write fails", async () => {
    purchasePreflight.mockResolvedValue({ kind: "legacy", proof: {} });
    grantCreditsMock.mockResolvedValue({ ok: false });
    verifyWebhookSignature.mockReturnValue(buildCheckoutEvent({ id: "evt_pack_fail", metadata: { type: "credit_purchase", blockid_user_id: "user-1", blockid_credits: "25" } }));
    await expectRetry("evt_pack_fail");
    expect(insertCalls.filter((c) => c.table === "revenue_events")).toHaveLength(0);
  });

  it.each([
    ["credit pack", { type: "credit_purchase", blockid_user_id: "user-1", blockid_credits: "25" }],
    ["plan", { blockid_user_id: "user-1", blockid_plan: "founding50" }],
  ])("a re-run after the first process died never grants %s credits twice", async (_name, metadata) => {
    purchasePreflight.mockResolvedValue({ kind: "legacy", proof: {} });
    selectResponses.set("credit_transactions:select", { data: [{ id: "tx-1" }], error: null });
    verifyWebhookSignature.mockReturnValue(buildCheckoutEvent({ id: "evt_rerun", metadata: metadata as Record<string, string> }));
    expect((await invoke()).status).toBe(200);
    expect(grantCreditsMock).not.toHaveBeenCalled();
  });

  it("an event still in progress elsewhere answers 503 and runs nothing", async () => {
    claimWebhookEvent.mockResolvedValue({ duplicate: false, inProgress: true });
    verifyWebhookSignature.mockReturnValue(guest("evt_busy"));
    expect((await invoke()).status).toBe(503);
    expect(updateCalls).toHaveLength(0);
    expect(startGuestRunnerMock).not.toHaveBeenCalled();
  });

  it("a second event for a guest session already running: no second run, no second sale", async () => {
    selectResponses.set("guest_analyses:update", { data: [], error: null });
    selectResponses.set("guest_analyses:select", { data: { status: "analyzing" }, error: null });
    selectResponses.set("revenue_events:select", { data: [{ id: "rev-1" }], error: null });
    verifyWebhookSignature.mockReturnValue(guest("evt_guest_second"));
    expect((await invoke()).status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(startGuestRunnerMock).not.toHaveBeenCalled();
    expect(insertCalls.filter((c) => c.table === "revenue_events")).toHaveLength(0);
    expect(emitCalls.find((e) => e.name === "payg_paid")).toBeUndefined();
  });

  it("an order an earlier delivery left at `paid` is started", async () => {
    selectResponses.set("guest_analyses:update", { data: [], error: null });
    selectResponses.set("guest_analyses:select", { data: { status: "paid" }, error: null });
    verifyWebhookSignature.mockReturnValue(guest("evt_guest_left_paid"));
    await invoke();
    await vi.waitFor(() => expect(startGuestRunnerMock).toHaveBeenCalledWith("g-42", "stripe_webhook"));
  });

  it("a paid guest session with no order row alerts ops", async () => {
    selectResponses.set("guest_analyses:update", { data: [], error: null });
    verifyWebhookSignature.mockReturnValue(guest("evt_guest_norow"));
    expect((await invoke()).status).toBe(200);
    expect(sendOpsAlertMock).toHaveBeenCalledWith(expect.stringContaining("no order row"));
  });

  it("a full refund made in Stripe closes the guest order; a partial one does not", async () => {
    const refund = (refunded: boolean) => ({ id: `evt_ref_${refunded}`, type: "charge.refunded", data: { object: { id: "ch_g", payment_intent: "pi_g", refunded } } });
    verifyWebhookSignature.mockReturnValue(refund(false));
    await invoke();
    expect(updateCalls.filter((c) => c.table === "guest_analyses")).toHaveLength(0);
    verifyWebhookSignature.mockReturnValue(refund(true));
    await invoke();
    expect(updateCalls.filter((c) => c.table === "guest_analyses")).toEqual([{ table: "guest_analyses", row: { status: "refunded" } }]);
  });
});

describe("POST /api/stripe/webhook — G42 refunds are booked", () => {
  const charge = (over: Row = {}) => ({ id: "evt_refund_rev", type: "charge.refunded", data: { object: { id: "ch_r", payment_intent: "pi_r", refunded: false, amount: 999, amount_refunded: 300, currency: "aud", ...over } } });
  beforeEach(() => {
    releaseWebhookEvent.mockReset().mockResolvedValue(true);
    paygRefundMock.mockReset().mockResolvedValue({ handled: false, reason: "partial_refund" });
  });

  it("a partial refund of a guest order writes one negative row for the refunded part", async () => {
    selectResponses.set("guest_analyses:select", { data: [{ id: "g-1", user_id: null, stripe_session_id: "cs_g" }], error: null });
    verifyWebhookSignature.mockReturnValue(charge());
    expect((await invoke()).status).toBe(200);
    const rows = insertCalls.filter((c) => c.table === "revenue_events").map((c) => c.row as Row);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "refund", gross_aud_cents: -300, stripe_event_id: "refund_pi_r_300" });
  });

  it("a refund of another site's payment on the shared Stripe account writes nothing", async () => {
    verifyWebhookSignature.mockReturnValue(charge());
    expect((await invoke()).status).toBe(200);
    expect(insertCalls.filter((c) => c.table === "revenue_events")).toHaveLength(0);
  });

  it("a failed write asks Stripe to retry", async () => {
    selectResponses.set("guest_analyses:select", { data: [{ id: "g-1" }], error: null });
    selectResponses.set("revenue_events:insert", { data: null, error: { message: "timeout" } });
    verifyWebhookSignature.mockReturnValue(charge());
    expect((await invoke()).status).toBe(503);
    expect(releaseWebhookEvent).toHaveBeenCalledWith("evt_refund_rev");
  });

  it("only a LOST dispute is booked, as a chargeback", async () => {
    selectResponses.set("guest_analyses:select", { data: [{ id: "g-1" }], error: null });
    const dispute = (status: string) => ({ id: `evt_dp_${status}`, type: "charge.dispute.closed", data: { object: { id: "dp_1", charge: "ch_r", payment_intent: "pi_r", amount: 999, currency: "aud", status } } });
    verifyWebhookSignature.mockReturnValue(dispute("won"));
    await invoke();
    expect(insertCalls.filter((c) => c.table === "revenue_events")).toHaveLength(0);
    verifyWebhookSignature.mockReturnValue(dispute("lost"));
    await invoke();
    expect(insertCalls.find((c) => c.table === "revenue_events")?.row).toMatchObject({ kind: "chargeback", gross_aud_cents: -999, stripe_event_id: "chargeback_dp_1" });
  });
});
