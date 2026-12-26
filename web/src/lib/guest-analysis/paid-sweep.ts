// G37 review F1-1 — paid guest orders that were charged but never handed off.
//
// The webhook flips a guest order pending → paid and starts the runner
// (tracked, not awaited); the runner flips paid → analyzing and hands a Full
// order to the ReportV2 job, writing `report_data.fullReport.analysisId`.
// Three holes let a paying customer get nothing, with no refund and no alert:
//
//   a) the runner never started / the origin died mid-run → the row sits at
//      `paid` or `analyzing` with no analysisId forever;
//   b) the webhook never landed (or its paid flip failed and the retry was
//      lost) → the row sits at `pending` although Stripe has the money;
//   c) the hourly reconcile cron that covered (b) was paused with the
//      e-mail crons on 25/09.
//
// This sweep runs every 2 minutes from /api/cron/report-order-drain:
//
//   STUCK — status paid|analyzing, `paid_amount_aud_cents` set (Stripe
//     confirmed money), no `fullReport.analysisId`, untouched for
//     STUCK_AFTER_MINUTES, created within MAX_AGE_HOURS (an old row is a
//     human's job, never an automatic refund on deploy):
//       attempts < MAX_ATTEMPTS → re-drive: CAS the row back to `paid` with
//         report_data.handoffSweep.attempts + 1, then start the tracked
//         runner (which claims paid → analyzing itself);
//       attempts = MAX_ATTEMPTS → CAS to `analyzing`, then
//         refundGuestFullOrder (claim-first Stripe refund, customer e-mail,
//         its own ops line) + a P1 ops alert from here.
//   PENDING — status pending with a Stripe session, older than
//     STUCK_AFTER_MINUTES, not checked in the last STUCK_AFTER_MINUTES:
//     ask Stripe. Paid → the same flip the webhook makes, start the runner,
//     alert (a missed webhook). Unpaid → stamp `reconciled_at` (throttle)
//     and leave abandonment to the hourly reconcile cron.
//   LINKED (G42) — status analyzing WITH an analysisId, untouched for
//     STUCK_AFTER_MINUTES. The job settles the order itself, once and best
//     effort; if that write failed, or the process died on the last attempt
//     (nothing re-claims a `running` row whose attempts are spent), the buyer
//     waited forever with no report and no refund. Read the job row: done →
//     settle delivered; given up → settle failed (the auto-refund path);
//     anything else still has attempts left and is left alone.
//
// THE LEASE. Every write is compare-and-set on id + status + `updated_at`
// (a trigger bumps updated_at on every UPDATE). Two sweeps — or the sweep and
// the reconcile cron — reading the same row race on that CAS; exactly one
// wins and only the winner starts a runner or refunds. A re-driven row has a
// fresh updated_at, so it is not swept again for STUCK_AFTER_MINUTES.
//
// Never throws. Every dependency is injectable; the colocated suite runs an
// in-memory store with the same CAS semantics.

import "server-only";
import type Stripe from "stripe";
import { getSupabaseAdmin } from "@/lib/supabase";
import { FULL_REPORT_MAX_ATTEMPTS } from "@/lib/analyses/first-analysis/types";

type Row = Record<string, unknown>;

export const STUCK_AFTER_MINUTES = Number(process.env.GUEST_PAID_SWEEP_STUCK_MINUTES ?? 15);
export const MAX_ATTEMPTS = 3;
export const MAX_AGE_HOURS = Number(process.env.GUEST_PAID_SWEEP_MAX_AGE_HOURS ?? 72);
const MAX_ROWS = 10;
const MAX_LINKED_ROWS = 50;
/** A last attempt still `running` after this is dead (the job budget is far below it). */
export const LINKED_DEAD_AFTER_MINUTES = 30;

export interface StuckRow {
  id: string;
  status: string;
  updated_at: string;
  created_at: string;
  report_data: unknown;
  paid_amount_aud_cents: number | null;
}

