// G42 lane D — the backstop for a missed Stripe webhook on the two paid rails
// that had none: signed-in report orders (`bid_scope=report_order`, Pricing v5
// SKUs) and Money Finder reports (`scope=funding_report`). Guest orders have
// lib/guest-analysis/paid-sweep.ts; credits and plans have cron/stripe-reconcile.
//
// Without it, a buyer whose webhook never landed was charged, got nothing, and
// could not buy again: checkout answered "in_flight" while the order still read
// CHECKOUT_INITIATED. Runs from /api/cron/report-order-drain:
//
//   1. PAID report orders with no queue row (the enqueue after payment failed)
//      → enqueue. UNIQUE(order_id) makes a repeat a no-op. Upgrades are never
//      generated, so they are left alone.
//   2. Every SCAN_EVERY_MINUTES: paid Checkout sessions of the last
//      LOOKBACK_HOURS, older than MIN_AGE_MINUTES (the webhook goes first),
//      whose row still reads unpaid → the same idempotent fulfilment the
//      webhook runs. An order that moved on (generating, ready, failed,
//      refunded) is never touched.
//
// Ops hears about every recovery, and once per process about each failure.
// Never throws.

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { getSupabaseAdmin } from "@/lib/supabase";
import { resolveSkuId, type PaygSkuId } from "@/lib/pricing/v5-payg";
import { insertRevenueOncePerSession, type RevenueEventInput } from "./revenue-events";

type Db = Pick<SupabaseClient, "from">;
type Row = Record<string, unknown>;
type Session = Stripe.Checkout.Session;

export const LOOKBACK_HOURS = 72;
export const MIN_AGE_MINUTES = 10;
export const SCAN_EVERY_MINUTES = 10;
/** Recoveries per tick: a Money Finder recovery generates its report inline. */
const MAX_RECOVERIES = 3;
const MAX_PAGES = 5;
const ORPHAN_AFTER_MINUTES = 5;

const UNPAID_ORDER_STATUSES = new Set(["CHECKOUT_INITIATED", "PAYMENT_PENDING", "EXPIRED"]);

export type SessionLister = {
  checkout: { sessions: { list(args: { limit: number; created: { gte: number }; starting_after?: string }): Promise<{ data: Session[]; has_more: boolean }> } };
};

export interface PaidRecoveryEntry {
  ref: string;
  rail: "report_order" | "funding_report" | "queue";
  action: "recovered" | "failed" | "enqueued";
  detail?: string;
}

export interface PaidRecoveryResult {
  entries: PaidRecoveryEntry[];
  skipped?: string;
}

export interface PaidRecoveryDeps {
  db?: Db | null;
  stripe?: SessionLister | null;
  fulfilReport?: (db: Db, session: Session, eventKey: string, sku: PaygSkuId) => Promise<{ ok: boolean; reason?: string }>;
  fulfilFunding?: (db: Db, session: Session, eventKey: string) => Promise<{ ok: boolean; reason?: string }>;
  enqueue?: (db: Db, input: { orderId: string; businessId: string }) => Promise<{ ok: boolean; reason?: string }>;
  alert?: (text: string) => Promise<unknown>;
  now?: () => Date;
  /** Skip the SCAN_EVERY_MINUTES throttle (tests). */
  force?: boolean;
}

let lastScanMs = 0;
const alertedFailures = new Set<string>();

function recordOnce(db: Db) {
  return async (args: RevenueEventInput): Promise<void> => {
    await insertRevenueOncePerSession(db, args as Parameters<typeof insertRevenueOncePerSession>[1]);
  };
}

async function defaultFulfilReport(db: Db, session: Session, eventKey: string, sku: PaygSkuId) {
  const [{ fulfilPaygReportCheckout }, emails, { emitEventSafe }, { logUserAction }] = await Promise.all([
    import("@/lib/pricing/payg-fulfilment"),
    import("@/lib/email/report-order-emails"),
    import("@/lib/analytics/server"),
    import("@/lib/audit/log"),
  ]);
  return fulfilPaygReportCheckout(db, session, { id: eventKey }, sku, {
    recordRevenue: recordOnce(db),
    audit: (input) => logUserAction(input),
    emit: (input) => emitEventSafe(input),
    email: { paid: emails.sendReportOrderPaid, ready: emails.sendReportOrderReady, inReview: emails.sendReportOrderInReview },
  });
}

