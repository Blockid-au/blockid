// revenue_events writer shared by the Stripe webhook and the recovery sweeps
// (G42 lane D). Before this the insert lived inside the webhook route, so an
// order recovered by a sweep (missed webhook) was delivered but never booked,
// and a second Stripe event for one guest session booked the sale twice.

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

type Db = Pick<SupabaseClient, "from">;

export interface RevenueEventInput {
  userId: string | null;
  planId: string | null;
  /** UNIQUE on revenue_events: the Stripe event id, or `<sweep>_<session id>`. */
  stripeEventId: string;
  grossCents: number;
  currency: string;
  kind: string;
  detail: Record<string, unknown>;
}

/** The GST split a sale books; a zero split while lib/gst.ts exposes no `splitGst`. */
export async function splitGross(cents: number, currency: string): Promise<{ gross: number; gst: number; net: number }> {
  try {
    const gstMod = (await import("@/lib/gst")) as {
      splitGst?: (cents: number, currency?: string) => {
        gross_aud_cents: number;
        gst_aud_cents: number;
        net_aud_cents: number;
      };
    };
    if (typeof gstMod.splitGst === "function") {
      const split = gstMod.splitGst(cents, currency);
      return { gross: split.gross_aud_cents, gst: split.gst_aud_cents, net: split.net_aud_cents };
    }
  } catch {
    // No GST helper — record gross only.
  }
  return { gross: cents, gst: 0, net: cents };
}

/** Insert one revenue row. Never throws. true = a new row was written. */
export async function insertRevenueEvent(db: Db, args: RevenueEventInput): Promise<boolean> {
  const { gross, gst, net } = await splitGross(args.grossCents, args.currency);

  // stripe_event_id is UNIQUE on revenue_events → idempotent per event.
  const { error } = await db.from("revenue_events").insert({
    user_id: args.userId,
    plan_id: args.planId,
    stripe_event_id: args.stripeEventId,
    gross_aud_cents: gross,
    gst_aud_cents: gst,
    net_aud_cents: net,
    currency: (args.currency ?? "AUD").toUpperCase(),
    kind: args.kind,
    detail: args.detail,
  });
  if (!error) return true;
  if (error.code !== "23505") {
    // 23514 = CHECK violation: a kind the 0420 constraint does not list — a
    // code/migration drift that silently lost every one-off sale before 2026-09-20.
    console.error("[blockid:stripe] revenue_events insert failed", { code: error.code, message: error.message, kind: args.kind });
  }
  return false;
}

/**
 * Insert at most one revenue row per Checkout session (`detail.session_id`),
 * whichever event or sweep gets there first. When the look-up itself fails we
 * still insert: a duplicate is visible in the ledger, a lost sale is not.
 */
export async function insertRevenueOncePerSession(
  db: Db,
  args: RevenueEventInput & { detail: { session_id: string } & Record<string, unknown> },
): Promise<boolean> {
  try {
    const { data } = await db.from("revenue_events").select("id").eq("detail->>session_id", args.detail.session_id).limit(1);
    if (Array.isArray(data) && data.length > 0) return false;
  } catch (err) {
    console.warn("[blockid:stripe] revenue look-up failed — inserting", err instanceof Error ? err.message : String(err));
  }
  return insertRevenueEvent(db, args);
}
