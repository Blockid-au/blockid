import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { cadenceLabel, chargeFromSubscription, resolveSubscriptionCharge } from "./subscription-charge";

function sub(over: Partial<Stripe.Subscription> & { items?: unknown; current_period_end?: number }): Stripe.Subscription {
  return {
    id: "sub_1",
    status: "active",
    currency: "aud",
    start_date: 1_700_000_000,
    cancel_at_period_end: false,
    trial_end: null,
    items: { data: [{ price: { unit_amount: 79_000, recurring: { interval: "year", interval_count: 1 } }, quantity: 1, current_period_end: 1_800_000_000 }] },
    ...over,
  } as unknown as Stripe.Subscription;
}

describe("chargeFromSubscription (G38)", () => {
  it("reads the annual price and interval — not the monthly plan figure", () => {
    const c = chargeFromSubscription(sub({}))!;
    expect(c.amountCents).toBe(79_000);
    expect(c.interval).toBe("year");
    expect(c.periodEnd).toBe(1_800_000_000);
    expect(cadenceLabel(c)).toBe("per year");
  });

  it("uses trial_end as the next charge date while trialing, and multiplies by quantity", () => {
    const c = chargeFromSubscription(
      sub({
        status: "trialing",
        trial_end: 1_750_000_000,
        items: { data: [{ price: { unit_amount: 7_900, recurring: { interval: "month", interval_count: 1 } }, quantity: 2 }] } as never,
      }),
    )!;
    expect(c.amountCents).toBe(15_800);
    expect(c.periodEnd).toBe(1_750_000_000);
    expect(cadenceLabel(c)).toBe("per month");
  });

  it("falls back to the legacy top-level current_period_end", () => {
    const c = chargeFromSubscription(
      sub({ current_period_end: 1_711_111_111, items: { data: [{ price: { unit_amount: 100, recurring: { interval: "month" } } }] } as never }),
    )!;
    expect(c.periodEnd).toBe(1_711_111_111);
  });

  it("returns null when there is no recurring priced item", () => {
    expect(chargeFromSubscription(sub({ items: { data: [] } as never }))).toBeNull();
  });

  it("resolveSubscriptionCharge never throws and returns null without an id or client", async () => {
    expect(await resolveSubscriptionCharge(null, () => null)).toBeNull();
    expect(await resolveSubscriptionCharge("sub_1", () => null)).toBeNull();
    const failing = { subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error("boom")) } } as unknown as Stripe;
    expect(await resolveSubscriptionCharge("sub_1", () => failing)).toBeNull();
  });
});
