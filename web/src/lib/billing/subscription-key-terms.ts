// Subscription key terms — G38 (2026-12-13), ready for the subscription
// rules the Unfair Trading Practices Act 2026 adds to the ACL (ss 48B–48F,
// in force 1 July 2027; they protect consumers AND small businesses, i.e.
// almost every BlockID customer).
//
// s 48D: when offering a subscription, disclose — legibly, prominently,
// unambiguously and close to where the person agrees — that it IS a
// subscription, what they must pay, the period, renewal, any notice period
// to end it, and how to end it. The review step and the sign-up form
// already show these lines before the Pay button; this module is the one
// wording for the place the customer actually agrees on Stripe Checkout
// (`custom_text.submit`, Stripe caps it at 1,200 characters) and for the
// pricing page.
//
// Every statement here must stay true: cancellation is online and
// self-serve (Account → Billing), no reason is required (exit survey
// optional), there is no notice period or minimum term, and trial
// reminders go out 3 days, 24 hours and about 6 hours before the end.

import { formatAud } from "@/lib/plans/trial-copy";

export const STRIPE_CUSTOM_TEXT_MAX = 1200;

export interface KeyTermsInput {
  planName: string;
  /** Recurring amount in cents, GST-inclusive. */
  priceCents: number;
  cadence: "monthly" | "yearly";
  /** 0 → no trial, charged today. */
  trialDays: number;
  /**
   * True when Stripe lets the customer enter a promotion code (or a reseller
   * discount is applied): the list price is then "before any discount", and
   * Stripe's own summary above the button shows the amount actually charged.
   */
  discountPossible?: boolean;
}

/** One paragraph shown next to Stripe's "Start trial" / "Subscribe" button. */
export function subscriptionKeyTermsText(t: KeyTermsInput): string {
  const price = formatAud(t.priceCents);
  const per = t.cadence === "yearly" ? "year" : "month";
  const inc = t.discountPossible ? "inc. GST, before any discount shown above" : "inc. GST";
  const start =
    t.trialDays > 0
      ? `Free for ${t.trialDays} days, then ${price} per ${per} (${inc}) charged to this card when the trial ends.`
      : `${price} per ${per} (${inc}), charged today.`;
  const reminders =
    t.trialDays > 0 ? " We e-mail you 3 days, 24 hours and about 6 hours before the trial ends." : "";
  const text =
    `This is a subscription to BlockID ${t.planName}. ${start} ` +
    `It renews automatically every ${per} until you cancel. No minimum term and no notice period.` +
    `${reminders} ` +
    `Cancel online any time from Account → Billing — no reason needed. ` +
    `Cancel before the trial ends and you pay nothing; after that you keep access to the end of the paid period. ` +
    `Refunds: blockid.au/legal/terms#refunds.`;
  return text.replace(/\s+/g, " ").trim().slice(0, STRIPE_CUSTOM_TEXT_MAX);
}

/** Short line for pricing surfaces (no plan-specific numbers). */
export const SUBSCRIPTION_RENEWAL_LINE =
  "Plans renew automatically until you cancel — cancel online any time, no reason or notice needed";
