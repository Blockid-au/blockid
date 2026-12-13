/**
 * Money Finder price detection for the live-QA specs (G35 P5 / D25).
 *
 * payg_enabled OFF (legacy) = A$3 / 3 credits, ON = the catalogue pair
 * (G37 D33: A$9.99 / 10 credits; D25 was A$19 / 19). The suite accepts
 * either state but demands the price and the credits agree.
 *
 * G36-B: the old matcher used a `(?![\d,.])` lookahead, so the paywall card's
 * real copy "… timeline — A$3, or free with Founder Radar" (plan rail, where
 * the card headline is the only price on the card) never matched and the spec
 * failed every week from 2026-11-01. A comma / dot only continues the amount
 * when a digit follows it ("A$3,000", "A$3.50"); trailing punctuation does not,
 * and an explicit ".00" ("A$3.00 inc. GST", the legacy guest rail) is the same
 * amount.
 */
import { PAYG_SKUS } from "../../../src/lib/pricing/v5-payg";

/** "A$9.99" / "A$19" — the catalogue amount as the site renders it (mirrors payg-copy audFromCents). */
function aud(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `A$${dollars}` : `A$${dollars.toFixed(2)}`;
}

export interface MoneyFinderPrice {
  price: string;
  credits: number;
}

/**
 * Legacy (flag OFF) A$3 / 3 credits, plus the CURRENT v5 catalogue pair read
 * from `PAYG_SKUS.report_funding` (G37 D33: A$9.99 / 10 credits) — never
 * hard-coded, so the next price change does not break the spec again.
 */
export const MONEY_FINDER_PRICES: readonly MoneyFinderPrice[] = [
  { price: "A$3", credits: 3 },
  { price: aud(PAYG_SKUS.report_funding.amountCents), credits: PAYG_SKUS.report_funding.creditCost ?? 0 },
];

/** Escape a price for a RegExp ("A$9.99" → "A\$9\.99"). */
function priceSource(price: string): string {
  return price.replace(/[$.]/g, (c) => "\\" + c);
}

/** The pair whose price appears in `text` as a whole amount ("A$3,000" / "A$3.50" / "A$30" never match "A$3"). */
export function moneyFinderPriceIn(text: string): MoneyFinderPrice | null {
  return (
    [...MONEY_FINDER_PRICES]
      .reverse()
      .find((p) => new RegExp(`${priceSource(p.price)}(?:\\.00)?(?!\\d|[,.]\\d)`).test(text)) ?? null
  );
}
