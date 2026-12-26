// G35 P2-3 — close a guest Full order (A$9.99 since G37, `report_full`) when its
// ReportV2 job reaches a terminal state.
//
// The runner (runner.ts) hands a paid guest Full order to the /analyze
// ReportV2 job and leaves the `guest_analyses` row at `analyzing` with
// `report_data.fullReport.analysisId` pointing at the `analyses` row the job
// writes. The job (report-v2-job.ts) calls `settleGuestFullOrder` when that
// analysis is finished:
//
//   done                         → `delivered` + delivered_at
//   failed, attempts exhausted   → G37 (Lane A item 6): AUTOMATIC REFUND —
//                                  `refundGuestFullOrder()` below.
//
// Auto-refund (claim first, the G36 pattern of lib/paywall/report-refund.ts):
//   1. CLAIM  — compare-and-set `analyzing` → `refunded` with
//               report_data.refund = { state: "claimed", … } BEFORE any money
//               moves; only the caller whose update matched refunds.
//   2. STRIPE — `stripeRefundOnce()` (the same helper report_orders use),
//               idempotency key `guest-full-refund:<order id>`, fixed params.
//   3. RECORD — refunded → refund.state "done" + refund id; the customer gets
//               a refund e-mail; ops get an info alert.
//               rejected (definite 4xx, nothing moved) → claim released to
//               `failed` + the "refund needed" alert (by hand, as before).
//               ambiguous / operator → stays `refunded` with refund.state
//               "claimed" / "needs_operator" + last_error and an operator
//               alert: re-sending the SAME request is safe (same key).
//   No payment intent on the row / Stripe not configured → `failed` + the
//   "refund needed" alert (nothing moved).
//
// Every write is compare-and-set, so a settled order is never settled twice
// and the alert fires once. An analysis no guest order points at (every free
// /analyze run, every signed-in run) is a read that matches nothing. Never
// throws.

import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase";
import type { RefundCapableStripe } from "@/lib/paywall/report-refund";

type Row = Record<string, unknown>;

/** The PostgREST surface this module needs (the suite passes a double). */
export interface GuestSettleDb {
  from(table: string): {
    select(cols: string): {
      eq(col: string, val: unknown): {
        eq(col: string, val: unknown): { limit(n: number): PromiseLike<{ data: Row[] | null; error: { message?: string } | null }> };
      };
    };
    update(patch: Row): {
      eq(col: string, val: unknown): {
        eq(col: string, val: unknown): { select(cols: string): PromiseLike<{ data: Row[] | null; error: { message?: string } | null }> };
      };
    };
  };
}

export type GuestFullSettleOutcome = { status: "done" } | { status: "failed"; error: string };
export type GuestFullSettleResult = "no_order" | "delivered" | "refunded" | "failed" | "already_settled" | "error";

export interface GuestRefundEmailArgs {
  to: string;
  guestOrderId: string;
  amountCents: number;
}

export interface GuestFullSettleDeps {
  /** `null` = no database; omit for getSupabaseAdmin(). */
  db?: GuestSettleDb | null;
  /** Ops alert (e-mail). */
  alert?: (text: string) => Promise<unknown>;
  now?: () => Date;
  /** G37: `null` = Stripe unavailable; omit for getStripe(). */
  stripe?: RefundCapableStripe | null;
  /** G37: the customer refund e-mail; omit for sendGuestFullReportRefunded(). */
  refundEmail?: (args: GuestRefundEmailArgs) => Promise<unknown>;
  /** G42: the negative revenue row; omit for bookAutomaticRefund(). Must not throw. */
  bookRefund?: (args: { paymentIntentId: string; amountCents: number }) => Promise<unknown>;
}

/** Stripe idempotency key of a guest Full auto-refund — one per order, ever. */
export function guestRefundIdempotencyKey(guestOrderId: string): string {
  return `guest-full-refund:${guestOrderId}`;
}

/** JSON path of the link the runner writes (report_data.fullReport.analysisId). */
export const GUEST_FULL_ANALYSIS_PATH = "report_data->fullReport->>analysisId";

async function defaultBookRefund(args: { paymentIntentId: string; amountCents: number }): Promise<unknown> {
  const { bookAutomaticRefund } = await import("@/lib/stripe/refund-revenue");
  return bookAutomaticRefund(args);
}

