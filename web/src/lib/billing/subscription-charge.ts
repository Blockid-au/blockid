// Exact next charge of a subscription, read from Stripe — G38 (2026-12-13).
//
// Reminder e-mails must name the amount the card will actually be charged.
// The plans table only carries the monthly figure, so an annual subscriber
// was told the monthly price. Stripe is the source of truth for what is
// charged: the subscription item's price × quantity, its recurring
// interval, and the period end (item-level on newer API versions, top-level
// on older ones). Never throws — null means "say no amount" rather than
// risk a wrong one.

import type Stripe from "stripe";

export interface SubscriptionCharge {
  /** Amount of the next recurring charge in cents (AUD, GST-inclusive). */
  amountCents: number;
  currency: string;
  interval: "month" | "year" | "week" | "day";
  intervalCount: number;
  /** Unix seconds — when the current period (or trial) ends and the next charge falls. */
  periodEnd: number | null;
  /** Unix seconds — when the subscription started. */
  startDate: number | null;
  cancelAtPeriodEnd: boolean;
  status: string;
}

type ItemWithPeriod = Stripe.SubscriptionItem & { current_period_end?: number };
type SubWithLegacy = Stripe.Subscription & { current_period_end?: number };

/** Pure mapping, exported for the colocated test. */
export function chargeFromSubscription(sub: Stripe.Subscription): SubscriptionCharge | null {
  const items = sub.items?.data ?? [];
  let amount = 0;
  let interval: SubscriptionCharge["interval"] | null = null;
  let intervalCount = 1;
  let itemPeriodEnd: number | null = null;
  for (const item of items as ItemWithPeriod[]) {
    const price = item.price;
    if (!price?.recurring || typeof price.unit_amount !== "number") continue;
    amount += price.unit_amount * (item.quantity ?? 1);
    interval = interval ?? price.recurring.interval;
    intervalCount = price.recurring.interval_count ?? 1;
    if (typeof item.current_period_end === "number") itemPeriodEnd = item.current_period_end;
  }
  if (!interval || amount <= 0) return null;
  const legacy = (sub as SubWithLegacy).current_period_end;
  const periodEnd =
    sub.status === "trialing" && typeof sub.trial_end === "number"
      ? sub.trial_end
      : itemPeriodEnd ?? (typeof legacy === "number" ? legacy : null);
  return {
    amountCents: amount,
    currency: (sub.currency ?? "aud").toLowerCase(),
    interval,
    intervalCount,
    periodEnd,
    startDate: typeof sub.start_date === "number" ? sub.start_date : null,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    status: sub.status,
  };
}

/** "per month" / "per year" / "every 3 months". */
export function cadenceLabel(c: Pick<SubscriptionCharge, "interval" | "intervalCount">): string {
  if (c.intervalCount > 1) return `every ${c.intervalCount} ${c.interval}s`;
  return `per ${c.interval}`;
}

/** Retrieve the subscription and map it; null on any failure or missing id. */
export async function resolveSubscriptionCharge(
  subscriptionId: string | null | undefined,
  getStripe: () => Stripe | null,
): Promise<SubscriptionCharge | null> {
  if (!subscriptionId) return null;
  const stripe = getStripe();
  if (!stripe) return null;
  try {
    const sub = await stripe.subscriptions.retrieve(subscriptionId);
    return chargeFromSubscription(sub);
  } catch {
    return null;
  }
}
