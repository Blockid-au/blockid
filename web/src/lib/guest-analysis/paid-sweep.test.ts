// G37 F1-1 — the paid guest-order sweep: re-drive, give up → refund + alert,
// missed-webhook recovery, and the updated_at lease (two sweeps never both act).
//
// The in-memory store mirrors the Supabase store's contract: the list
// filters, and claim() = compare-and-set on id + status + updated_at with a
// trigger-style updated_at bump on every successful write.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  MAX_ATTEMPTS,
  paidPatchFromSession,
  sweepPaidGuestOrders,
  type GuestSweepDeps,
  type GuestSweepStore,
  type LinkedJob,
  type PendingRow,
  type StuckRow,
} from "./paid-sweep";

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-12T12:00:00.000Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

class MemoryStore implements GuestSweepStore {
  rows = new Map<string, Row>();
  private tick = 0;
  claims: Array<{ id: string; patch: Row; won: boolean }> = [];

  jobs = new Map<string, LinkedJob | Error>();
  async listLinked({ updatedBefore, createdAfter, limit }: { updatedBefore: string; createdAfter: string; limit: number }) {
    return [...this.rows.values()]
      .filter((r) => r.status === "analyzing" && String(r.updated_at) < updatedBefore && String(r.created_at) > createdAfter)
      .flatMap((r) => {
        const analysisId = ((r.report_data as Row | null)?.fullReport as Row | undefined)?.analysisId;
        return analysisId ? [{ id: String(r.id), analysisId: String(analysisId) }] : [];
      })
      .slice(0, limit);
  }
  async readJob(analysisId: string) {
    const j = this.jobs.get(analysisId);
    if (j instanceof Error) throw j;
    return j ?? null;
  }

  add(row: Row) {
    this.rows.set(String(row.id), { report_data: null, paid_amount_aud_cents: null, stripe_session_id: null, reconciled_at: null, ...row });
  }
  get(id: string) {
    return this.rows.get(id)!;
  }
  async listStuck({ updatedBefore, createdAfter, limit }: { updatedBefore: string; createdAfter: string; limit: number }) {
    return [...this.rows.values()]
      .filter((r) => (r.status === "paid" || r.status === "analyzing") && r.paid_amount_aud_cents != null)
      .filter((r) => !((r.report_data as Row | null)?.fullReport as Row | undefined)?.analysisId)
      .filter((r) => String(r.updated_at) < updatedBefore && String(r.created_at) > createdAfter)
      .slice(0, limit)
      .map((r) => ({ ...r }) as unknown as StuckRow);
  }
  async listPending({ createdBefore, createdAfter, checkedBefore, limit }: { createdBefore: string; createdAfter: string; checkedBefore: string; limit: number }) {
    return [...this.rows.values()]
      .filter((r) => r.status === "pending" && r.stripe_session_id)
      .filter((r) => String(r.created_at) < createdBefore && String(r.created_at) > createdAfter)
      .filter((r) => r.reconciled_at == null || String(r.reconciled_at) < checkedBefore)
      .slice(0, limit)
      .map((r) => ({ ...r }) as unknown as PendingRow);
  }
  async claim(id: string, expect: { status: string; updatedAt: string }, patch: Row) {
    const r = this.rows.get(id);
    const won = !!r && r.status === expect.status && r.updated_at === expect.updatedAt;
    if (won) Object.assign(r!, patch, { updated_at: new Date(NOW.getTime() + ++this.tick).toISOString() });
    this.claims.push({ id, patch, won });
    return won;
  }
}

let store: MemoryStore;
let startRunner: ReturnType<typeof vi.fn>;
let refund: ReturnType<typeof vi.fn>;
let alert: ReturnType<typeof vi.fn>;
let retrieve: ReturnType<typeof vi.fn>;
let settle: ReturnType<typeof vi.fn>;
let recordSale: ReturnType<typeof vi.fn>;

function deps(over: Partial<GuestSweepDeps> = {}): GuestSweepDeps {
  return {
    store,
    stripe: { checkout: { sessions: { retrieve: retrieve as never } } },
    startRunner: startRunner as never,
    refund: refund as never,
    settle: settle as never,
    recordSale: recordSale as never,
    alert: alert as never,
    now: () => NOW,
    ...over,
  };
}

