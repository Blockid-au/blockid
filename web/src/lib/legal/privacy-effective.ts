// When Privacy Policy v2.7 (G42) takes effect. Clause 10 promises 14 days'
// notice of a material change, so v2.7 is published first and this instant
// starts everything it adds: the returning-browser cookie, account-linked
// visits and stored submissions (lib/analytics/identity.ts identityCaptureOn).
//
// THE one constant. If it moves, privacy-effective.test.ts names every text
// that has to move with it: the policy, the 0490 registry row, banner, form
// notes, in-product notice. No imports: client and server both read it.

export const PRIVACY_V2_7_EFFECTIVE_AT = "2027-01-10T00:00:00+11:00";
/** The same day as printed to people. */
export const PRIVACY_V2_7_DATE_EN = "10 January 2027";
export const PRIVACY_V2_7_DATE_VI = "10/01/2027";

const EFFECTIVE_MS = Date.parse(PRIVACY_V2_7_EFFECTIVE_AT);

/** Always call it while handling a request; never store the answer. */
export function isPrivacyV27Effective(now: Date = new Date()): boolean {
  return now.getTime() >= EFFECTIVE_MS;
}
