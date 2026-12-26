/**
 * GET/POST /api/cron/report-order-drain — Trust Business Report queue drain.
 *
 * Stage 3 Batch A sub-task A2. Invoked by cron every 2 minutes (see
 * scripts/crontab.production). Drains report_generation_queue up to
 * MAX_PER_INVOCATION rows per tick for backpressure so a burst of paid
 * orders never blocks the event loop or overruns the AI budget.
 *
 * Auth: two accepted patterns to mirror sibling cron routes without
 * forcing the runner script to change:
 *   * Authorization: Bearer <CRON_SECRET>   (matches blockchain-sync)
 *   * x-cron-secret: <CRON_SECRET>          (matches bq-export)
 *
 * Env vars required:
 *   * CRON_SECRET — shared secret for cron auth (set in web/.env)
 *
 * Lease reclaim (O08): before draining, `reclaimExpiredOrders()` re-queues
 * `running` rows whose worker died (no heartbeat for > 10 min, claim older
 * than the pipeline budget), or fails + refunds them once their attempts
 * are spent. A no-op until pending-authority/0472 is applied.
 *
 * Balance pause (G35 A3): while the hourly /api/cron/ai-balance check rates
 * the DeepInfra balance critical (lib/ai/balance-flags.ts), no order is
 * claimed — paid orders stay `queued` instead of burning their retries into a
 * refund, and drain again on the first tick after the flag clears.
 *
 * Guest paid-order sweep (G37 F1-1): before the drain, paid guest orders the
 * webhook / runner left without a report job are re-driven (3 attempts,
 * then the claim-first auto-refund + a P1 alert), and pending guest orders
 * whose Stripe session is actually paid are flipped and run. See
 * lib/guest-analysis/paid-sweep.ts. Not gated by the balance pause: a
 * re-driven hand-off queues its own ReportV2 job.
 *
 * Paid-session recovery (G42): signed-in report orders and Money Finder
 * reports Stripe says are paid but we never recorded, plus PAID orders with
 * no queue row. See lib/stripe/paid-session-recovery.ts.
 *
 * Response:
 *   { ok: true, processed, remaining, results[], reclaimed[], paused?, guestSweep? }
 *   { ok: false, error }
 */

import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import {
  processNextQueuedOrder,
  reclaimExpiredOrders,
  type ReclaimResult,
} from "@/lib/paywall/report-order-worker";
import { generateTrustReportForOrder } from "@/lib/paywall/report-generator";
import { refundFailedOrder } from "@/lib/paywall/report-refund";
import {
  alertUnrefundedFailedOrders,
  reconcileStaleRefundClaims,
  retryReleasedCreditRefunds,
  type ReconcileResult,
  type RetryResult,
  type UnrefundedResult,
} from "@/lib/paywall/report-refund-reconcile";
import { mdEscape, sendOpsAlert } from "@/lib/ops-alert";
import { isCronAuthorised } from "@/lib/security/cron-auth";
import type { SettledOrder } from "@/lib/paywall/report-order-worker";
import { readBalanceFlags } from "@/lib/ai/balance-flags";
import { recoverPaidSessions, type PaidRecoveryResult } from "@/lib/stripe/paid-session-recovery";
import { sweepPaidGuestOrders, type SweepResult } from "@/lib/guest-analysis/paid-sweep";

/** G35 Pricing v5 (D29): Verified SLA days from platform_config (default 2). */
async function verifiedSlaBusinessDays(): Promise<number> {
  const { readPaygConfig } = await import("@/lib/pricing/payg-flag");
  return (await readPaygConfig()).verified_sla_business_days;
}

/**
 * G35 Pricing v5 (gap G4): a v5 order reached READY / IN_REVIEW → the
 * report-delivery e-mail (T-class, still sent while marketing is paused).
 * Legacy orders never reach this hook.
 */
async function onSettled(order: SettledOrder): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;
  const [{ notifyPaygOrderSettled }, emails] = await Promise.all([
    import("@/lib/pricing/payg-fulfilment"),
    import("@/lib/email/report-order-emails"),
  ]);
  await notifyPaygOrderSettled(supabase, order, {
    email: { ready: emails.sendReportOrderReady, inReview: emails.sendReportOrderInReview },
    slaBusinessDays: verifiedSlaBusinessDays,
  });
}

export const dynamic = "force-dynamic";
// Background generation may take up to REPORT_ORDER_DEADLINE_MS (7 min) + grace.
export const maxDuration = 480;

/** Max rows drained per invocation. Backpressure guard: at 2-min cadence
 *  this caps throughput at ~150 reports/hour which is well within the AI
 *  provider quotas the pipeline holds. */
// G19: one full-budget report per tick (≈7 min max); the cron runs every 2 min
// and claims are status-guarded, so parallel ticks take different orders.
const MAX_PER_INVOCATION = 1;

function isAuthorized(request: Request): boolean {
  return isCronAuthorised(request, { xCronSecretHeader: true });
}

/**
 * Refund hook (§8.8). Invoked by the worker only after an order has
 * exhausted its retries and landed in FAILED. Never throws — a failed
 * reversal is logged and the order stays FAILED for the next tick.
 */
async function refundOrder(input: {
  orderId: string;
  reason: string;
}): Promise<void> {
  const outcome = await refundFailedOrder(input);
  if (!outcome.ok) {
    console.error("[blockid:report-order-drain] refund failed", {
      orderId: input.orderId,
      reason: outcome.reason,
    });
    return;
  }
  console.warn("[blockid:report-order-drain] order refunded", {
    orderId: input.orderId,
    path: outcome.path,
    refundId: outcome.refundId,
  });
}

