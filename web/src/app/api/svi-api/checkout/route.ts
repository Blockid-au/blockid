// /api/svi-api/checkout — Stripe checkout for SVI API paid tiers (T_SVI_EXC_0014)
// POST { tier: "team" | "institutional" } → { url: string }

import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getStripe, STRIPE_PRICE_MAP } from "@/lib/stripe";
import { sessionIdempotencyKey } from "@/lib/stripe/idempotency";
import { apiRoute } from "@/lib/audit/api-route";
import { subscriptionKeyTermsText } from "@/lib/billing/subscription-key-terms";

export const dynamic = "force-dynamic";

const TIER_MAP: Record<string, keyof typeof STRIPE_PRICE_MAP> = {
  team: "svi_api_team",
  institutional: "svi_api_institutional",
};

async function POST_handler(req: NextRequest) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ ok: false, error: "Sign in required" }, { status: 401 });

  let body: { tier?: string } = {};
  try { body = await req.json(); } catch { /* ignore */ }

  const tier = body.tier;
  if (!tier || !TIER_MAP[tier]) {
    return NextResponse.json({ ok: false, error: "tier must be team or institutional" }, { status: 400 });
  }

  const stripe = getStripe();
  if (!stripe) return NextResponse.json({ ok: false, error: "Billing not configured" }, { status: 503 });

  const priceId = STRIPE_PRICE_MAP[TIER_MAP[tier]];
  if (!priceId) {
    return NextResponse.json({ ok: false, error: `Stripe price for ${tier} not configured` }, { status: 503 });
  }

  const origin = req.headers.get("origin") || "https://blockid.au";

  // G38 (ACL s 48D from 1 July 2027): the subscription key terms sit next to
  // Stripe's Subscribe button, with the amount read from the Stripe price
  // itself. If the price cannot be read the session still opens — the review
  // step before it already showed the same terms.
  let keyTerms: string | null = null;
  try {
    const price = await stripe.prices.retrieve(priceId);
    const interval = price.recurring?.interval;
    if (typeof price.unit_amount === "number" && price.unit_amount > 0 && (interval === "month" || interval === "year") && (price.recurring?.interval_count ?? 1) === 1) {
      keyTerms = subscriptionKeyTermsText({
        planName: tier === "team" ? "Index API (Team)" : "Index API (Institutional)",
        priceCents: price.unit_amount,
        cadence: interval === "year" ? "yearly" : "monthly",
        trialDays: 0,
      });
    }
  } catch {
    keyTerms = null;
  }

  const session = await stripe.checkout.sessions.create(
    {
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      customer_email: me.email,
      // Same ATO tax-invoice settings as /api/stripe/checkout (prices are
      // GST-inclusive, tax_behavior=inclusive): GST on every invoice, ABN
      // field for business buyers, billing address for the tax invoice.
      automatic_tax: { enabled: true },
      tax_id_collection: { enabled: true },
      billing_address_collection: "required",
      metadata: { userId: me.id, sviApiTier: tier },
      success_url: `${origin}/workspace/settings/enterprise?session_id={CHECKOUT_SESSION_ID}&tier=${tier}`,
      cancel_url: `${origin}/workspace/settings/enterprise`,
      subscription_data: {
        metadata: { userId: me.id, sviApiTier: tier },
      },
      ...(keyTerms ? { custom_text: { submit: { message: keyTerms } } } : {}),
    },
    {
      idempotencyKey: sessionIdempotencyKey("svi_api", [me.id, tier, priceId]),
    },
  );

  return NextResponse.json({ ok: true, url: session.url });
}

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/svi-api/checkout/route.ts", method: "POST" }, POST_handler);