async function defaultAlert(text: string): Promise<unknown> {
  const { sendOpsAlert } = await import("@/lib/ops-alert");
  return sendOpsAlert(text);
}

function audCents(cents: number | null): string {
  return cents == null ? "amount unknown" : `A$${(cents / 100).toFixed(2)}`;
}

/** The ops alert for a paid guest Full order that will never get its report. No PII (no e-mail address). */
export function guestFullRefundAlertText(args: { guestOrderId: string; analysisId: string; amountCents: number | null; stripeSessionId: string | null; error: string }): string {
  return [
    `🚨 [P1] Guest Full report failed — refund needed`,
    `Guest order ${args.guestOrderId} (${audCents(args.amountCents)} paid) — the report job gave up after every attempt.`,
    `Analysis: ${args.analysisId}`,
    args.stripeSessionId ? `Stripe session: ${args.stripeSessionId}` : "Stripe session: (none on the row)",
    `Error: ${args.error.slice(0, 200)}`,
    `Action: refund the payment in Stripe, then set guest_analyses.status = 'refunded'.`,
  ].join("\n");
}

export async function settleGuestFullOrder(
  analysisId: string,
  outcome: GuestFullSettleOutcome,
  deps: GuestFullSettleDeps = {},
): Promise<GuestFullSettleResult> {
  try {
    const db = deps.db !== undefined ? deps.db : ((getSupabaseAdmin() as unknown) as GuestSettleDb | null);
    if (!db || !analysisId) return "error";

    const { data, error } = await db
      .from("guest_analyses")
      .select(GUEST_REFUND_COLUMNS)
      .eq(GUEST_FULL_ANALYSIS_PATH, analysisId)
      .eq("status", "analyzing")
      .limit(1);
    if (error) {
      console.error("[blockid:guest-analysis] settle lookup failed", { analysisId, message: error.message });
      return "error";
    }
    const order = (data ?? [])[0];
    if (!order) return "no_order";
    const guestOrderId = String(order.id);
    const nowIso = (deps.now ?? (() => new Date()))().toISOString();

    if (outcome.status === "done") {
      const { data: won, error: updErr } = await db
        .from("guest_analyses")
        .update({ status: "delivered", delivered_at: nowIso })
        .eq("id", guestOrderId)
        .eq("status", "analyzing")
        .select("id");
      if (updErr) {
        console.error("[blockid:guest-analysis] settle update failed", { guestOrderId, analysisId, message: updErr.message });
        return "error";
      }
      if (!Array.isArray(won) || won.length === 0) return "already_settled";
      console.info(`[blockid:guest-analysis] guest Full id=${guestOrderId} delivered (analysis=${analysisId})`);
      return "delivered";
    }

    // G37: a paid order that will never get its report is refunded automatically.
    return await refundClaimedRow(db, order, { analysisId, error: `report_job_failed: ${outcome.error}` }, deps);
  } catch (err) {
    console.error("[blockid:guest-analysis] settle threw", { analysisId, err: err instanceof Error ? err.message : String(err) });
    return "error";
  }
}

// ─── G37: auto-refund ────────────────────────────────────────────────────────

/** Columns the refund needs (the settle lookup reads the same). */
export const GUEST_REFUND_COLUMNS =
  "id, status, email, report_data, stripe_payment_intent, paid_amount_aud_cents, amount_paid_aud_cents, stripe_session_id";

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

async function defaultStripe(): Promise<RefundCapableStripe | null> {
  const { getStripe } = await import("@/lib/stripe");
  return getStripe() as RefundCapableStripe | null;
}

async function defaultRefundEmail(args: GuestRefundEmailArgs): Promise<unknown> {
  const { sendGuestFullReportRefunded } = await import("@/lib/email/report-order-emails");
  return sendGuestFullReportRefunded(args);
}

/** The ops line after a successful automatic refund. No PII. */
export function guestFullAutoRefundedText(args: { guestOrderId: string; analysisId: string | null; amountCents: number | null; refundId: string; error: string }): string {
  return [
    `↩️ [P2] Guest Full report failed — refunded automatically`,
    `Guest order ${args.guestOrderId} (${audCents(args.amountCents)}) — Stripe refund ${args.refundId}.`,
    args.analysisId ? `Analysis: ${args.analysisId}` : "Analysis: (hand-off never completed)",
    `Error: ${args.error.slice(0, 200)}`,
    `The customer was e-mailed. No action needed unless they write in.`,
  ].join("\n");
}

