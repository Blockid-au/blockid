// G42-B — which rows are REAL money, and who is a real customer.
//
// Ledger: revenue_events (one row per Stripe event that moved money). Two
// one-off sales tables back it up, because the ledger lost rows before
// 2026-09-20 (migration 0420): a guest_analyses / report_orders row counts when
// it carries a live session, a Stripe payment intent and an amount.
//
// Not money:
//   simulated  signed-webhook tests: `evt_sim_…` events, or an order marked paid
//              with no `pi_…` payment intent (Stripe always sends one)
//   test       `cs_test_…` sessions
//   internal   the buyer is a QA / team address (lib/admin/identity.ts)
//   refunded   the order is refunded, or its refund rows cover the whole sale —
//              shown on its own line. A partial refund leaves the sale paid and
//              takes only the refunded part out of the revenue.
// Credit grants (credit_transactions) are never payments.

import type { IdentityFlag } from "@/lib/admin/identity";

export interface RevenueRow {
  id: number | string;
  ts: string;
  user_id: string | null;
  stripe_event_id: string | null;
  gross_aud_cents: number | null;
  kind: string | null;
  session_id: string | null;
  email: string | null;
  original_created: string | null;
  /** On refund / chargeback rows: the session of the sale (lib/stripe/refund-revenue.ts). */
  sale_session_id?: string | null;
  /** …and the Stripe event id of its ledger row (renewals have no session). */
  sale_event_id?: string | null;
}
export interface GuestSaleRow {
  id: string;
  created_at: string;
  email: string | null;
  status: string | null;
  paid_amount_aud_cents: number | null;
  stripe_session_id: string | null;
  stripe_payment_intent: string | null;
}
export interface OrderSaleRow {
  id: string;
  created_at: string;
  paid_at: string | null;
  user_id: string | null;
  product_sku: string | null;
  amount_aud: number | null;
  status: string | null;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
}

export type PaymentState = "paid" | "refunded" | "internal" | "simulated";
export interface Payment {
  key: string;
  at: string;
  product: string;
  amountCents: number;
  /** The part of amountCents that went back to the buyer. */
  refundedCents: number;
  customer: string | null;
  state: PaymentState;
}

const NON_SALE_KINDS = new Set(["refund", "chargeback", "trial_start", "trial_convert", "trial_end_no_payment", "downgrade"]);
const LIVE_SESSION = /^cs_live_/;
const PAYMENT_INTENT = /^pi_/;
const REAL_EVENT = /^(evt_(?!sim|mock|qa|test)|manual_reconcil)/i;

