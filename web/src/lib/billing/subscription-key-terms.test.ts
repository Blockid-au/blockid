import { describe, expect, it } from "vitest";
import { STRIPE_CUSTOM_TEXT_MAX, SUBSCRIPTION_RENEWAL_LINE, subscriptionKeyTermsText } from "./subscription-key-terms";

describe("subscriptionKeyTermsText (G38 — ACL s48D pre-contract disclosure)", () => {
  const trial = subscriptionKeyTermsText({ planName: "Scout", priceCents: 7_900, cadence: "monthly", trialDays: 7 });

  it("says it is a subscription, the price after the trial, renewal, no notice period, and how to cancel", () => {
    expect(trial).toContain("This is a subscription to BlockID Scout.");
    expect(trial).toContain("Free for 7 days, then A$79 per month (inc. GST)");
    expect(trial).toContain("renews automatically every month until you cancel");
    expect(trial).toContain("No minimum term and no notice period");
    expect(trial).toContain("Cancel online any time from Account → Billing — no reason needed");
    expect(trial).toContain("3 days, 24 hours and about 6 hours before the trial ends");
  });

  it("fits Stripe's custom_text limit", () => {
    expect(trial.length).toBeLessThanOrEqual(STRIPE_CUSTOM_TEXT_MAX);
  });

  it("annual, no trial: charged today, per year, no trial reminder line", () => {
    const t = subscriptionKeyTermsText({ planName: "Cohort 25", priceCents: 250_000, cadence: "yearly", trialDays: 0 });
    expect(t).toContain("A$2500 per year (inc. GST), charged today.");
    expect(t).toContain("renews automatically every year");
    expect(t).not.toContain("before the trial ends.");
  });

  it("pricing line names auto-renewal and online cancellation", () => {
    expect(SUBSCRIPTION_RENEWAL_LINE).toMatch(/renew automatically until you cancel/);
    expect(SUBSCRIPTION_RENEWAL_LINE).toMatch(/cancel online/);
  });
  it("says the price is before any discount when a code or discount can apply", () => {
    const t = subscriptionKeyTermsText({ planName: "Scout", priceCents: 7_900, cadence: "monthly", trialDays: 7, discountPossible: true });
    expect(t).toContain("(inc. GST, before any discount shown above)");
    expect(t.length).toBeLessThanOrEqual(STRIPE_CUSTOM_TEXT_MAX);
    expect(subscriptionKeyTermsText({ planName: "Scout", priceCents: 7_900, cadence: "monthly", trialDays: 7 })).not.toContain("discount");
  });
});
