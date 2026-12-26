// Negative revenue_events rows for money that went back to a buyer (G42).
//
// One writer for every path. The automatic refund (guest Full, report order)
// and the `charge.refunded` webhook that follows it both call
// bookChargeRefund with the same payment and the same cumulative amount, so
// they build the same `stripe_event_id` and the UNIQUE index keeps one row.
//
//   amount  Stripe's `amount_refunded` is cumulative. Each row books the part
//           not booked yet, so partial refunds add up to it, in any order.
//   GST     mirrors the sale: the share of GST the sale row recorded, or the
//           split a sale would get today when the sale was never booked.
//   ours    the Stripe account also serves other sites, so only a payment we
//           can tie to a BlockID order, a reseller commission or a sale
//           already in the ledger (credit packs, subscriptions) is booked.
//
// `detail` deliberately has no `session_id` key: stripe-reconcile and
// insertRevenueOncePerSession read that key as "this SALE is booked". The
// session is kept as `sale_session_id`.

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { splitGross } from "./revenue-events";

type Db = Pick<SupabaseClient, "from">;
type Row = Record<string, unknown>;

interface Sale {
  subject: "guest_analysis" | "report_order" | "funding_report" | "reseller_commission" | "ledger_sale";
  subjectId: string;
  userId: string | null;
  sessionId: string | null;
  /** reseller_commissions.stripe_event_id = the sale row's event id. */
  saleEventId: string | null;
  resellerId: string | null;
}

/** What Stripe says a payment paid for. */
export interface StripeSaleRefs {
  sessionIds: string[];
  invoiceIds: string[];
}

interface SaleRefStripe {
  checkout: { sessions: { list(args: { payment_intent: string; limit: number }): Promise<{ data: Array<{ id: string }> }> } };
  invoicePayments: {
    list(args: { payment: { type: "payment_intent"; payment_intent: string }; limit: number }): Promise<{ data: Array<{ invoice: string | { id: string } }> }>;
  };
}

/** Credit packs and subscriptions keep no payment intent in our tables: ask Stripe. Throws on a Stripe failure. */
export async function saleRefsFromStripe(stripe: SaleRefStripe, paymentIntentId: string): Promise<StripeSaleRefs> {
  const [sessions, invoices] = await Promise.all([
    stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 5 }),
    stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: paymentIntentId }, limit: 5 }),
  ]);
  return {
    sessionIds: sessions.data.map((s) => s.id),
    invoiceIds: invoices.data.map((p) => (typeof p.invoice === "string" ? p.invoice : p.invoice.id)),
  };
}

type RefLookup = (paymentIntentId: string) => Promise<StripeSaleRefs>;

/** The sale row that Stripe's session or invoice booked. No row = not ours. */
async function ledgerSale(db: Db, refs: StripeSaleRefs): Promise<Sale | null> {
  const keys = [...refs.invoiceIds.map((id) => ["detail->>invoice_id", id] as const), ...refs.sessionIds.map((id) => ["detail->>session_id", id] as const)];
  for (const [col, id] of keys) {
    const row = await one(db, "revenue_events", "id, user_id, stripe_event_id, reseller_id, detail", col, id);
    if (!row) continue;
    const session = str((row.detail as Row | null)?.session_id);
    return { subject: "ledger_sale", subjectId: String(row.id), userId: str(row.user_id), sessionId: session, saleEventId: str(row.stripe_event_id), resellerId: str(row.reseller_id) };
  }
  return null;
}

export type BookOutcome = { booked: true; cents: number } | { booked: false; reason: "not_ours" | "nothing_new" | "duplicate" };

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

async function one(db: Db, table: string, cols: string, col: string, value: string): Promise<Row | null> {
  const { data, error } = await db.from(table).select(cols).eq(col, value).limit(1);
  if (error) throw new Error(`${table} look-up failed: ${error.message}`);
  return Array.isArray(data) && data.length > 0 ? (data[0] as unknown as Row) : null;
}

async function resolveSale(db: Db, ref: { paymentIntentId: string | null; chargeId: string | null }, lookup?: RefLookup): Promise<Sale | null> {
  const commission = ref.chargeId ? await one(db, "reseller_commissions", "id, reseller_id, stripe_event_id", "stripe_charge_id", ref.chargeId) : null;
  const resellerId = str(commission?.reseller_id);
  const saleEventId = str(commission?.stripe_event_id);
  if (ref.paymentIntentId) {
    const sources = [
      ["guest_analysis", "guest_analyses", "stripe_payment_intent"],
      ["report_order", "report_orders", "stripe_payment_intent_id"],
      ["funding_report", "funding_reports", "meta->>stripe_payment_intent"],
    ] as const;
    for (const [subject, table, col] of sources) {
      const row = await one(db, table, "id, user_id, stripe_session_id", col, ref.paymentIntentId);
      if (row) return { subject, subjectId: String(row.id), userId: str(row.user_id), sessionId: str(row.stripe_session_id), saleEventId, resellerId };
    }
  }
  if (commission) return { subject: "reseller_commission", subjectId: String(commission.id), userId: null, sessionId: null, saleEventId, resellerId };
  return ref.paymentIntentId && lookup ? ledgerSale(db, await lookup(ref.paymentIntentId)) : null;
}

/** GST inside `cents` of this sale (both positive). */
async function gstShare(db: Db, sale: Pick<Sale, "sessionId" | "saleEventId">, cents: number, currency: string): Promise<number> {
  const cols = "gross_aud_cents, gst_aud_cents";
  const booked =
    (sale.sessionId ? await one(db, "revenue_events", cols, "detail->>session_id", sale.sessionId) : null) ??
    (sale.saleEventId ? await one(db, "revenue_events", cols, "stripe_event_id", sale.saleEventId) : null);
  const gross = Number(booked?.gross_aud_cents ?? 0);
  if (booked && gross > 0) return Math.round((Number(booked.gst_aud_cents ?? 0) * cents) / gross);
  return (await splitGross(cents, currency)).gst;
}