export interface PendingRow {
  id: string;
  status: string;
  updated_at: string;
  created_at: string;
  stripe_session_id: string | null;
}

export interface LinkedJob {
  status: string | null;
  attempts: number;
  startedAt: string | null;
}

export interface GuestSweepStore {
  listLinked(args: { updatedBefore: string; createdAfter: string; limit: number }): Promise<Array<{ id: string; analysisId: string }>>;
  /** The ReportV2 job behind an order; null = the analysis row is gone. Throws when it cannot be read. */
  readJob(analysisId: string): Promise<LinkedJob | null>;
  listStuck(args: { updatedBefore: string; createdAfter: string; limit: number }): Promise<StuckRow[]>;
  listPending(args: { createdBefore: string; createdAfter: string; checkedBefore: string; limit: number }): Promise<PendingRow[]>;
  /** Compare-and-set on id + status + updated_at. true = this caller won. */
  claim(id: string, expect: { status: string; updatedAt: string }, patch: Row): Promise<boolean>;
}

export type SessionRetriever = { checkout: { sessions: { retrieve(id: string): Promise<Stripe.Checkout.Session> } } };

export interface GuestSweepDeps {
  store?: GuestSweepStore | null;
  /** `null` = Stripe unavailable (the pending check is skipped). */
  stripe?: SessionRetriever | null;
  startRunner?: (guestAnalysisId: string, source: string) => unknown;
  refund?: (guestAnalysisId: string, args: { analysisId: string | null; error: string }) => Promise<string>;
  settle?: (analysisId: string, outcome: { status: "done" } | { status: "failed"; error: string }) => Promise<string>;
  /** Books a sale the webhook never saw. */
  recordSale?: (guestAnalysisId: string, session: Stripe.Checkout.Session) => Promise<unknown>;
  alert?: (text: string) => Promise<unknown>;
  now?: () => Date;
}

export interface SweepEntry {
  id: string;
  action: "rerun" | "settled" | "settle_error" | "refunded" | "refund_error" | "paid_recovered" | "still_unpaid" | "lookup_failed" | "lease_lost";
  attempts?: number;
  detail?: string;
}

export interface SweepResult {
  checked: number;
  entries: SweepEntry[];
  skipped?: string;
}

/** The pending → paid patch for a session Stripe says is paid (webhook + reconcile + sweep). */
export function paidPatchFromSession(session: Stripe.Checkout.Session, nowIso: string): Row {
  const patch: Row = {
    status: "paid",
    stripe_payment_intent: typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null),
    paid_amount_aud_cents: session.amount_total ?? null,
    stripe_session_status: `${session.status ?? "unknown"}/${session.payment_status ?? "unknown"}`,
    reconciled_at: nowIso,
  };
  if (typeof session.amount_total === "number") patch.amount_paid_aud_cents = session.amount_total;
  return patch;
}

export function isSessionPaid(session: Pick<Stripe.Checkout.Session, "payment_status">): boolean {
  return session.payment_status === "paid" || session.payment_status === "no_payment_required";
}

function obj(v: unknown): Row {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
}

function attemptsOf(reportData: unknown): number {
  const n = obj(obj(reportData).handoffSweep).attempts;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
}

/** P1 ops line when the sweep gives up and refunds. No PII. */
export function sweepGaveUpText(args: { id: string; attempts: number; amountCents: number | null; refund: string }): string {
  const amount = args.amountCents == null ? "amount unknown" : `A$${(args.amountCents / 100).toFixed(2)}`;
  return [
    `🚨 [P1] Guest order never handed off — auto-refund ${args.refund}`,
    `Guest order ${args.id} (${amount} paid) had no report job after ${args.attempts} re-drive attempt(s).`,
    args.refund === "refunded"
      ? "Refunded automatically; the customer was e-mailed."
      : "Action: check the order + payment in Stripe (see the refund alert for details).",
  ].join("\n");
}