beforeEach(() => {
  store = new MemoryStore();
  startRunner = vi.fn(async () => ({ success: true }));
  refund = vi.fn(async () => "refunded");
  alert = vi.fn(async () => undefined);
  retrieve = vi.fn();
  settle = vi.fn(async () => "delivered");
  recordSale = vi.fn(async () => true);
});

const stuck = (over: Row = {}): Row => ({
  id: "g-1",
  status: "analyzing",
  created_at: ago(40),
  updated_at: ago(20),
  paid_amount_aud_cents: 999,
  report_data: { payg: { tier: "full" } },
  ...over,
});

describe("STUCK paid orders", () => {
  it("re-drives a paid order with no analysisId: CAS back to paid, attempts+1, runner started", async () => {
    store.add(stuck());
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries).toEqual([{ id: "g-1", action: "rerun", attempts: 1 }]);
    expect(store.get("g-1")).toMatchObject({ status: "paid", report_data: { payg: { tier: "full" }, handoffSweep: { attempts: 1, from: "analyzing" } } });
    await vi.waitFor(() => expect(startRunner).toHaveBeenCalledWith("g-1", "paid_sweep"));
    expect(refund).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it("also re-drives a row stuck at `paid` (runner never started)", async () => {
    store.add(stuck({ status: "paid" }));
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries[0]).toMatchObject({ action: "rerun", attempts: 1 });
  });

  it("leaves alone: young rows, handed-off rows, unpaid rows, rows older than the max age", async () => {
    store.add(stuck({ id: "young", updated_at: ago(5) }));
    store.add(stuck({ id: "handed", report_data: { fullReport: { analysisId: "a-1" } } }));
    store.jobs.set("a-1", { status: "running", attempts: 1, startedAt: ago(5) });
    store.add(stuck({ id: "unpaid", paid_amount_aud_cents: null }));
    store.add(stuck({ id: "ancient", created_at: ago(60 * 24 * 10) }));
    store.add(stuck({ id: "done", status: "delivered" }));
    const r = await sweepPaidGuestOrders(deps({ stripe: null }));
    expect(r.entries).toEqual([]);
    expect(startRunner).not.toHaveBeenCalled();
  });

  it(`after ${MAX_ATTEMPTS} attempts: refund (claim-first helper) + P1 ops alert, no rerun`, async () => {
    store.add(stuck({ status: "paid", report_data: { payg: { tier: "full" }, handoffSweep: { attempts: MAX_ATTEMPTS } } }));
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries).toEqual([{ id: "g-1", action: "refunded", attempts: MAX_ATTEMPTS, detail: "refunded" }]);
    // Held as `analyzing` first — what refundGuestFullOrder claims from.
    expect(store.claims[0]).toMatchObject({ won: true, patch: { status: "analyzing" } });
    expect(refund).toHaveBeenCalledWith("g-1", { analysisId: null, error: `handoff_not_completed_after_${MAX_ATTEMPTS}_attempts` });
    expect(startRunner).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(String(alert.mock.calls[0][0])).toContain("[P1]");
    expect(String(alert.mock.calls[0][0])).toContain("A$9.99");
  });

  it("a refund that did not complete is reported (refund_error) and alerted", async () => {
    refund.mockResolvedValueOnce("error");
    store.add(stuck({ report_data: { handoffSweep: { attempts: MAX_ATTEMPTS } } }));
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries[0]).toMatchObject({ action: "refund_error", detail: "error" });
    expect(String(alert.mock.calls[0][0])).toContain("Action:");
  });

  it("three ticks 15 min apart: rerun, rerun, rerun, then refund", async () => {
    store.add(stuck());
    let t = NOW.getTime();
    const actions: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      t += 20 * 60_000;
      // The runner never finishes: the row is just left as the sweep wrote it.
      const r = await sweepPaidGuestOrders(deps({ now: () => new Date(t) }));
      actions.push(...r.entries.map((e) => e.action));
    }
    expect(actions).toEqual(["rerun", "rerun", "rerun", "refunded"]);
    expect(startRunner).toHaveBeenCalledTimes(3);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("LEASE: two concurrent sweeps on the same row — exactly one re-drives it", async () => {
    store.add(stuck());
    const [a, b] = await Promise.all([sweepPaidGuestOrders(deps()), sweepPaidGuestOrders(deps())]);
    const actions = [...a.entries, ...b.entries].map((e) => e.action).sort();
    expect(actions).toEqual(["lease_lost", "rerun"]);
    await vi.waitFor(() => expect(startRunner).toHaveBeenCalledTimes(1));
  });

  it("LEASE: two concurrent sweeps at the give-up point — exactly one refunds", async () => {
    store.add(stuck({ report_data: { handoffSweep: { attempts: MAX_ATTEMPTS } } }));
    const [a, b] = await Promise.all([sweepPaidGuestOrders(deps()), sweepPaidGuestOrders(deps())]);
    expect([...a.entries, ...b.entries].map((e) => e.action).sort()).toEqual(["lease_lost", "refunded"]);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("LEASE: a row the runner touched after the scan is not re-driven", async () => {
    store.add(stuck());
    const real = store.listStuck.bind(store);
    store.listStuck = async (a) => {
      const rows = await real(a);
      store.get("g-1").updated_at = ago(0); // the runner wrote meanwhile
      return rows;
    };
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries).toEqual([{ id: "g-1", action: "lease_lost", attempts: 0 }]);
    expect(startRunner).not.toHaveBeenCalled();
  });
});

