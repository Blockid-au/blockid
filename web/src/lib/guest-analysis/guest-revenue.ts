// Books a paid guest order once, whoever learnt about the payment first: the
// webhook, the 2-minute paid sweep or the hourly reconcile cron (G42 lane D).

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { emitEventSafe } from "@/lib/analytics/server";
import { insertRevenueOncePerSession } from "@/lib/stripe/revenue-events";

type PaidGuestSession = Pick<Stripe.Checkout.Session, "id" | "metadata" | "amount_total" | "currency" | "customer_email">;

/** Never throws. true = this call booked the sale. */
export async function recordGuestSale(
  db: Pick<SupabaseClient, "from">,
  args: { session: PaidGuestSession; guestAnalysisId: string; eventKey: string; source: string },
): Promise<boolean> {
  const { session, guestAnalysisId } = args;
  try {
    // G35 D26: a Pricing v5 guest session (Snapshot / Full) books its tier's kind.
    const sku = session.metadata?.sku ?? "sku_one_click_report_3aud";
    const v5Kind = sku === "report_snapshot" || sku === "report_full" ? sku : null;
    const booked = await insertRevenueOncePerSession(db, {
      userId: null,
      planId: null,
      stripeEventId: args.eventKey,
      grossCents: session.amount_total ?? 0,
      currency: session.currency ?? "aud",
      kind: v5Kind ?? "guest_analysis_3aud",
      detail: {
        session_id: session.id,
        guest_analysis_id: guestAnalysisId,
        sku,
        email: session.metadata?.email ?? session.customer_email ?? null,
        ...(v5Kind ? { pricing_version: "v5", tier: session.metadata?.bid_tier ?? null } : {}),
      },
    });
    if (booked && v5Kind) {
      emitEventSafe({
        name: "payg_paid",
        params: {
          tier: v5Kind === "report_snapshot" ? "snapshot" : "full",
          sku: v5Kind,
          paid_via: "card",
          gross_aud_cents: session.amount_total ?? 0,
          order_id: guestAnalysisId,
          session_id: session.id,
        },
        source: args.source,
        consentGranted: true,
      });
    }
    return booked;
  } catch (err) {
    console.error("[blockid:guest-analysis] sale booking failed", { guestAnalysisId, err: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
