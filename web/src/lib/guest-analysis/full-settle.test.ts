// G35 P2-3 — a guest Full order settles when its ReportV2 job ends:
// done → delivered; terminal failure → failed + ONE "refund needed" alert.
// Compare-and-set on status = 'analyzing' (never settled twice); an analysis
// no guest order points at is a no-op.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => null }));

import {
  GUEST_FULL_ANALYSIS_PATH,
  guestFullRefundAlertText,
  guestRefundIdempotencyKey,
  refundGuestFullOrder,
  settleGuestFullOrder,
  type GuestSettleDb,
} from "./full-settle";

type Row = Record<string, unknown>;
const ANALYSIS = "a1b2c3d4-0000-4000-8000-000000000001";
const GUEST = "11111111-2222-4333-8444-555555555555";

function fakeDb(rows: Row[], opts: { lookupError?: string; updateError?: string } = {}) {
  const updates: Array<{ patch: Row; filters: Array<[string, unknown]> }> = [];
  const lookups: Array<Array<[string, unknown]>> = [];
  const db: GuestSettleDb = {
    from: () => ({
      select: () => {
        const filters: Array<[string, unknown]> = [];
        lookups.push(filters);
        const chain = {
          eq: (c: string, v: unknown) => {
            filters.push([c, v]);
            return chain;
          },
          limit: async () => {
            if (opts.lookupError) return { data: null, error: { message: opts.lookupError } };
            const match = rows.filter((r) =>
              filters.every(([c, v]) => (c === GUEST_FULL_ANALYSIS_PATH ? (r.report_data as { fullReport?: { analysisId?: string } } | null)?.fullReport?.analysisId === v : r[c] === v)),
            );
            return { data: match, error: null };
          },
        };
        return chain as never;
      },
      update: (patch: Row) => {
        const entry = { patch, filters: [] as Array<[string, unknown]> };
        updates.push(entry);
        const chain = {
          eq: (c: string, v: unknown) => {
            entry.filters.push([c, v]);
            return chain;
          },
          select: async () => {
            if (opts.updateError) return { data: null, error: { message: opts.updateError } };
            const hit = rows.filter((r) => entry.filters.every(([c, v]) => r[c] === v));
            for (const r of hit) Object.assign(r, patch);
            return { data: hit.map((r) => ({ id: r.id })), error: null };
          },
        };
        return chain as never;
      },
    }),
  };
  return { db, updates, lookups };
}

function guestRow(over: Row = {}): Row {
  return {
    id: GUEST,
    status: "analyzing",
    paid_amount_aud_cents: 999,
    amount_paid_aud_cents: 999,
    stripe_session_id: "cs_test_guest",
    stripe_payment_intent: "pi_guest_1",
    email: "founder@acme.com.au",
    report_data: { payg: { tier: "full" }, fullReport: { analysisId: ANALYSIS, pipeline: "tbr-v2" } },
    ...over,
  };
}