describe("PENDING orders Stripe says are paid", () => {
  const pending = (over: Row = {}): Row => ({
    id: "p-1",
    status: "pending",
    created_at: ago(30),
    updated_at: ago(30),
    stripe_session_id: "cs_live_abc",
    ...over,
  });

  it("a paid session: the webhook's flip, runner started, alert", async () => {
    store.add(pending());
    retrieve.mockResolvedValue({ id: "cs_live_abc", status: "complete", payment_status: "paid", amount_total: 999, payment_intent: "pi_1" });
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries).toEqual([{ id: "p-1", action: "paid_recovered" }]);
    expect(store.get("p-1")).toMatchObject({ status: "paid", paid_amount_aud_cents: 999, amount_paid_aud_cents: 999, stripe_payment_intent: "pi_1", stripe_session_status: "complete/paid" });
    await vi.waitFor(() => expect(startRunner).toHaveBeenCalledWith("p-1", "paid_sweep_missed_webhook"));
    expect(String(alert.mock.calls[0][0])).toContain("p-1");
  });

  it("an unpaid session is stamped (throttled) and left pending for the reconcile cron", async () => {
    store.add(pending());
    retrieve.mockResolvedValue({ id: "cs_live_abc", status: "open", payment_status: "unpaid" });
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries).toEqual([{ id: "p-1", action: "still_unpaid" }]);
    expect(store.get("p-1")).toMatchObject({ status: "pending", reconciled_at: NOW.toISOString() });
    // Next tick 2 minutes later: not asked again.
    retrieve.mockClear();
    await sweepPaidGuestOrders(deps({ now: () => new Date(NOW.getTime() + 2 * 60_000) }));
    expect(retrieve).not.toHaveBeenCalled();
    expect(startRunner).not.toHaveBeenCalled();
  });

  it("a young pending row is never looked up (the buyer may be on the card form)", async () => {
    store.add(pending({ created_at: ago(5), updated_at: ago(5) }));
    await sweepPaidGuestOrders(deps());
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("the webhook flipping the row first wins the lease — no second runner", async () => {
    store.add(pending());
    retrieve.mockImplementation(async () => {
      Object.assign(store.get("p-1"), { status: "paid", updated_at: ago(0) });
      return { id: "cs_live_abc", status: "complete", payment_status: "paid", amount_total: 999, payment_intent: "pi_1" };
    });
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries).toEqual([{ id: "p-1", action: "lease_lost" }]);
    expect(startRunner).not.toHaveBeenCalled();
  });

  it("a Stripe lookup failure is recorded and throttled, never thrown", async () => {
    store.add(pending());
    retrieve.mockRejectedValue(new Error("stripe down"));
    const r = await sweepPaidGuestOrders(deps());
    expect(r.entries[0]).toMatchObject({ action: "lookup_failed", detail: "stripe down" });
  });
});

