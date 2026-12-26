// G42 — refunds in revenue_events: booked once, for the amount that moved.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const admin = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => admin.db }));

import { PAYG_UNIQUE, PaygFakeDb } from "@/lib/pricing/payg-fake-db.fixture";
import { bookAutomaticRefund, bookChargeRefund, bookCreditNote, bookLostDispute, saleRefsFromStripe } from "./refund-revenue";
import { insertRevenueOncePerSession } from "./revenue-events";

/** The live columns of public.revenue_events (read 2026-12-26). */
const COLUMNS = new Set(["id", "created_at", "ts", "user_id", "plan_id", "stripe_event_id", "gross_aud_cents", "gst_aud_cents", "net_aud_cents", "currency", "kind", "detail", "reseller_id", "reseller_commission_aud_cents"]);

type Tables = Record<string, Array<Record<string, unknown>>>;
const db = (tables: Tables = {}, opts = {}) =>
  new PaygFakeDb({ guest_analyses: [], report_orders: [], funding_reports: [], reseller_commissions: [], revenue_events: [], ...tables }, { unique: PAYG_UNIQUE, ...opts });
const guest = { id: "g-1", user_id: null, stripe_payment_intent: "pi_1", stripe_session_id: "cs_1" };
const sale = (over = {}) => ({ id: 1, kind: "report_full", gross_aud_cents: 999, gst_aud_cents: 0, net_aud_cents: 999, stripe_event_id: "evt_sale", detail: { session_id: "cs_1" }, ...over });
const refund = (cents: number) => ({ paymentIntentId: "pi_1", chargeId: "ch_1", refundedCents: cents, currency: "aud" });
const reversals = (d: PaygFakeDb) => d.rows("revenue_events").filter((r) => r.kind === "refund" || r.kind === "chargeback");
const total = (d: PaygFakeDb, col: string) => reversals(d).reduce((n, r) => n + Number(r[col]), 0);

describe("bookChargeRefund", () => {
  it("full refund: a negative row on existing columns only, mirroring the sale's zero GST", async () => {
    const d = db({ guest_analyses: [guest], revenue_events: [sale()] });
    expect(await bookChargeRefund(d as never, refund(999))).toEqual({ booked: true, cents: 999 });
    const [row] = reversals(d);
    expect(row).toMatchObject({ kind: "refund", gross_aud_cents: -999, gst_aud_cents: 0, net_aud_cents: -999, currency: "AUD", plan_id: null });
    expect(Object.is(row!.gst_aud_cents, -0)).toBe(false);
    expect(Object.keys(row!).filter((k) => !COLUMNS.has(k))).toEqual([]);
  });

  it.each(["auto first", "webhook first"])("automatic refund + its charge.refunded webhook (%s) → one row", async (order) => {
    const d = db({ guest_analyses: [guest], revenue_events: [sale()] });
    admin.db = d;
    const steps = [() => bookAutomaticRefund({ paymentIntentId: "pi_1", amountCents: 999 }), () => bookChargeRefund(d as never, refund(999))];
    for (const step of order === "auto first" ? steps : steps.reverse()) await step();
    expect(reversals(d)).toHaveLength(1);
  });

  it("both at the same moment → the unique key keeps one row", async () => {
    const d = db({ guest_analyses: [guest], revenue_events: [sale()] });
    const r = await Promise.all([bookChargeRefund(d as never, refund(999)), bookChargeRefund(d as never, refund(999))]);
    expect(r.filter((x) => x.booked)).toHaveLength(1);
    expect(reversals(d)).toHaveLength(1);
  });

  it("partial refunds book their own part; replays and late events add nothing", async () => {
    const d = db({ guest_analyses: [guest], revenue_events: [sale()] });
    await bookChargeRefund(d as never, refund(300));
    expect(total(d, "gross_aud_cents")).toBe(-300);
    await bookChargeRefund(d as never, refund(999));
    await bookChargeRefund(d as never, refund(300));
    await bookChargeRefund(d as never, refund(999));
    expect(reversals(d).map((r) => r.gross_aud_cents)).toEqual([-300, -699]);
  });

  it("GST follows the sale row and partials add up to exactly what the sale booked", async () => {
    const d = db({ guest_analyses: [guest], revenue_events: [sale({ gst_aud_cents: 91, net_aud_cents: 908 })] });
    for (const c of [333, 666, 999]) await bookChargeRefund(d as never, refund(c));
    expect([total(d, "gross_aud_cents"), total(d, "gst_aud_cents"), total(d, "net_aud_cents")]).toEqual([-999, -91, -908]);
  });

  it.each([
    ["report_orders", { id: "o-1", user_id: "u-1", stripe_payment_intent_id: "pi_1", stripe_session_id: "cs_1" }, "report_order"],
    ["funding_reports", { id: "f-1", user_id: "u-1", meta: { stripe_payment_intent: "pi_1" }, stripe_session_id: "cs_1" }, "funding_report"],
  ])("%s", async (table, row, subject) => {
    const d = db({ [table]: [row] });
    await bookChargeRefund(d as never, refund(500));
    expect(reversals(d)[0]).toMatchObject({ user_id: "u-1", gross_aud_cents: -500, detail: { subject } });
  });

  it("reseller commission: carries the reseller, and one row even when the payment is also an order", async () => {
    const commission = { id: "c-1", reseller_id: "r-1", stripe_event_id: "evt_sale", stripe_charge_id: "ch_1" };
    const d = db({ reseller_commissions: [commission], report_orders: [{ id: "o-1", user_id: "u-1", stripe_payment_intent_id: "pi_1" }], revenue_events: [sale({ gst_aud_cents: 91, detail: {} })] });
    await bookChargeRefund(d as never, refund(999));
    expect(reversals(d)).toHaveLength(1);
    expect(reversals(d)[0]).toMatchObject({ reseller_id: "r-1", gst_aud_cents: -91 });
  });

  it("a payment that is not BlockID's is ignored; a database failure throws", async () => {
    expect(await bookChargeRefund(db() as never, refund(999))).toEqual({ booked: false, reason: "not_ours" });
    await expect(bookChargeRefund(db({}, { failing: ["guest_analyses"] }) as never, refund(999))).rejects.toThrow(/look-up failed/);
  });

  it("a refund row never makes its sale look booked", async () => {
    const d = db({ guest_analyses: [guest] });
    await bookChargeRefund(d as never, refund(999));
    expect(await insertRevenueOncePerSession(d as never, { userId: null, planId: null, stripeEventId: "evt_late", grossCents: 999, currency: "aud", kind: "report_full", detail: { session_id: "cs_1" } })).toBe(true);
  });
});

