// G42 — a missed webhook on a signed-in report order / Money Finder report.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PaygFakeDb } from "@/lib/pricing/payg-fake-db.fixture";
import { recoverPaidSessions, type PaidRecoveryDeps } from "./paid-session-recovery";

const NOW = new Date("2026-12-26T00:00:00.000Z");
const minutesAgo = (m: number) => Math.floor(NOW.getTime() / 1000) - m * 60;
const iso = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

const session = (over: Record<string, unknown> = {}) => ({
  id: "cs_1",
  status: "complete",
  payment_status: "paid",
  created: minutesAgo(30),
  amount_total: 4900,
  metadata: { bid_scope: "report_order", bid_sku: "report_full", bid_business_id: "biz", bid_user_id: "user", order_id: "o-1" },
  ...over,
});
const order = (over: Record<string, unknown> = {}) => ({ id: "o-1", status: "CHECKOUT_INITIATED", business_id: "biz", product_sku: "report_full", stripe_session_id: "cs_1", paid_at: null, ...over });

let list: ReturnType<typeof vi.fn>;
let fulfilReport: ReturnType<typeof vi.fn>;
let fulfilFunding: ReturnType<typeof vi.fn>;
let enqueue: ReturnType<typeof vi.fn>;
let alert: ReturnType<typeof vi.fn>;

function run(db: PaygFakeDb, sessions: unknown[], over: Partial<PaidRecoveryDeps> = {}) {
  list = vi.fn(async () => ({ data: sessions, has_more: false }));
  return recoverPaidSessions({
    db: db as never,
    stripe: { checkout: { sessions: { list: list as never } } },
    fulfilReport: fulfilReport as never,
    fulfilFunding: fulfilFunding as never,
    enqueue: enqueue as never,
    alert: alert as never,
    now: () => NOW,
    force: true,
    ...over,
  });
}

beforeEach(() => {
  fulfilReport = vi.fn(async () => ({ ok: true }));
  fulfilFunding = vi.fn(async () => ({ ok: true }));
  enqueue = vi.fn(async () => ({ ok: true }));
  alert = vi.fn(async () => true);
});

describe("recoverPaidSessions — sessions", () => {
  it("paid in Stripe, still CHECKOUT_INITIATED here → fulfilled once, ops told", async () => {
    const db = new PaygFakeDb({ report_orders: [order()] });
    const r = await run(db, [session()]);
    expect(fulfilReport).toHaveBeenCalledWith(db, expect.objectContaining({ id: "cs_1" }), "session_recovery_cs_1", "report_full");
    expect(r.entries).toEqual([{ ref: "cs_1", rail: "report_order", action: "recovered" }]);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it("no order row at all → fulfilled (the fulfilment inserts it)", async () => {
    await run(new PaygFakeDb({ report_orders: [] }), [session()]);
    expect(fulfilReport).toHaveBeenCalledTimes(1);
  });

  it.each(["PAID", "GENERATING", "READY", "IN_REVIEW", "SHARED", "FAILED", "REFUNDED"])("an order already %s is never touched", async (status) => {
    const r = await run(new PaygFakeDb({ report_orders: [order({ status, paid_at: iso(1) })] }), [session()]);
    expect(fulfilReport).not.toHaveBeenCalled();
    expect(r.entries).toEqual([]);
    expect(alert).not.toHaveBeenCalled();
  });

  it("leaves alone: unpaid, open, too fresh (the webhook goes first), other products", async () => {
    await run(new PaygFakeDb({ report_orders: [order()] }), [
      session({ payment_status: "unpaid" }),
      session({ status: "expired" }),
      session({ created: minutesAgo(3) }),
      session({ metadata: { scope: "guest_analysis", guest_analysis_id: "g" } }),
      session({ metadata: {} }),
    ]);
    expect(fulfilReport).not.toHaveBeenCalled();
    expect(fulfilFunding).not.toHaveBeenCalled();
  });

  it("Money Finder: pending_payment → fulfilled; ready → left alone", async () => {
    const s = session({ id: "cs_f", metadata: { scope: "funding_report", funding_report_id: "fr-1" } });
    await run(new PaygFakeDb({ funding_reports: [{ id: "fr-1", status: "ready" }] }), [s]);
    expect(fulfilFunding).not.toHaveBeenCalled();
    await run(new PaygFakeDb({ funding_reports: [{ id: "fr-1", status: "pending_payment" }] }), [s]);
    expect(fulfilFunding).toHaveBeenCalledTimes(1);
  });

  it("a failing order alerts P1 once, not on every tick; an unreadable row is not fulfilled blind", async () => {
    fulfilReport.mockResolvedValue({ ok: false, reason: "reconcile_insert_failed" });
    const s = session({ id: "cs_bad" });
    await run(new PaygFakeDb({ report_orders: [] }), [s]);
    await run(new PaygFakeDb({ report_orders: [] }), [s]);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toContain("[P1]");

    fulfilReport.mockClear();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await run(new PaygFakeDb({}, { failing: ["report_orders"] }), [session({ id: "cs_down" })]);
    expect(fulfilReport).not.toHaveBeenCalled();
    expect(r.entries[0]).toMatchObject({ ref: "cs_down", action: "failed" });
    spy.mockRestore();
  });

  it("asks Stripe at most every 10 minutes", async () => {
    const db = new PaygFakeDb({ report_orders: [] });
    await run(db, []);
    await run(db, [], { force: false, now: () => new Date(NOW.getTime() + 2 * 60_000) });
    expect(list).not.toHaveBeenCalled();
    await run(db, [], { force: false, now: () => new Date(NOW.getTime() + 11 * 60_000) });
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("recoverPaidSessions — PAID orders with no queue row", () => {
  it("enqueues only the orphan: not queued ones, upgrades or just-paid orders", async () => {
    const db = new PaygFakeDb({
      report_orders: [
        order({ id: "orphan", status: "PAID", paid_at: iso(20) }),
        order({ id: "queued", status: "PAID", paid_at: iso(20) }),
        order({ id: "upgrade", status: "PAID", paid_at: iso(20), product_sku: "upgrade_full_verified" }),
        order({ id: "fresh", status: "PAID", paid_at: iso(1) }),
      ],
      report_generation_queue: [{ id: "q", order_id: "queued" }],
    });
    const r = await run(db, []);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(db, { orderId: "orphan", businessId: "biz" });
    expect(r.entries).toEqual([{ ref: "orphan", rail: "queue", action: "enqueued", detail: undefined }]);
  });
});