describe("LINKED orders whose settlement never landed (G42)", () => {
  const linked = (job: LinkedJob | Error | null) => {
    store.add(stuck({ id: "l-1", report_data: { fullReport: { analysisId: "a-9" } } }));
    if (job) store.jobs.set("a-9", job);
  };

  it("the report is done → delivered", async () => {
    linked({ status: "done", attempts: 1, startedAt: ago(20) });
    const r = await sweepPaidGuestOrders(deps());
    expect(settle).toHaveBeenCalledWith("a-9", { status: "done" });
    expect(r.entries).toEqual([{ id: "l-1", action: "settled", detail: "delivered" }]);
    expect(startRunner).not.toHaveBeenCalled();
  });

  it.each<[string, LinkedJob | null]>([
    ["failed with every attempt spent", { status: "failed", attempts: 3, startedAt: ago(20) }],
    ["died running its last attempt", { status: "running", attempts: 3, startedAt: ago(45) }],
    ["the analysis row is gone", null],
  ])("%s → settled as failed (the auto-refund path)", async (_name, job) => {
    linked(job);
    await sweepPaidGuestOrders(deps());
    expect(settle).toHaveBeenCalledWith("a-9", expect.objectContaining({ status: "failed" }));
  });

  it.each<[string, LinkedJob | Error]>([
    ["failed with attempts left", { status: "failed", attempts: 2, startedAt: ago(60) }],
    ["queued", { status: "queued", attempts: 0, startedAt: null }],
    ["last attempt still inside its window", { status: "running", attempts: 3, startedAt: ago(20) }],
    ["the job row cannot be read", new Error("timeout")],
  ])("%s → never settled or refunded", async (_name, job) => {
    linked(job);
    await sweepPaidGuestOrders(deps());
    expect(settle).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
  });
});

describe("a missed webhook's sale is booked (G42)", () => {
  it("records it once, with the Stripe session, for the winner of the lease only", async () => {
    store.add({ id: "p-1", status: "pending", created_at: ago(30), updated_at: ago(30), stripe_session_id: "cs_live_abc" });
    const session = { id: "cs_live_abc", status: "complete", payment_status: "paid", amount_total: 999, payment_intent: "pi_1" };
    retrieve.mockResolvedValue(session);
    await sweepPaidGuestOrders(deps());
    expect(recordSale).toHaveBeenCalledTimes(1);
    expect(recordSale).toHaveBeenCalledWith("p-1", session);
  });
});

describe("paidPatchFromSession", () => {
  it("records Stripe's amount + intent; no amount → paid_amount null (never a guess)", () => {
    expect(paidPatchFromSession({ status: "complete", payment_status: "paid", amount_total: 999, payment_intent: "pi_9" } as never, "t")).toMatchObject({
      status: "paid",
      paid_amount_aud_cents: 999,
      amount_paid_aud_cents: 999,
      stripe_payment_intent: "pi_9",
    });
    const noAmount = paidPatchFromSession({ status: "complete", payment_status: "paid", amount_total: null, payment_intent: null } as never, "t");
    expect(noAmount.paid_amount_aud_cents).toBeNull();
    expect("amount_paid_aud_cents" in noAmount).toBe(false);
  });
});

describe("never throws", () => {
  it("a store that throws → skipped: error", async () => {
    const bad = { listStuck: async () => { throw new Error("db down"); } } as unknown as GuestSweepStore;
    expect(await sweepPaidGuestOrders(deps({ store: bad }))).toMatchObject({ skipped: "error" });
  });
  it("no database → skipped", async () => {
    expect(await sweepPaidGuestOrders(deps({ store: null }))).toMatchObject({ skipped: "no_database" });
  });
});
