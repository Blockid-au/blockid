// G37 Lane A item 3 — a typed description is a sellable input for the one-off
// Full Business Report (founder 12/12/2026: "mô tả gõ tay" must buy the same
// Full report a deck or a website does).
//
// The rules mirror what /analyze already accepts as a typed idea:
//   * at least MIN_TOKENS_FOR_TEXT_CLASSIFY (8) words — the SmartIntake
//     threshold below which the box says "tell us a little more" and never
//     submits (components/analyze/smart-intake.tsx);
//   * at most GUEST_DESCRIPTION_MAX_CHARS characters — /api/intake takes the
//     same text and the report pipeline reads it as `rawText`; anything
//     longer belongs in an uploaded document;
//   * a bare URL is a website, not a description (the caller sells it as
//     `website_url`).
//
// Pure; shared by POST /api/guest-analysis/create-order and its tests.

export const GUEST_DESCRIPTION_MIN_WORDS = 8;
export const GUEST_DESCRIPTION_MAX_CHARS = 20_000;

export type DescriptionCheck =
  | { ok: true; value: string; words: number }
  | { ok: false; reason: "description_required" | "description_too_short" | "description_too_long" | "description_is_url"; message: string };

export function validateGuestDescription(raw: unknown): DescriptionCheck {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { ok: false, reason: "description_required", message: "Describe the business you want the report on." };
  }
  // Control characters (except tab / newline) never belong in a description.
  // eslint-disable-next-line no-control-regex
  const value = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (value.length > GUEST_DESCRIPTION_MAX_CHARS) {
    return {
      ok: false,
      reason: "description_too_long",
      message: `Keep the description under ${GUEST_DESCRIPTION_MAX_CHARS.toLocaleString("en-AU")} characters — upload a document for anything longer.`,
    };
  }
  if (/^https?:\/\/\S+$/i.test(value)) {
    return { ok: false, reason: "description_is_url", message: "That is a website address — buy the report on the website instead." };
  }
  const words = value.split(/\s+/u).filter(Boolean).length;
  if (words < GUEST_DESCRIPTION_MIN_WORDS) {
    return {
      ok: false,
      reason: "description_too_short",
      message: `Tell us a little more — at least ${GUEST_DESCRIPTION_MIN_WORDS} words on what the business does and who it is for.`,
    };
  }
  return { ok: true, value, words };
}
