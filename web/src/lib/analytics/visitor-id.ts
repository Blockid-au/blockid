// The `blockid_vid` cookie: a random id that lets us recognise a browser when
// it comes back (G42 § 5, level `visitor`). Isomorphic, no imports.
//
// It is an optional analytics cookie, so it exists only after the visitor
// pressed Accept on wording that mentions it, while identityCaptureOn():
// POST /api/visit sets it (server-set, because Safari caps a script-written
// cookie at 7 days), and only while `blockid_consent=granted`, the consent
// version is current, and the browser sends no Global Privacy Control / Do Not
// Track. Reject,
// withdrawal and those signals remove it. It is not HttpOnly so that the
// Reject button works without a round trip; the value grants no access.

export const VISITOR_COOKIE = "blockid_vid";
export const CONSENT_COOKIE = "blockid_consent";
/**
 * Which wording was accepted. `blockid_consent=granted` alone may date from the
 * banner that spoke of analytics only; `2` = the G42 wording, which says we may
 * recognise the browser and link it to an account or e-mail. Raise it whenever
 * the banner starts to ask for more.
 */
export const CONSENT_VERSION_COOKIE = "blockid_consent_v";
export const CONSENT_VERSION = "2";
/** 13 months, counted from the day it is set — it is not renewed on each visit. */
export const VISITOR_COOKIE_MAX_AGE_SEC = 395 * 24 * 60 * 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isVisitorId(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

export function visitorCookie(id: string, opts: { secure: boolean }): string {
  return `${VISITOR_COOKIE}=${id}; Path=/; Max-Age=${VISITOR_COOKIE_MAX_AGE_SEC}; SameSite=Lax${opts.secure ? "; Secure" : ""}`;
}

export function clearVisitorCookie(): string {
  return `${VISITOR_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
}