async function defaultFulfilFunding(db: Db, session: Session, eventKey: string) {
  const { handleFundingReportCompleted } = await import("@/lib/funding/reports");
  const r = await handleFundingReportCompleted(session, eventKey);
  if (!r.ok) return { ok: false, reason: r.skipped };
  if (r.skipped !== "already_processed") {
    const sku = session.metadata?.sku ?? "sku_funding_report_3aud";
    const v5 = sku === "report_funding";
    await recordOnce(db)({
      userId: null,
      planId: null,
      stripeEventId: eventKey,
      grossCents: session.amount_total ?? 0,
      currency: session.currency ?? "aud",
      kind: v5 ? "report_funding" : "funding_report_3aud",
      detail: { session_id: session.id, funding_report_id: r.reportId, sku, ...(v5 ? { pricing_version: "v5" } : {}) },
    });
  }
  return { ok: true };
}

async function defaultStripe(): Promise<SessionLister | null> {
  const { getStripe, isStripeConfigured } = await import("@/lib/stripe");
  return isStripeConfigured() ? (getStripe() as unknown as SessionLister | null) : null;
}

async function defaultAlert(text: string): Promise<unknown> {
  const { sendOpsAlert } = await import("@/lib/ops-alert");
  return sendOpsAlert(text);
}

async function defaultEnqueue(db: Db, input: { orderId: string; businessId: string }) {
  const { enqueueOrder } = await import("@/lib/paywall/report-order-worker");
  return enqueueOrder(db as SupabaseClient, input);
}

/** Does this paid session still need fulfilling? Throws when the row cannot be read. */
async function needsRecovery(db: Db, session: Session): Promise<{ rail: "report_order"; sku: PaygSkuId } | { rail: "funding_report" } | null> {
  const meta = session.metadata ?? {};
  if (meta.bid_scope === "report_order") {
    const resolved = resolveSkuId(meta.bid_sku);
    if (!resolved || resolved.legacy || resolved.sku === "report_funding") return null;
    let { data, error } = await db.from("report_orders").select("id, status").eq("stripe_session_id", session.id).maybeSingle();
    if (!data && !error && meta.order_id) {
      ({ data, error } = await db.from("report_orders").select("id, status").eq("id", meta.order_id).maybeSingle());
    }
    if (error) throw new Error(`order look-up failed: ${error.message}`);
    const status = (data as Row | null)?.status;
    return !data || UNPAID_ORDER_STATUSES.has(String(status)) ? { rail: "report_order", sku: resolved.sku } : null;
  }
  if (meta.scope === "funding_report" && meta.funding_report_id) {
    const { data, error } = await db.from("funding_reports").select("id, status").eq("id", meta.funding_report_id).maybeSingle();
    if (error) throw new Error(`report look-up failed: ${error.message}`);
    return !data || (data as Row).status === "pending_payment" ? { rail: "funding_report" } : null;
  }
  return null;
}

async function enqueueOrphans(db: Db, enqueue: NonNullable<PaidRecoveryDeps["enqueue"]>, now: Date): Promise<PaidRecoveryEntry[]> {
  const { data, error } = await db
    .from("report_orders")
    .select("id, business_id, product_sku")
    .eq("status", "PAID")
    .lt("paid_at", new Date(now.getTime() - ORPHAN_AFTER_MINUTES * 60_000).toISOString())
    .limit(20);
  if (error) {
    console.error("[blockid:paid-recovery] PAID order scan failed", error.message);
    return [];
  }
  const orders = ((data ?? []) as Row[]).filter((o) => !String(o.product_sku).startsWith("upgrade_"));
  if (orders.length === 0) return [];
  const { data: queued, error: qErr } = await db.from("report_generation_queue").select("order_id").in("order_id", orders.map((o) => String(o.id)));
  if (qErr) {
    console.error("[blockid:paid-recovery] queue scan failed", qErr.message);
    return [];
  }
  const have = new Set(((queued ?? []) as Row[]).map((q) => q.order_id));
  const out: PaidRecoveryEntry[] = [];
  for (const o of orders.filter((x) => !have.has(x.id))) {
    const r = await enqueue(db, { orderId: String(o.id), businessId: String(o.business_id) });
    out.push({ ref: String(o.id), rail: "queue", action: r.ok ? "enqueued" : "failed", detail: r.reason });
  }
  return out;
}

