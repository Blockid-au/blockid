// G34-BT2 EM05 (D24-e, 25/09/2026) — the one marketing-consent wording.
//
// Isomorphic (no server-only): the signup, register and /analyze guest
// forms render MARKETING_CONSENT_LABEL next to an UNTICKED checkbox kept
// separate from the terms of service, and lib/consent.ts records
// MARKETING_CONSENT_VERSION + sha256(label) with the grant. Change the words
// → bump the version, so every stored consent still names the exact text the
// person saw.
//
// G37 D36 (12/12/2026) — a second wording, FOLLOW_UP_CONSENT_LABEL
// (`2026-12-12.v2`), for the contact / demo form and the magic-link + Google
// sign-in "Keep me posted" box: it names the interest the person picked. The
// v1 wording stays valid (and in use on signup / register / /analyze); every
// consent row keeps the version it was given under.

export const MARKETING_CONSENT_VERSION = "2026-09-25.v1";

export const MARKETING_CONSENT_LABEL =
  "Email me occasional tips, product news and offers from BlockID. Optional — unsubscribe any time.";

/** G37 D36 — the follow-up wording (contact form + magic link + Google). */
export const FOLLOW_UP_CONSENT_VERSION = "2026-12-12.v2";

export const FOLLOW_UP_CONSENT_LABEL =
  "Keep me posted: BlockID may email me about the interest I picked (a demo, guides, reports or partnerships) plus occasional product news and offers. Optional — unsubscribe any time.";

/**
 * G37 D36 — the Full report review-before-pay box. The v2 sentence speaks of
 * "the interest I picked", which the checkout has no picker for, so the box
 * carries its own words under their own version (a stored version must name
 * the exact text shown). Recorded with method `report_checkout`, interest
 * "report", only after Stripe confirms payment.
 */
export const REPORT_CHECKOUT_CONSENT_VERSION = "2026-12-12.v3";

export const REPORT_CHECKOUT_CONSENT_LABEL =
  "Keep me posted about BlockID (product updates, demo invitations). Unsubscribe any time.";

/** Every wording ever shown, by version — the stored version must resolve here. */
export const MARKETING_CONSENT_WORDINGS: Readonly<Record<string, string>> = {
  [MARKETING_CONSENT_VERSION]: MARKETING_CONSENT_LABEL,
  [FOLLOW_UP_CONSENT_VERSION]: FOLLOW_UP_CONSENT_LABEL,
  [REPORT_CHECKOUT_CONSENT_VERSION]: REPORT_CHECKOUT_CONSENT_LABEL,
};

export function isKnownConsentVersion(v: unknown): v is string {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(MARKETING_CONSENT_WORDINGS, v);
}

/** Where the consent was given (stored with it). */
export type MarketingConsentMethod =
  | "signup_card"
  | "register_password"
  | "analyze_guest_email"
  | "contact_form"
  | "magic_link"
  | "google"
  /** G37 D36 — the "Keep me posted" box in the Full report review-before-pay dialog; recorded only after Stripe confirms payment. */
  | "report_checkout";

/** G37 D36 — what the person said they want to hear about. Mirrors the leads.interest CHECK (0480). */
export const FOLLOW_UP_INTERESTS = ["demo", "content", "report", "partnership", "other"] as const;
export type FollowUpInterest = (typeof FOLLOW_UP_INTERESTS)[number];

export const FOLLOW_UP_INTEREST_LABELS: Readonly<Record<FollowUpInterest, string>> = {
  demo: "A demo of BlockID",
  report: "Reports and pricing",
  partnership: "A partnership",
  content: "Guides and product news",
  other: "Something else",
};

export function normaliseInterest(raw: unknown): FollowUpInterest | null {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (FOLLOW_UP_INTERESTS as readonly string[]).includes(v) ? (v as FollowUpInterest) : null;
}