/** The ops line when the Stripe outcome is unknown — a re-send with the same key is safe. */
export function guestFullRefundUnknownText(args: { guestOrderId: string; amountCents: number | null; error: string; operator: boolean }): string {
  return [
    `🚨 [P1] Guest Full auto-refund ${args.operator ? "needs an operator" : "outcome unknown"}`,
    `Guest order ${args.guestOrderId} (${audCents(args.amountCents)}) is claimed as refunded but Stripe did not confirm: ${args.error.slice(0, 200)}`,
    `Action: check the payment in Stripe. Re-sending the refund with idempotency key ${guestRefundIdempotencyKey(args.guestOrderId)} is safe.`,
  ].join("\n");
}

/**
 * Refund a paid guest Full order that will never get its report. The row
 * must still be `analyzing`; anything else is "already_settled". Used by the
 * ReportV2 job's terminal failure (settleGuestFullOrder) and by the runner
 * when the hand-off itself fails. Never throws.
 */
export async function refundGuestFullOrder(
  guestOrderId: string,
  args: { analysisId: string | null; error: string },
  deps: GuestFullSettleDeps = {},
): Promise<GuestFullSettleResult> {
  try {
    const db = deps.db !== undefined ? deps.db : ((getSupabaseAdmin() as unknown) as GuestSettleDb | null);
    if (!db || !guestOrderId) return "error";
    const { data, error } = await db.from("guest_analyses").select(GUEST_REFUND_COLUMNS).eq("id", guestOrderId).eq("status", "analyzing").limit(1);
    if (error) {
      console.error("[blockid:guest-analysis] refund lookup failed", { guestOrderId, message: error.message });
      return "error";
    }
    const order = (data ?? [])[0];
    if (!order) return "already_settled";
    return await refundClaimedRow(db, order, args, deps);
  } catch (err) {
    console.error("[blockid:guest-analysis] refund threw", { guestOrderId, err: err instanceof Error ? err.message : String(err) });
    return "error";
  }
}

async function safeAlert(deps: GuestFullSettleDeps, text: string): Promise<void> {
  try {
    await (deps.alert ?? defaultAlert)(text);
  } catch (err) {
    console.error("[blockid:guest-analysis] refund alert failed", err instanceof Error ? err.message : String(err));
  }
}

/** Mark the order `failed` (nothing moved) + the manual "refund needed" alert. */
async function failWithManualRefund(
  db: GuestSettleDb,
  order: Row,
  args: { analysisId: string | null; error: string },
  deps: GuestFullSettleDeps,
  fromStatus: string,
  extra: Row = {},
): Promise<GuestFullSettleResult> {
  const guestOrderId = String(order.id);
  const { data: won, error: updErr } = await db
    .from("guest_analyses")
    .update({ status: "failed", error_message: args.error.slice(0, 500), ...extra })
    .eq("id", guestOrderId)
    .eq("status", fromStatus)
    .select("id");
  if (updErr) {
    console.error("[blockid:guest-analysis] settle update failed", { guestOrderId, message: updErr.message });
    return "error";
  }
  if (!Array.isArray(won) || won.length === 0) return "already_settled";
  console.error(`[blockid:guest-analysis] guest Full id=${guestOrderId} FAILED — refund needed`, { analysisId: args.analysisId, error: args.error });
  await safeAlert(
    deps,
    guestFullRefundAlertText({
      guestOrderId,
      analysisId: args.analysisId ?? "(hand-off never completed)",
      amountCents: num(order.paid_amount_aud_cents) ?? num(order.amount_paid_aud_cents),
      stripeSessionId: typeof order.stripe_session_id === "string" ? order.stripe_session_id : null,
      error: args.error,
    }),
  );
  return "failed";
}