async function insertReversal(
  db: Db,
  sale: Sale,
  row: { kind: "refund" | "chargeback"; key: string; cents: number; gst: number; currency: string; detail: Row },
): Promise<BookOutcome> {
  const { error } = await db.from("revenue_events").insert({
    user_id: sale.userId,
    plan_id: null, // a plan id here would read as the customer's latest plan
    reseller_id: sale.resellerId,
    stripe_event_id: row.key,
    // `|| 0`: never write -0.
    gross_aud_cents: -row.cents,
    gst_aud_cents: -row.gst || 0,
    net_aud_cents: -(row.cents - row.gst) || 0,
    currency: row.currency.toUpperCase(),
    kind: row.kind,
    detail: { ...row.detail, subject: sale.subject, subject_id: sale.subjectId, sale_session_id: sale.sessionId, sale_event_id: sale.saleEventId },
  });
  if (!error) return { booked: true, cents: row.cents };
  if (error.code === "23505") return { booked: false, reason: "duplicate" };
  throw new Error(`refund revenue row failed: ${error.message}`);
}

/**
 * Book what has been refunded on a payment and is not booked yet.
 * `refundedCents` is the cumulative total on the charge. Throws when the
 * database fails, so the webhook can ask Stripe to deliver again.
 */
export async function bookChargeRefund(
  db: Db,
  args: { paymentIntentId: string | null; chargeId: string | null; refundedCents: number; currency?: string | null },
  lookup?: RefLookup,
): Promise<BookOutcome> {
  const ref = args.paymentIntentId ?? args.chargeId;
  if (!ref || !(args.refundedCents > 0)) return { booked: false, reason: "nothing_new" };
  const sale = await resolveSale(db, args, lookup);
  if (!sale) return { booked: false, reason: "not_ours" };

  const { data, error } = await db.from("revenue_events").select("gross_aud_cents, gst_aud_cents").eq("kind", "refund").eq("detail->>refund_ref", ref);
  if (error) throw new Error(`refund ledger look-up failed: ${error.message}`);
  const prior = (data ?? []) as Row[];
  const bookedCents = prior.reduce((n, r) => n - Number(r.gross_aud_cents ?? 0), 0);
  const bookedGst = prior.reduce((n, r) => n - Number(r.gst_aud_cents ?? 0), 0);
  const cents = args.refundedCents - bookedCents;
  if (cents <= 0) return { booked: false, reason: "nothing_new" };

  const currency = args.currency ?? "aud";
  // Against the cumulative GST, so partial refunds never drift by rounding.
  const gst = (await gstShare(db, sale, args.refundedCents, currency)) - bookedGst;
  return insertReversal(db, sale, {
    kind: "refund",
    key: `refund_${ref}_${args.refundedCents}`,
    cents,
    gst,
    currency,
    detail: { refund_ref: ref, refunded_total_cents: args.refundedCents },
  });
}

/** A dispute the bank decided against us: the money is gone, booked as `chargeback`. */
export async function bookLostDispute(
  db: Db,
  args: { disputeId: string; paymentIntentId: string | null; chargeId: string | null; cents: number; currency?: string | null },
  lookup?: RefLookup,
): Promise<BookOutcome> {
  if (!(args.cents > 0)) return { booked: false, reason: "nothing_new" };
  const sale = await resolveSale(db, args, lookup);
  if (!sale) return { booked: false, reason: "not_ours" };
  const currency = args.currency ?? "aud";
  return insertReversal(db, sale, {
    kind: "chargeback",
    key: `chargeback_${args.disputeId}`,
    cents: args.cents,
    gst: await gstShare(db, sale, args.cents, currency),
    currency,
    detail: { dispute_id: args.disputeId },
  });
}

/**
 * The part of a credit note NOT paid back through a Stripe refund (customer
 * balance, or settled outside Stripe). The refunded part arrives as its own
 * `charge.refunded` and is booked there.
 */
export async function bookCreditNote(
  db: Db,
  args: { creditNoteId: string; commission: { id: string; reseller_id: string | null; stripe_event_id: string | null }; cents: number; currency?: string | null },
): Promise<BookOutcome> {
  if (!(args.cents > 0)) return { booked: false, reason: "nothing_new" };
  const sale: Sale = {
    subject: "reseller_commission",
    subjectId: args.commission.id,
    userId: null,
    sessionId: null,
    saleEventId: args.commission.stripe_event_id,
    resellerId: args.commission.reseller_id,
  };
  const currency = args.currency ?? "aud";
  return insertReversal(db, sale, {
    kind: "refund",
    key: `credit_note_${args.creditNoteId}`,
    cents: args.cents,
    gst: await gstShare(db, sale, args.cents, currency),
    currency,
    detail: { credit_note_id: args.creditNoteId },
  });
}

/**
 * After an automatic FULL refund. Never throws: the `charge.refunded` webhook
 * books the same row if this one did not.
 */
export async function bookAutomaticRefund(args: { paymentIntentId: string; amountCents: number }): Promise<void> {
  try {
    const { getSupabaseAdmin } = await import("@/lib/supabase");
    const db = getSupabaseAdmin();
    if (db) await bookChargeRefund(db, { paymentIntentId: args.paymentIntentId, chargeId: null, refundedCents: args.amountCents });
  } catch (err) {
    console.error("[blockid:refund-revenue] automatic refund not booked — the webhook will", err instanceof Error ? err.message : String(err));
  }
}