async function handle(request: Request): Promise<Response> {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase not configured" },
      { status: 503 },
    );
  }

  // ── Lease reclaim first, so a re-queued order can be drained this tick.
  let reclaim: ReclaimResult = { checked: 0, reclaimed: [] };
  try {
    reclaim = await reclaimExpiredOrders({ refundOrder });
  } catch (err) {
    // Never block the drain on the sweep — next tick retries it.
    console.error(
      "[blockid:report-order-drain] reclaim threw",
      err instanceof Error ? err.message : String(err),
    );
  }

  // ── G37 F1-1: paid guest orders never handed off / missed webhooks.
  let guestSweep: SweepResult | null = null;
  try {
    guestSweep = await sweepPaidGuestOrders();
  } catch (err) {
    console.error(
      "[blockid:report-order-drain] guest sweep threw",
      err instanceof Error ? err.message : String(err),
    );
  }

  // ── G42: paid report_order / funding_report sessions the webhook missed,
  // and PAID orders whose queue insert failed.
  let paidRecovery: PaidRecoveryResult | null = null;
  try {
    paidRecovery = await recoverPaidSessions();
  } catch (err) {
    console.error("[blockid:report-order-drain] paid-session recovery threw", err instanceof Error ? err.message : String(err));
  }

  const results: Array<{
    orderId?: string;
    status?: string;
    reason?: string;
    refunded?: boolean;
  }> = [];
  let processed = 0;
  // G35 A3: DeepInfra balance critical → queue, do not claim (see header).
  const paused = readBalanceFlags().deepinfra_critical ? "deepinfra_balance_critical" : null;

  for (let i = 0; !paused && i < MAX_PER_INVOCATION; i += 1) {
    let outcome;
    try {
      outcome = await processNextQueuedOrder({
        // Real multi-agent pipeline (§8.6) — replaces the former
        // `rpt-placeholder-…` stub that made READY orders resolve to
        // nothing. Kept in @/lib/paywall/report-generator so the worker
        // library stays free of the heavy orchestrator import chain.
        generateReport: generateTrustReportForOrder,
        refundOrder,
        verifiedSlaBusinessDays,
        onSettled,
      });
    } catch (err) {
      console.error(
        "[blockid:report-order-drain] worker threw",
        err instanceof Error ? err.message : String(err),
      );
      results.push({
        reason: err instanceof Error ? err.message : "worker_threw",
      });
      break;
    }

    if (!outcome.processed) break;
    processed += 1;
    results.push({
      orderId: outcome.orderId,
      status: outcome.status,
      reason: outcome.reason,
      refunded: outcome.refunded,
    });
  }

  // ── G36 refund safety net (after the drain, so this tick's refunds have
  // settled): finish refund claims a dead process or an ambiguous Stripe
  // answer left behind, retry credit refunds released on a transient
  // nothing-moved failure, then alert on paid FAILED orders nobody refunded.
  // None of them throws out of the tick.
  const alert = (text: string) => sendOpsAlert(mdEscape(text));
  let refundReconcile: ReconcileResult | null = null;
  let refundRetry: RetryResult | null = null;
  let unrefunded: UnrefundedResult | null = null;
  try {
    refundReconcile = await reconcileStaleRefundClaims({ alert });
  } catch (err) {
    console.error("[blockid:report-order-drain] refund reconcile threw", err instanceof Error ? err.message : String(err));
  }
  try {
    refundRetry = await retryReleasedCreditRefunds({ refund: refundFailedOrder });
  } catch (err) {
    console.error("[blockid:report-order-drain] refund retry threw", err instanceof Error ? err.message : String(err));
  }
  try {
    unrefunded = await alertUnrefundedFailedOrders({ alert });
  } catch (err) {
    console.error("[blockid:report-order-drain] unrefunded sweep threw", err instanceof Error ? err.message : String(err));
  }

  // Cheap "remaining" probe so the ops dashboard can graph backlog.
  let remaining = 0;
  try {
    const { count } = await supabase
      .from("report_generation_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", "queued");
    remaining = count ?? 0;
  } catch {
    // Non-fatal — backlog probe is best-effort.
  }

  // Match sibling crons: noop=true suppresses cron-health.jsonl noise
  // when there's genuinely nothing to do.
  const body: Record<string, unknown> = {
    ok: true,
    processed,
    remaining,
    results,
    reclaimed: reclaim.reclaimed.map((r) => ({
      orderId: r.orderId,
      action: r.action,
      attempts: r.attempts,
      refunded: r.refunded,
    })),
  };
  if (reclaim.skipped) body.reclaimSkipped = reclaim.skipped;
  if (guestSweep && guestSweep.entries.length > 0) body.guestSweep = guestSweep.entries;
  if (paidRecovery && paidRecovery.entries.length > 0) body.paidRecovery = paidRecovery.entries;
  if (paused) body.paused = paused;
  const refundWork = refundReconcile ? refundReconcile.checked + refundReconcile.operator.length : 0;
  if (refundWork > 0 && refundReconcile) {
    body.refundReconcile = {
      completed: refundReconcile.completed,
      kept: refundReconcile.kept,
      released: refundReconcile.released,
      operator: refundReconcile.operator,
    };
  }
  if (refundRetry && refundRetry.retried.length > 0) {
    body.refundRetry = { retried: refundRetry.retried, refunded: refundRetry.refunded, failed: refundRetry.failed };
  }
  if (unrefunded && unrefunded.found.length > 0) {
    body.unrefundedFailed = { count: unrefunded.found.length, alerted: unrefunded.alerted };
  }
  if (
    processed === 0 &&
    remaining === 0 &&
    reclaim.reclaimed.length === 0 &&
    refundWork === 0 &&
    !body.refundRetry &&
    !body.unrefundedFailed &&
    !body.guestSweep &&
    !body.paidRecovery
  ) {
    body.noop = true;
  }

  return NextResponse.json(body);
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
