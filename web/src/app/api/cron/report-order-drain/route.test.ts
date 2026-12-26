/**
 * /api/cron/report-order-drain — O08 lease reclaim wiring.
 *
 * Runs the REAL worker (claim / heartbeat / reclaim) against the in-memory
 * FakeQueueDb; only auth, the heavy report generator and the refund module
 * are mocked. Proves the cron reclaims dead leases before draining, routes
 * the attempt cap through the existing refund hook, rejects a stale
 * worker, and keeps today's behaviour while 0472 is not applied.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeQueueDb,
  orderRow,
  queueRow,
  type FakeRow,
} from "@/lib/paywall/report-queue.fixture";

const h = vi.hoisted(() => ({
  db: null as unknown as { client(): unknown } | null,
  authorised: true,
  generate: vi.fn(),
  refund: vi.fn(),
}));

vi.mock("@/lib/security/cron-auth", () => ({ isCronAuthorised: () => h.authorised }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => (h.db ? h.db.client() : null) }));
vi.mock("@/lib/paywall/report-generator", () => ({
  generateTrustReportForOrder: (...args: unknown[]) => h.generate(...args),
}));
vi.mock("@/lib/paywall/report-refund", () => ({
  refundFailedOrder: (...args: unknown[]) => h.refund(...args),
}));
const sweeps = vi.hoisted(() => ({
  reconcile: vi.fn(),
  unrefunded: vi.fn(),
  retry: vi.fn(),
  opsAlert: vi.fn(),
}));
vi.mock("@/lib/paywall/report-refund-reconcile", () => ({
  reconcileStaleRefundClaims: (...args: unknown[]) => sweeps.reconcile(...args),
  alertUnrefundedFailedOrders: (...args: unknown[]) => sweeps.unrefunded(...args),
  retryReleasedCreditRefunds: (...args: unknown[]) => sweeps.retry(...args),
}));
vi.mock("@/lib/ops-alert", () => ({
  sendOpsAlert: (...args: unknown[]) => sweeps.opsAlert(...args),
  mdEscape: (s: string) => s,
}));
vi.mock("@/lib/ops/origin-activity", () => ({
  trackOriginWork: (_k: string, fn: () => unknown) => fn(),
}));
// G37 F1-1: the guest paid-order sweep (its own suite covers the logic).
const guestSweep = vi.hoisted(() => vi.fn());
const paidRecovery = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe/paid-session-recovery", () => ({ recoverPaidSessions: (...a: unknown[]) => paidRecovery(...a) }));
vi.mock("@/lib/guest-analysis/paid-sweep", () => ({ sweepPaidGuestOrders: (...a: unknown[]) => guestSweep(...a) }));
const balance = vi.hoisted(() => ({ deepinfraCritical: false }));
vi.mock("@/lib/ai/balance-flags", () => ({
  readBalanceFlags: () => ({ updated_at: new Date().toISOString(), deepinfra_critical: balance.deepinfraCritical, openrouter_paid_disabled: false }),
}));

import { GET, POST } from "./route";
import { __resetLeaseModeForTests, MAX_RETRIES } from "@/lib/paywall/report-order-worker";

const minutes = (n: number) => n * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function expiredRunning(overrides: FakeRow = {}): FakeRow {
  return queueRow({
    status: "running",
    started_at: ago(minutes(25)),
    heartbeat_at: ago(minutes(20)),
    claim_token: "tok-DEAD",
    attempts: 1,
    retry_count: 0,
    ...overrides,
  });
}

function useDb(queue: FakeRow[], orders: FakeRow[] = [orderRow()]): FakeQueueDb {
  const db = new FakeQueueDb({ report_generation_queue: queue, report_orders: orders });
  h.db = db;
  return db;
}

async function call(method: "GET" | "POST" = "GET") {
  const req = new Request("https://blockid.au/api/cron/report-order-drain", { method });
  const res = await (method === "GET" ? GET(req) : POST(req));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  __resetLeaseModeForTests();
  h.authorised = true;
  h.generate.mockReset().mockResolvedValue({ ok: true, reportId: "rpt-new" });
  h.refund.mockReset().mockResolvedValue({ ok: true, path: "stripe", refundId: "re_1" });
  sweeps.reconcile.mockReset().mockResolvedValue({ checked: 0, completed: [], kept: [], released: [], operator: [], alerted: false });
  sweeps.unrefunded.mockReset().mockResolvedValue({ found: [], alerted: false });
  sweeps.retry.mockReset().mockResolvedValue({ retried: [], refunded: [], failed: [] });
  sweeps.opsAlert.mockReset().mockResolvedValue(true);
  guestSweep.mockReset().mockResolvedValue({ checked: 0, entries: [] });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  h.db = null;
});

describe("cron/report-order-drain", () => {
  it("401 without cron auth", async () => {
    h.authorised = false;
    useDb([]);
    const { status } = await call();
    expect(status).toBe(401);
  });

  it("G35 A3: DeepInfra balance critical → the queued order is NOT claimed (stays queued, no retry burnt, no refund)", async () => {
    balance.deepinfraCritical = true;
    try {
      const db = useDb([queueRow({ status: "queued" })]);
      const { body } = await call();
      expect(body).toMatchObject({ ok: true, processed: 0, paused: "deepinfra_balance_critical" });
      expect(h.generate).not.toHaveBeenCalled();
      expect(h.refund).not.toHaveBeenCalled();
      expect(db.row("report_generation_queue", "queue-1")).toMatchObject({ status: "queued" });
    } finally {
      balance.deepinfraCritical = false;
    }
  });

  it("empty queue is a noop", async () => {
    useDb([]);
    const { status, body } = await call("POST");
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, processed: 0, remaining: 0, reclaimed: [], noop: true });
    // G36: the refund safety net runs every tick, alerting through sendOpsAlert.
    expect(sweeps.reconcile).toHaveBeenCalledTimes(1);
    expect(sweeps.unrefunded).toHaveBeenCalledTimes(1);
    const { alert } = sweeps.reconcile.mock.calls[0]![0] as { alert: (t: string) => Promise<boolean> };
    await alert("[P1] report refund needs an operator: 1 order(s)");
    expect(sweeps.opsAlert).toHaveBeenCalledWith("[P1] report refund needs an operator: 1 order(s)");
  });

  it("G36: reports refund-reconcile and unrefunded-order work (not a noop); a throwing sweep never fails the tick", async () => {
    useDb([]);
    sweeps.reconcile.mockResolvedValue({ checked: 1, completed: ["o-1"], kept: [], released: [], operator: [], alerted: false });
    sweeps.unrefunded.mockRejectedValue(new Error("db down"));
    const first = await call();
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ refundReconcile: { completed: ["o-1"] } });
    expect(first.body.noop).toBeUndefined();

    sweeps.reconcile.mockRejectedValue(new Error("boom"));
    sweeps.unrefunded.mockResolvedValue({ found: ["o-2"], alerted: true });
    const second = await call();
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ unrefundedFailed: { count: 1, alerted: true } });
  });

  it("G36 round 3: retries released credit refunds through refundFailedOrder each tick (not a noop when it did work)", async () => {
    useDb([]);
    sweeps.retry.mockResolvedValue({ retried: ["o-3"], refunded: ["o-3"], failed: [] });
    const { body } = await call();
    expect(sweeps.retry).toHaveBeenCalledTimes(1);
    const { refund } = sweeps.retry.mock.calls[0]![0] as { refund: (i: { orderId: string; reason: string }) => Promise<unknown> };
    await refund({ orderId: "o-3", reason: "boom" });
    expect(h.refund).toHaveBeenCalledWith({ orderId: "o-3", reason: "boom" });
    expect(body).toMatchObject({ refundRetry: { retried: ["o-3"], refunded: ["o-3"] } });
    expect(body.noop).toBeUndefined();

    sweeps.retry.mockRejectedValue(new Error("db down"));
    expect((await call()).status).toBe(200);
  });

  it("reclaims a dead worker's lease and re-drains the order in the same tick", async () => {
    const db = useDb([expiredRunning()]);

    const { body } = await call();

    expect(body.reclaimed).toEqual([{ orderId: "order-1", action: "requeued", attempts: 1 }]);
    expect(body.processed).toBe(1);
    expect(body.results).toEqual([{ orderId: "order-1", status: "done" }]);
    expect(body.noop).toBeUndefined();
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(db.row("report_generation_queue", "queue-1")).toMatchObject({ status: "done", attempts: 2, retry_count: 1 });
    expect(db.row("report_orders", "order-1")).toMatchObject({ status: "READY", report_id: "rpt-new" });
    expect(h.refund).not.toHaveBeenCalled();
  });

  it("attempt cap: the last attempt's lease expiring fails the order through refundFailedOrder", async () => {
    const db = useDb([expiredRunning({ retry_count: MAX_RETRIES - 1, attempts: MAX_RETRIES })]);

    const { body } = await call();

    expect(body.reclaimed).toEqual([
      { orderId: "order-1", action: "failed", attempts: MAX_RETRIES, refunded: true },
    ]);
    expect(h.refund).toHaveBeenCalledTimes(1);
    expect(h.refund).toHaveBeenCalledWith({ orderId: "order-1", reason: expect.stringMatching(/^worker_lost/) });
    expect(h.generate).not.toHaveBeenCalled();
    expect(db.row("report_generation_queue", "queue-1")?.status).toBe("failed");
    expect(db.updatesFor("report_orders")[0]?.patch).toMatchObject({ status: "FAILED" });
  });

  it("does not touch a running order whose worker still heartbeats", async () => {
    const db = useDb([expiredRunning({ heartbeat_at: ago(minutes(1)) })]);

    const { body } = await call();

    expect(body.reclaimed).toEqual([]);
    expect(body.processed).toBe(0);
    expect(h.generate).not.toHaveBeenCalled();
    expect(db.row("report_generation_queue", "queue-1")).toMatchObject({ status: "running", claim_token: "tok-DEAD" });
  });

  it("a stale worker cannot deliver after its lease was reclaimed", async () => {
    const db = useDb([queueRow()]);
    // This tick's worker "freezes": while it runs, a later sweep reclaims
    // the row and another worker delivers.
    h.generate.mockImplementationOnce(async () => {
      Object.assign(db.row("report_generation_queue", "queue-1")!, {
        claim_token: "tok-OTHER",
        attempts: 2,
      });
      db.row("report_orders", "order-1")!.status = "READY";
      db.row("report_orders", "order-1")!.report_id = "rpt-other";
      return { ok: true, reportId: "rpt-late" };
    });

    const { body } = await call();

    expect(body.results).toEqual([{ orderId: "order-1", status: "stale", reason: "lease_lost" }]);
    expect(db.updates.report_orders).toBeUndefined();
    expect(db.row("report_orders", "order-1")?.report_id).toBe("rpt-other");
  });

  it("drains even if the reclaim sweep throws", async () => {
    const db = useDb([queueRow()]);
    const realClient = db.client.bind(db);
    // getSupabaseAdmin() call order: route probe client, reclaim sweep,
    // worker. Only the sweep's client blows up.
    let calls = 0;
    db.client = () => {
      calls += 1;
      if (calls !== 2) return realClient();
      return { from: () => { throw new Error("pool exhausted"); } } as unknown as ReturnType<FakeQueueDb["client"]>;
    };

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.processed).toBe(1);
    expect(body.reclaimed).toEqual([]);
  });

  it("before 0472 is applied: today's behaviour, reclaim skipped, stuck row untouched", async () => {
    const db = useDb([
      {
        id: "q-stuck",
        order_id: "order-1",
        business_id: "biz-1",
        status: "running",
        retry_count: 0,
        enqueued_at: ago(minutes(90)),
        started_at: ago(minutes(80)),
        finished_at: null,
        error_reason: null,
      },
    ]);
    db.missingLease = true;

    const { body } = await call();

    expect(body).toMatchObject({ ok: true, processed: 0, reclaimed: [], reclaimSkipped: "lease_columns_missing", noop: true });
    expect(db.row("report_generation_queue", "q-stuck")?.status).toBe("running");
  });
});

describe("cron/report-order-drain — G37 F1-1 guest paid-order sweep", () => {
  it("runs every tick; work it did is reported and the tick is not a noop", async () => {
    useDb([]);
    guestSweep.mockResolvedValueOnce({ checked: 1, entries: [{ id: "g-1", action: "rerun", attempts: 1 }] });
    const { body } = await call();
    expect(guestSweep).toHaveBeenCalledTimes(1);
    expect(body.guestSweep).toEqual([{ id: "g-1", action: "rerun", attempts: 1 }]);
    expect(body.noop).toBeUndefined();
  });

  it("runs even while the DeepInfra balance pause holds the drain", async () => {
    balance.deepinfraCritical = true;
    try {
      useDb([]);
      await call();
      expect(guestSweep).toHaveBeenCalledTimes(1);
    } finally {
      balance.deepinfraCritical = false;
    }
  });

  it("a throwing sweep never fails the tick", async () => {
    useDb([]);
    guestSweep.mockRejectedValueOnce(new Error("boom"));
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, noop: true });
  });
});