export async function recoverPaidSessions(deps: PaidRecoveryDeps = {}): Promise<PaidRecoveryResult> {
  const entries: PaidRecoveryEntry[] = [];
  try {
    const db = deps.db !== undefined ? deps.db : (getSupabaseAdmin() as Db | null);
    if (!db) return { entries, skipped: "no_database" };
    const now = (deps.now ?? (() => new Date()))();

    entries.push(...(await enqueueOrphans(db, deps.enqueue ?? defaultEnqueue, now)));

    if (deps.force || now.getTime() - lastScanMs >= SCAN_EVERY_MINUTES * 60_000) {
      const stripe = deps.stripe !== undefined ? deps.stripe : await defaultStripe();
      if (stripe) {
        lastScanMs = now.getTime();
        entries.push(...(await scanSessions(db, stripe, deps, now)));
      }
    }

    const news = entries.filter((e) => e.action !== "failed" || !alertedFailures.has(e.ref));
    for (const e of news) if (e.action === "failed") alertedFailures.add(e.ref);
    if (news.length > 0) {
      const failed = news.some((e) => e.action === "failed");
      await (deps.alert ?? defaultAlert)(
        [
          failed ? "🚨 [P1] Paid order could not be recovered" : "⚠️ [P2] Paid order(s) recovered after a missed webhook or enqueue",
          ...news.map((e) => `${e.rail} ${e.ref}: ${e.action}${e.detail ? ` (${e.detail})` : ""}`),
          ...(failed ? ["Action: check the payment in Stripe; deliver or refund by hand."] : []),
        ].join("\n"),
      );
    }
    return { entries };
  } catch (err) {
    console.error("[blockid:paid-recovery] threw", err instanceof Error ? err.message : String(err));
    return { entries, skipped: "error" };
  }
}

async function scanSessions(db: Db, stripe: SessionLister, deps: PaidRecoveryDeps, now: Date): Promise<PaidRecoveryEntry[]> {
  const out: PaidRecoveryEntry[] = [];
  const oldest = Math.floor(now.getTime() / 1000) - LOOKBACK_HOURS * 3600;
  const newest = Math.floor(now.getTime() / 1000) - MIN_AGE_MINUTES * 60;
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await stripe.checkout.sessions.list({ limit: 100, created: { gte: oldest }, ...(after ? { starting_after: after } : {}) });
    for (const session of res.data) {
      if (session.status !== "complete" || session.payment_status !== "paid" || session.created > newest) continue;
      let rail: PaidRecoveryEntry["rail"] = session.metadata?.scope === "funding_report" ? "funding_report" : "report_order";
      try {
        const need = await needsRecovery(db, session);
        if (!need) continue;
        rail = need.rail;
        const eventKey = `session_recovery_${session.id}`;
        const r =
          need.rail === "report_order"
            ? await (deps.fulfilReport ?? defaultFulfilReport)(db, session, eventKey, need.sku)
            : await (deps.fulfilFunding ?? defaultFulfilFunding)(db, session, eventKey);
        out.push({ ref: session.id, rail, action: r.ok ? "recovered" : "failed", ...(r.ok ? {} : { detail: r.reason }) });
      } catch (err) {
        out.push({ ref: session.id, rail, action: "failed", detail: (err instanceof Error ? err.message : String(err)).slice(0, 160) });
      }
      if (out.filter((e) => e.action === "recovered").length >= MAX_RECOVERIES) return out;
    }
    after = res.data[res.data.length - 1]?.id;
    if (!res.has_more || !after) break;
  }
  return out;
}