async function defaultAlert(text: string): Promise<unknown> {
  const { sendOpsAlert } = await import("@/lib/ops-alert");
  return sendOpsAlert(text);
}

async function defaultRefund(id: string, args: { analysisId: string | null; error: string }): Promise<string> {
  const { refundGuestFullOrder } = await import("./full-settle");
  return refundGuestFullOrder(id, args);
}

async function defaultStartRunner(id: string, source: string): Promise<unknown> {
  const { startGuestAnalysisRunner } = await import("./start-runner");
  return startGuestAnalysisRunner(id, source);
}

async function defaultStripe(): Promise<SessionRetriever | null> {
  const { getStripe, isStripeConfigured } = await import("@/lib/stripe");
  return isStripeConfigured() ? ((getStripe() as unknown) as SessionRetriever | null) : null;
}

async function defaultSettle(analysisId: string, outcome: { status: "done" } | { status: "failed"; error: string }): Promise<string> {
  const { settleGuestFullOrder } = await import("./full-settle");
  return settleGuestFullOrder(analysisId, outcome);
}

async function defaultRecordSale(guestAnalysisId: string, session: Stripe.Checkout.Session): Promise<unknown> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;
  const { recordGuestSale } = await import("./guest-revenue");
  return recordGuestSale(supabase, { session, guestAnalysisId, eventKey: `guest_sweep_${session.id}`, source: "sweep:guest_paid" });
}

/** What a linked order's job says about the order; null = still in play. */
export function linkedOutcome(job: LinkedJob | null, maxAttempts: number, nowMs: number): { status: "done" } | { status: "failed"; error: string } | null {
  if (!job) return { status: "failed", error: "analysis row missing" };
  if (job.status === "done") return { status: "done" };
  if (job.attempts < maxAttempts) return null;
  if (job.status === "failed") return { status: "failed", error: `report job failed after ${job.attempts} attempts` };
  const started = job.startedAt ? Date.parse(job.startedAt) : 0;
  if (job.status === "running" && nowMs - started > LINKED_DEAD_AFTER_MINUTES * 60_000) {
    return { status: "failed", error: `report job died on attempt ${job.attempts}` };
  }
  return null;
}

async function safeAlert(alert: (t: string) => Promise<unknown>, text: string): Promise<void> {
  try {
    await alert(text);
  } catch (err) {
    console.error("[blockid:guest-sweep] alert failed", err instanceof Error ? err.message : String(err));
  }
}