const NOW = new Date("2026-10-20T03:00:00.000Z");
let alert: ReturnType<typeof vi.fn>;
beforeEach(() => {
  alert = vi.fn(async () => true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("settleGuestFullOrder", () => {
  it("done → delivered + delivered_at, CAS on analyzing, no alert", async () => {
    const rows = [guestRow()];
    const f = fakeDb(rows);
    expect(await settleGuestFullOrder(ANALYSIS, { status: "done" }, { db: f.db, alert, now: () => NOW })).toBe("delivered");
    expect(f.lookups[0]).toEqual([[GUEST_FULL_ANALYSIS_PATH, ANALYSIS], ["status", "analyzing"]]);
    expect(f.updates[0]).toEqual({ patch: { status: "delivered", delivered_at: NOW.toISOString() }, filters: [["id", GUEST], ["status", "analyzing"]] });
    expect(rows[0].status).toBe("delivered");
    expect(alert).not.toHaveBeenCalled();
  });

  it("terminal failure without Stripe → failed + error_message and ONE refund-needed alert (no e-mail address in it)", async () => {
    const rows = [guestRow()];
    const f = fakeDb(rows);
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "engine_overloaded" }, { db: f.db, alert, stripe: null })).toBe("failed");
    expect(rows[0]).toMatchObject({ status: "failed" });
    expect(String(rows[0].error_message)).toContain("report_job_failed: engine_overloaded");
    expect(alert).toHaveBeenCalledTimes(1);
    const text = alert.mock.calls[0][0] as string;
    expect(text).toMatch(/refund needed/i);
    expect(text).toContain(GUEST);
    expect(text).toContain(ANALYSIS);
    expect(text).toContain("A$9.99");
    expect(text).toContain("cs_test_guest");
    expect(text).not.toContain("founder@acme.com.au");

    // A second terminal call (re-run / duplicate) finds nothing at analyzing → no second alert.
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "again" }, { db: f.db, alert, stripe: null })).toBe("no_order");
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it("an analysis no guest order points at (free / signed-in run) is a no-op", async () => {
    const f = fakeDb([guestRow({ report_data: { fullReport: { analysisId: "other" } } })]);
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, { db: f.db, alert, stripe: null })).toBe("no_order");
    expect(f.updates).toHaveLength(0);
    expect(alert).not.toHaveBeenCalled();
  });

  it("an order already settled elsewhere (CAS lost) → already_settled, no alert", async () => {
    const rows = [guestRow()];
    const f = fakeDb(rows);
    // Simulate a concurrent settle between the lookup and the update.
    const orig = f.db.from("guest_analyses").update;
    f.db.from = () => ({
      select: fakeDb(rows).db.from("x").select,
      update: (patch: Row) => {
        rows[0].status = "delivered";
        return orig(patch);
      },
    });
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, { db: f.db, alert, stripe: null })).toBe("already_settled");
    expect(alert).not.toHaveBeenCalled();
  });

  it("DB errors / no database / a throwing alert never throw", async () => {
    expect(await settleGuestFullOrder(ANALYSIS, { status: "done" }, { db: fakeDb([], { lookupError: "down" }).db, alert })).toBe("error");
    expect(await settleGuestFullOrder(ANALYSIS, { status: "done" }, { db: fakeDb([guestRow()], { updateError: "down" }).db, alert })).toBe("error");
    expect(await settleGuestFullOrder(ANALYSIS, { status: "done" }, { db: null, alert })).toBe("error");
    const throwing = vi.fn(async () => {
      throw new Error("ops alert down");
    });
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, { db: fakeDb([guestRow()]).db, alert: throwing, stripe: null })).toBe("failed");
  });

  it("alert text handles a missing amount / session", () => {
    const t = guestFullRefundAlertText({ guestOrderId: GUEST, analysisId: ANALYSIS, amountCents: null, stripeSessionId: null, error: "e" });
    expect(t).toContain("amount unknown");
    expect(t).toContain("(none on the row)");
  });
});

// ─── G37: automatic refund ───────────────────────────────────────────────────

function fakeStripe(behaviour: "ok" | "reject" | "network" = "ok") {
  const calls: Array<{ params: Record<string, unknown>; opts?: { idempotencyKey?: string } }> = [];
  const stripe = {
    refunds: {
      create: vi.fn(async (params: Record<string, unknown>, opts?: { idempotencyKey?: string }) => {
        calls.push({ params, opts });
        if (behaviour === "reject") throw Object.assign(new Error("No such payment_intent"), { type: "StripeInvalidRequestError", statusCode: 400 });
        if (behaviour === "network") throw Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" });
        return { id: "re_123", status: "succeeded" };
      }),
    },
  };
  return { stripe, calls };
}