export function buildPayments(input: {
  revenue: readonly RevenueRow[];
  guests: readonly GuestSaleRow[];
  orders: readonly OrderSaleRow[];
  emailOf: (userId: string) => string | null;
  flag: (email: string | null) => IdentityFlag;
}): Payment[] {
  const out = new Map<string, Payment>();
  const bySession = new Map<string, { email: string | null; refunded: boolean; intent: string | null }>();
  for (const g of input.guests) {
    if (g.stripe_session_id) bySession.set(g.stripe_session_id, { email: g.email, refunded: g.status === "refunded", intent: g.stripe_payment_intent });
  }
  for (const o of input.orders) {
    if (o.stripe_session_id) {
      bySession.set(o.stripe_session_id, { email: o.user_id ? input.emailOf(o.user_id) : null, refunded: o.status === "REFUNDED", intent: o.stripe_payment_intent_id });
    }
  }
  const stateOf = (email: string | null, genuine: boolean, refunded: boolean): PaymentState =>
    !genuine ? "simulated" : input.flag(email) ? "internal" : refunded ? "refunded" : "paid";

  for (const r of input.revenue) {
    const cents = Number(r.gross_aud_cents ?? 0);
    if (!(cents > 0) || NON_SALE_KINDS.has(r.kind ?? "")) continue;
    const order = r.session_id ? bySession.get(r.session_id) : undefined;
    const email = order?.email ?? r.email ?? (r.user_id ? input.emailOf(r.user_id) : null);
    const genuine =
      REAL_EVENT.test(r.stripe_event_id ?? "") &&
      (!r.session_id || LIVE_SESSION.test(r.session_id)) &&
      (!order || PAYMENT_INTENT.test(order.intent ?? ""));
    const key = r.session_id ?? `revenue:${r.id}`;
    out.set(key, { key, at: r.original_created ?? r.ts, product: r.kind ?? "payment", amountCents: cents, refundedCents: 0, customer: email, state: stateOf(email, genuine, Boolean(order?.refunded)) });
  }

  for (const g of input.guests) {
    const key = g.stripe_session_id ?? `guest:${g.id}`;
    const reachedPaid = ["paid", "analyzing", "delivered", "failed", "refunded"].includes(g.status ?? "");
    if (out.has(key) || !reachedPaid) continue;
    const cents = Number(g.paid_amount_aud_cents ?? 0);
    const genuine = LIVE_SESSION.test(g.stripe_session_id ?? "") && PAYMENT_INTENT.test(g.stripe_payment_intent ?? "") && cents > 0;
    out.set(key, { key, at: g.created_at, product: "guest report", amountCents: cents, refundedCents: 0, customer: g.email, state: stateOf(g.email, genuine, g.status === "refunded") });
  }
  for (const o of input.orders) {
    const key = o.stripe_session_id ?? `order:${o.id}`;
    const cents = Number(o.amount_aud ?? 0);
    // Orders paid with credits carry no amount: not a payment.
    if (out.has(key) || !o.paid_at || !(cents > 0)) continue;
    const email = o.user_id ? input.emailOf(o.user_id) : null;
    const genuine = LIVE_SESSION.test(o.stripe_session_id ?? "") && PAYMENT_INTENT.test(o.stripe_payment_intent_id ?? "");
    out.set(key, { key, at: o.paid_at, product: o.product_sku ?? "report order", amountCents: cents, refundedCents: 0, customer: email, state: stateOf(email, genuine, o.status === "REFUNDED") });
  }
  // Ledger reversals are negative rows that name the sale's session.
  const reversed = new Map<string, number>();
  const keyByEvent = new Map(input.revenue.flatMap((r) => (r.stripe_event_id ? [[r.stripe_event_id, r.session_id ?? `revenue:${r.id}`] as const] : [])));
  for (const r of input.revenue) {
    if (r.kind !== "refund" && r.kind !== "chargeback") continue;
    const key = r.sale_session_id ?? (r.sale_event_id ? keyByEvent.get(r.sale_event_id) : undefined);
    if (key) reversed.set(key, (reversed.get(key) ?? 0) - Number(r.gross_aud_cents ?? 0));
  }
  for (const p of out.values()) {
    if (p.state === "refunded") p.refundedCents = p.amountCents;
    if (p.state !== "paid") continue;
    p.refundedCents = Math.min(Math.max(reversed.get(p.key) ?? 0, 0), p.amountCents);
    if (p.refundedCents === p.amountCents) p.state = "refunded";
  }
  return [...out.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export interface PaymentTotals {
  paid: number;
  payingCustomers: number;
  revenueCents: number;
  refunded: number;
  refundedCents: number;
  /** Internal + simulated: shown apart, never added. */
  testPayments: number;
}

export function paymentTotals(payments: readonly Payment[], window?: { from: string; until: string }): PaymentTotals {
  const from = window ? Date.parse(window.from) : -Infinity;
  const until = window ? Date.parse(window.until) : Infinity;
  const t: PaymentTotals = { paid: 0, payingCustomers: 0, revenueCents: 0, refunded: 0, refundedCents: 0, testPayments: 0 };
  const buyers = new Set<string>();
  for (const p of payments) {
    const at = Date.parse(p.at);
    if (!(at >= from && at < until)) continue;
    if (p.state === "paid") {
      t.paid += 1;
      t.revenueCents += p.amountCents - p.refundedCents;
      t.refundedCents += p.refundedCents;
      buyers.add(p.customer?.trim().toLowerCase() || p.key);
    } else if (p.state === "refunded") {
      t.refunded += 1;
      t.refundedCents += p.amountCents;
    } else t.testPayments += 1;
  }
  t.payingCustomers = buyers.size;
  return t;
}