export async function sweepPaidGuestOrders(deps: GuestSweepDeps = {}): Promise<SweepResult> {
  const entries: SweepEntry[] = [];
  try {
    const store = deps.store !== undefined ? deps.store : supabaseGuestSweepStore();
    if (!store) return { checked: 0, entries, skipped: "no_database" };
    const now = (deps.now ?? (() => new Date()))();
    const nowIso = now.toISOString();
    const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MINUTES * 60_000).toISOString();
    const createdAfter = new Date(now.getTime() - MAX_AGE_HOURS * 3_600_000).toISOString();
    const startRunner = deps.startRunner ?? defaultStartRunner;
    const alert = deps.alert ?? defaultAlert;
    const refund = deps.refund ?? defaultRefund;

    // ── STUCK: paid but never handed off ─────────────────────────────────
    const stuck = await store.listStuck({ updatedBefore: stuckBefore, createdAfter, limit: MAX_ROWS });
    for (const row of stuck) {
      const attempts = attemptsOf(row.report_data);
      const rd = obj(row.report_data);
      const lease = { status: row.status, updatedAt: row.updated_at };

      if (attempts >= MAX_ATTEMPTS) {
        // Hold the row as `analyzing` (what refundGuestFullOrder claims from).
        const won = await store.claim(row.id, lease, {
          status: "analyzing",
          report_data: { ...rd, handoffSweep: { ...obj(rd.handoffSweep), attempts, gaveUpAt: nowIso } },
        });
        if (!won) {
          entries.push({ id: row.id, action: "lease_lost", attempts });
          continue;
        }
        const outcome = await refund(row.id, { analysisId: null, error: `handoff_not_completed_after_${attempts}_attempts` });
        await safeAlert(alert, sweepGaveUpText({ id: row.id, attempts, amountCents: row.paid_amount_aud_cents, refund: outcome }));
        entries.push({ id: row.id, action: outcome === "refunded" ? "refunded" : "refund_error", attempts, detail: outcome });
        continue;
      }

      const won = await store.claim(row.id, lease, {
        status: "paid",
        report_data: { ...rd, handoffSweep: { attempts: attempts + 1, lastAt: nowIso, from: row.status } },
      });
      if (!won) {
        entries.push({ id: row.id, action: "lease_lost", attempts });
        continue;
      }
      void Promise.resolve()
        .then(() => startRunner(row.id, "paid_sweep"))
        .catch((err) => console.error("[blockid:guest-sweep] runner start failed", { id: row.id, err: String(err) }));
      entries.push({ id: row.id, action: "rerun", attempts: attempts + 1 });
    }

    // ── LINKED: handed off, but the job's settlement never landed ─────────
    const linked = await store.listLinked({ updatedBefore: stuckBefore, createdAfter, limit: MAX_LINKED_ROWS });
    for (const row of linked) {
      try {
        const outcome = linkedOutcome(await store.readJob(row.analysisId), FULL_REPORT_MAX_ATTEMPTS, now.getTime());
        if (!outcome) continue;
        // settle/refund claim the row themselves (analyzing → …), so two sweeps never both act.
        const result = await (deps.settle ?? defaultSettle)(row.analysisId, outcome);
        entries.push({ id: row.id, action: result === "error" ? "settle_error" : "settled", detail: result });
      } catch (err) {
        entries.push({ id: row.id, action: "settle_error", detail: (err instanceof Error ? err.message : String(err)).slice(0, 160) });
      }
    }

    // ── PENDING: Stripe has the money, we never heard ─────────────────────
    const stripe = deps.stripe !== undefined ? deps.stripe : await defaultStripe().catch(() => null);
    if (stripe) {
      const pending = await store.listPending({ createdBefore: stuckBefore, createdAfter, checkedBefore: stuckBefore, limit: MAX_ROWS });
      for (const row of pending) {
        if (!row.stripe_session_id) continue;
        const lease = { status: "pending", updatedAt: row.updated_at };
        let session: Stripe.Checkout.Session;
        try {
          session = await stripe.checkout.sessions.retrieve(row.stripe_session_id);
        } catch (err) {
          await store.claim(row.id, lease, { reconciled_at: nowIso });
          entries.push({ id: row.id, action: "lookup_failed", detail: (err instanceof Error ? err.message : String(err)).slice(0, 160) });
          continue;
        }
        if (!isSessionPaid(session)) {
          await store.claim(row.id, lease, {
            reconciled_at: nowIso,
            stripe_session_status: `${session.status ?? "unknown"}/${session.payment_status ?? "unknown"}`,
          });
          entries.push({ id: row.id, action: "still_unpaid" });
          continue;
        }
        const won = await store.claim(row.id, lease, paidPatchFromSession(session, nowIso));
        if (!won) {
          entries.push({ id: row.id, action: "lease_lost" });
          continue;
        }
        await Promise.resolve()
          .then(() => (deps.recordSale ?? defaultRecordSale)(row.id, session))
          .catch((err) => console.error("[blockid:guest-sweep] sale booking failed", { id: row.id, err: String(err) }));
        void Promise.resolve()
          .then(() => startRunner(row.id, "paid_sweep_missed_webhook"))
          .catch((err) => console.error("[blockid:guest-sweep] runner start failed", { id: row.id, err: String(err) }));
        entries.push({ id: row.id, action: "paid_recovered" });
      }
    }

    const rerun = entries.filter((e) => e.action === "rerun" || e.action === "paid_recovered");
    if (rerun.length > 0) {
      await safeAlert(
        alert,
        `⚠️ [P2] Guest paid-order sweep re-drove ${rerun.length} order(s) the webhook/runner left behind: ` +
          rerun.map((e) => `${e.id} (${e.action}${e.attempts ? ` #${e.attempts}` : ""})`).join(", "),
      );
    }
    return { checked: stuck.length + linked.length, entries };
  } catch (err) {
    console.error("[blockid:guest-sweep] sweep threw", err instanceof Error ? err.message : String(err));
    return { checked: 0, entries, skipped: "error" };
  }
}