async function refundClaimedRow(
  db: GuestSettleDb,
  order: Row,
  args: { analysisId: string | null; error: string },
  deps: GuestFullSettleDeps,
): Promise<GuestFullSettleResult> {
  const guestOrderId = String(order.id);
  const now = deps.now ?? (() => new Date());
  const amountCents = num(order.paid_amount_aud_cents) ?? num(order.amount_paid_aud_cents);
  const paymentIntentId = typeof order.stripe_payment_intent === "string" ? order.stripe_payment_intent : "";
  const stripe = deps.stripe !== undefined ? deps.stripe : await defaultStripe().catch(() => null);
  const baseData: Row = order.report_data && typeof order.report_data === "object" ? { ...(order.report_data as Row) } : {};
  delete baseData.refund;

  // Preconditions — nothing can move without a payment intent, an amount and Stripe.
  if (!paymentIntentId || !amountCents || amountCents <= 0 || !stripe) {
    const why = !paymentIntentId ? "no_payment_intent" : !stripe ? "stripe_not_configured" : "no_paid_amount";
    return failWithManualRefund(db, order, { ...args, error: `${args.error} (auto-refund skipped: ${why})` }, deps, "analyzing");
  }

  // 1. CLAIM — analyzing → refunded before any money moves.
  const refund: Row = { state: "claimed", claimed_at: now().toISOString(), reason: args.error.slice(0, 300), analysis_id: args.analysisId };
  const { data: claimed, error: claimErr } = await db
    .from("guest_analyses")
    .update({ status: "refunded", error_message: args.error.slice(0, 500), report_data: { ...baseData, refund } })
    .eq("id", guestOrderId)
    .eq("status", "analyzing")
    .select("id");
  if (claimErr) {
    console.error("[blockid:guest-analysis] refund claim failed", { guestOrderId, message: claimErr.message });
    return "error";
  }
  if (!Array.isArray(claimed) || claimed.length === 0) return "already_settled";

  // 2. STRIPE — the shared helper, fixed params, one key per order.
  const { stripeRefundOnce } = await import("@/lib/paywall/report-refund");
  const step = await stripeRefundOnce(
    stripe,
    { id: guestOrderId, paymentIntentId, amountCents },
    { scope: "guest_full_report", idempotencyKey: guestRefundIdempotencyKey(guestOrderId) },
  );

  // 3. RECORD.
  if (step.kind === "refunded") {
    await db
      .from("guest_analyses")
      .update({ report_data: { ...baseData, refund: { ...refund, state: "done", refund_id: step.id, refund_status: step.status, refunded_at: now().toISOString() } } })
      .eq("id", guestOrderId)
      .eq("status", "refunded")
      .select("id");
    console.info(`[blockid:guest-analysis] guest Full id=${guestOrderId} auto-refunded (${step.id})`);
    await (deps.bookRefund ?? defaultBookRefund)({ paymentIntentId, amountCents });
    const to = typeof order.email === "string" ? order.email : "";
    if (to) {
      try {
        await (deps.refundEmail ?? defaultRefundEmail)({ to, guestOrderId, amountCents });
      } catch (err) {
        console.warn("[blockid:guest-analysis] refund e-mail failed — non-fatal", err instanceof Error ? err.message : String(err));
      }
    }
    await safeAlert(deps, guestFullAutoRefundedText({ guestOrderId, analysisId: args.analysisId, amountCents, refundId: step.id, error: args.error }));
    return "refunded";
  }
  if (step.kind === "rejected") {
    // Definite: nothing moved — release the claim to `failed`, refund by hand.
    return failWithManualRefund(
      db,
      order,
      { ...args, error: `${args.error} (auto-refund rejected: ${step.error})` },
      deps,
      "refunded",
      { report_data: { ...baseData, refund: { ...refund, state: "rejected", last_error: step.error.slice(0, 300) } } },
    );
  }
  // Ambiguous / operator: keep the claim; a human checks Stripe.
  const operator = step.kind === "operator";
  await db
    .from("guest_analyses")
    .update({ report_data: { ...baseData, refund: { ...refund, state: operator ? "needs_operator" : "claimed", last_error: step.error.slice(0, 300) } } })
    .eq("id", guestOrderId)
    .eq("status", "refunded")
    .select("id");
  console.error(`[blockid:guest-analysis] guest Full id=${guestOrderId} auto-refund ${step.kind}`, { error: step.error });
  await safeAlert(deps, guestFullRefundUnknownText({ guestOrderId, amountCents, error: step.error, operator }));
  return "error";
}