describe("other reversals", () => {
  it("a lost dispute is one chargeback row", async () => {
    const d = db({ guest_analyses: [guest], revenue_events: [sale()] });
    const args = { disputeId: "dp_1", paymentIntentId: "pi_1", chargeId: "ch_1", cents: 999 };
    expect(await bookLostDispute(d as never, args)).toEqual({ booked: true, cents: 999 });
    expect(await bookLostDispute(d as never, args)).toEqual({ booked: false, reason: "duplicate" });
    expect(reversals(d)).toHaveLength(1);
  });

  it("a credit note fully paid back by refund books nothing here", async () => {
    const d = db();
    const commission = { id: "c-1", reseller_id: "r-1", stripe_event_id: null };
    expect(await bookCreditNote(d as never, { creditNoteId: "cn_1", commission, cents: 0 })).toMatchObject({ booked: false });
    await bookCreditNote(d as never, { creditNoteId: "cn_2", commission, cents: 200 });
    expect(reversals(d)).toHaveLength(1);
    expect(reversals(d)[0]).toMatchObject({ gross_aud_cents: -200, reseller_id: "r-1" });
  });

  it("the automatic path never throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    admin.db = db({}, { failing: ["guest_analyses"] });
    await expect(bookAutomaticRefund({ paymentIntentId: "pi_1", amountCents: 999 })).resolves.toBeUndefined();
    spy.mockRestore();
  });
});

describe("credit packs and subscriptions (no payment intent in our tables)", () => {
  const stripe = (sessions: string[], invoices: string[]) => ({
    checkout: { sessions: { list: vi.fn(async () => ({ data: sessions.map((id) => ({ id })) })) } },
    invoicePayments: { list: vi.fn(async () => ({ data: invoices.map((invoice) => ({ invoice })) })) },
  });
  const lookup = (s: ReturnType<typeof stripe>) => (pi: string) => saleRefsFromStripe(s, pi);

  it("a credit pack is found by its Checkout session", async () => {
    const d = db({ revenue_events: [sale({ kind: "credit_pack", gross_aud_cents: 900, user_id: "u-1", detail: { session_id: "cs_pack" } })] });
    expect(await bookChargeRefund(d as never, refund(900), lookup(stripe(["cs_pack"], [])))).toEqual({ booked: true, cents: 900 });
    expect(reversals(d)[0]).toMatchObject({ user_id: "u-1", gross_aud_cents: -900, detail: { subject: "ledger_sale", sale_session_id: "cs_pack", sale_event_id: "evt_sale" } });
  });
  it("a renewal is found by its invoice, and a replay adds nothing", async () => {
    const d = db({ revenue_events: [sale({ kind: "renewal", user_id: "u-1", detail: { invoice_id: "in_1" } })] });
    const l = lookup(stripe([], ["in_1"]));
    await bookChargeRefund(d as never, refund(400), l);
    expect(await bookChargeRefund(d as never, refund(400), l)).toEqual({ booked: false, reason: "nothing_new" });
    expect(reversals(d)).toHaveLength(1);
    expect(reversals(d)[0]).toMatchObject({ gross_aud_cents: -400, detail: { sale_session_id: null, sale_event_id: "evt_sale" } });
  });
  it("another site's payment on the shared Stripe account is not booked", async () => {
    const d = db({ revenue_events: [sale()] });
    expect(await bookChargeRefund(d as never, refund(900), lookup(stripe(["cs_other"], ["in_other"])))).toEqual({ booked: false, reason: "not_ours" });
  });
  it("our own orders never ask Stripe; a Stripe failure throws so the webhook is retried", async () => {
    const s = stripe([], []);
    await bookChargeRefund(db({ guest_analyses: [guest], revenue_events: [sale()] }) as never, refund(999), lookup(s));
    expect(s.checkout.sessions.list).not.toHaveBeenCalled();
    await expect(bookChargeRefund(db() as never, refund(1), async () => { throw new Error("stripe down"); })).rejects.toThrow("stripe down");
  });
});