// ── Supabase store ─────────────────────────────────────────────────────────

const STUCK_COLUMNS = "id, status, updated_at, created_at, report_data, paid_amount_aud_cents";
const PENDING_COLUMNS = "id, status, updated_at, created_at, stripe_session_id";

export function supabaseGuestSweepStore(): GuestSweepStore | null {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  return {
    async listStuck({ updatedBefore, createdAfter, limit }) {
      const { data, error } = await supabase
        .from("guest_analyses")
        .select(STUCK_COLUMNS)
        .in("status", ["paid", "analyzing"])
        .not("paid_amount_aud_cents", "is", null)
        .is("report_data->fullReport->>analysisId", null)
        .lt("updated_at", updatedBefore)
        .gt("created_at", createdAfter)
        .order("updated_at", { ascending: true })
        .limit(limit);
      if (error) {
        console.error("[blockid:guest-sweep] stuck scan failed", error.message);
        return [];
      }
      return (data ?? []) as StuckRow[];
    },
    async listLinked({ updatedBefore, createdAfter, limit }) {
      const { data, error } = await supabase
        .from("guest_analyses")
        .select("id, report_data")
        .eq("status", "analyzing")
        .not("report_data->fullReport->>analysisId", "is", null)
        .lt("updated_at", updatedBefore)
        .gt("created_at", createdAfter)
        .order("updated_at", { ascending: true })
        .limit(limit);
      if (error) {
        console.error("[blockid:guest-sweep] linked scan failed", error.message);
        return [];
      }
      return ((data ?? []) as Row[]).flatMap((r) => {
        const analysisId = obj(obj(r.report_data).fullReport).analysisId;
        return typeof analysisId === "string" && analysisId ? [{ id: String(r.id), analysisId }] : [];
      });
    },
    async readJob(analysisId) {
      const { data, error } = await supabase
        .from("analyses")
        .select("full_report_status, full_report_attempts, full_report_started_at")
        .eq("id", analysisId)
        .maybeSingle();
      if (error) throw new Error(`job look-up failed: ${error.message}`);
      if (!data) return null;
      const r = data as Row;
      return {
        status: typeof r.full_report_status === "string" ? r.full_report_status : null,
        attempts: Number(r.full_report_attempts ?? 0),
        startedAt: typeof r.full_report_started_at === "string" ? r.full_report_started_at : null,
      };
    },
    async listPending({ createdBefore, createdAfter, checkedBefore, limit }) {
      const { data, error } = await supabase
        .from("guest_analyses")
        .select(PENDING_COLUMNS)
        .eq("status", "pending")
        .not("stripe_session_id", "is", null)
        .lt("created_at", createdBefore)
        .gt("created_at", createdAfter)
        .or(`reconciled_at.is.null,reconciled_at.lt.${checkedBefore}`)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) {
        console.error("[blockid:guest-sweep] pending scan failed", error.message);
        return [];
      }
      return (data ?? []) as PendingRow[];
    },
    async claim(id, expect, patch) {
      const { data, error } = await supabase
        .from("guest_analyses")
        .update(patch)
        .eq("id", id)
        .eq("status", expect.status)
        .eq("updated_at", expect.updatedAt)
        .select("id");
      if (error) {
        console.error("[blockid:guest-sweep] claim failed", { id, message: error.message });
        return false;
      }
      return Array.isArray(data) && data.length > 0;
    },
  };
}