describe("G37 auto-refund of a failed guest Full order", () => {
  it("terminal failure → claim analyzing→refunded, ONE Stripe refund keyed on the order id, customer e-mailed, info alert", async () => {
    const rows = [guestRow()];
    const f = fakeDb(rows);
    const { stripe, calls } = fakeStripe("ok");
    const refundEmail = vi.fn(async () => ({ ok: true }));
    const bookRefund = vi.fn(async () => undefined);
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "engine_overloaded" }, { db: f.db, alert, stripe, refundEmail, bookRefund, now: () => NOW })).toBe("refunded");
    expect(bookRefund).toHaveBeenCalledWith({ paymentIntentId: "pi_guest_1", amountCents: 999 });
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toMatchObject({ payment_intent: "pi_guest_1", metadata: { bid_scope: "guest_full_report", bid_order_id: GUEST } });
    expect(calls[0].opts?.idempotencyKey).toBe(guestRefundIdempotencyKey(GUEST));
    expect(guestRefundIdempotencyKey(GUEST)).toBe(`guest-full-refund:${GUEST}`);
    expect(rows[0].status).toBe("refunded");
    expect((rows[0].report_data as { refund?: Record<string, unknown> }).refund).toMatchObject({ state: "done", refund_id: "re_123" });
    // The original report_data link survives.
    expect((rows[0].report_data as { fullReport?: { analysisId?: string } }).fullReport?.analysisId).toBe(ANALYSIS);
    // Claim first: the first update is the CAS on analyzing → refunded.
    expect(f.updates[0].patch.status).toBe("refunded");
    expect(f.updates[0].filters).toEqual([["id", GUEST], ["status", "analyzing"]]);
    expect(refundEmail).toHaveBeenCalledWith({ to: "founder@acme.com.au", guestOrderId: GUEST, amountCents: 999 });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(String(alert.mock.calls[0][0])).toMatch(/refunded automatically/);
    expect(String(alert.mock.calls[0][0])).not.toContain("founder@acme.com.au");
  });

  it("idempotent: a second terminal call / a duplicate refund call never refunds twice", async () => {
    const rows = [guestRow()];
    const f = fakeDb(rows);
    const { stripe, calls } = fakeStripe("ok");
    const deps = { db: f.db, alert, stripe, refundEmail: vi.fn(async () => true) };
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, deps)).toBe("refunded");
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, deps)).toBe("no_order");
    expect(await refundGuestFullOrder(GUEST, { analysisId: ANALYSIS, error: "x" }, deps)).toBe("already_settled");
    expect(calls).toHaveLength(1);
    expect(deps.refundEmail).toHaveBeenCalledTimes(1);
  });

  it("a definite Stripe rejection releases the claim to failed + the manual refund-needed alert, no customer e-mail", async () => {
    const rows = [guestRow()];
    const f = fakeDb(rows);
    const { stripe } = fakeStripe("reject");
    const refundEmail = vi.fn(async () => true);
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, { db: f.db, alert, stripe, refundEmail })).toBe("failed");
    expect(rows[0].status).toBe("failed");
    expect((rows[0].report_data as { refund?: Record<string, unknown> }).refund).toMatchObject({ state: "rejected" });
    expect(refundEmail).not.toHaveBeenCalled();
    expect(String(alert.mock.calls[0][0])).toMatch(/refund needed/i);
  });

  it("an ambiguous Stripe error keeps the claim (refunded, state claimed) and raises an operator alert", async () => {
    const rows = [guestRow()];
    const f = fakeDb(rows);
    const { stripe } = fakeStripe("network");
    const refundEmail = vi.fn(async () => true);
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, { db: f.db, alert, stripe, refundEmail })).toBe("error");
    expect(rows[0].status).toBe("refunded");
    expect((rows[0].report_data as { refund?: Record<string, unknown> }).refund).toMatchObject({ state: "claimed" });
    expect(refundEmail).not.toHaveBeenCalled();
    expect(String(alert.mock.calls[0][0])).toContain(guestRefundIdempotencyKey(GUEST));
  });

  it("no payment intent on the row → failed + manual alert, Stripe never called", async () => {
    const rows = [guestRow({ stripe_payment_intent: null })];
    const f = fakeDb(rows);
    const { stripe, calls } = fakeStripe("ok");
    expect(await settleGuestFullOrder(ANALYSIS, { status: "failed", error: "x" }, { db: f.db, alert, stripe })).toBe("failed");
    expect(calls).toHaveLength(0);
    expect(String(rows[0].error_message)).toContain("no_payment_intent");
  });

  it("refundGuestFullOrder (runner hand-off failure) refunds a still-analyzing order by id", async () => {
    const rows = [guestRow({ report_data: { payg: { tier: "full" } } })];
    const f = fakeDb(rows);
    const { stripe, calls } = fakeStripe("ok");
    expect(await refundGuestFullOrder(GUEST, { analysisId: null, error: "empty_input_after_extraction" }, { db: f.db, alert, stripe, refundEmail: vi.fn(async () => true) })).toBe("refunded");
    expect(calls).toHaveLength(1);
    expect(rows[0].status).toBe("refunded");
  });
});
