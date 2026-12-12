// G37 F2-1 — the contact form's double opt-in token: signed, expiring,
// domain-separated, no address inside.

import { describe, expect, it } from "vitest";
import { mintDownloadToken } from "@/lib/analyses/first-analysis/download-token";
import {
  CONTACT_CONSENT_TTL_MS,
  contactConsentUrl,
  isPendingConsentMethod,
  mintContactConsentToken,
  newContactConsentNonce,
  verifyContactConsentToken,
} from "./contact-consent-token";

const secret = "0123456789abcdef-secret";

describe("contact consent token", () => {
  it("round-trips the nonce and expires after the TTL", () => {
    const nonce = newContactConsentNonce();
    const t = mintContactConsentToken(nonce, { now: 1_000_000, secret })!;
    expect(verifyContactConsentToken(t, { now: 1_000_001, secret })).toEqual({ ok: true, nonce });
    expect(verifyContactConsentToken(t, { now: 1_000_000 + CONTACT_CONSENT_TTL_MS + 1, secret })).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects a tampered nonce / expiry / signature, a wrong key and junk", () => {
    const nonce = newContactConsentNonce();
    const t = mintContactConsentToken(nonce, { now: 0, secret })!;
    const [n, exp, sig] = t.split(".");
    const other = newContactConsentNonce();
    expect(verifyContactConsentToken(`${other}.${exp}.${sig}`, { now: 1, secret }).ok).toBe(false);
    expect(verifyContactConsentToken(`${n}.${Number(exp) + 1}.${sig}`, { now: 1, secret }).ok).toBe(false);
    expect(verifyContactConsentToken(`${n}.${exp}.${sig}x`, { now: 1, secret }).ok).toBe(false);
    expect(verifyContactConsentToken(t, { now: 1, secret: "another-secret-0123456" }).ok).toBe(false);
    expect(verifyContactConsentToken("nope", { now: 1, secret })).toEqual({ ok: false, reason: "malformed" });
    expect(verifyContactConsentToken(undefined, { now: 1, secret })).toEqual({ ok: false, reason: "malformed" });
    expect(verifyContactConsentToken(t, { now: 1, secret: null })).toEqual({ ok: false, reason: "no_secret" });
  });

  it("is domain-separated from the report download token (same key source)", () => {
    const nonce = newContactConsentNonce();
    const dl = mintDownloadToken(nonce, { now: 0, secret })!; // `exp.sig` over `${id}.${exp}`
    const [exp, sig] = dl.split(".");
    expect(verifyContactConsentToken(`${nonce}.${exp}.${sig}`, { now: 1, secret }).ok).toBe(false);
  });

  it("no secret → no token (no link offered); the URL carries no address", () => {
    expect(mintContactConsentToken(newContactConsentNonce(), { secret: null })).toBeNull();
    const t = mintContactConsentToken(newContactConsentNonce(), { secret })!;
    expect(contactConsentUrl(t, { NEXT_PUBLIC_SITE_URL: "https://blockid.au/" })).toBe(
      `https://blockid.au/contact/keep-posted?token=${encodeURIComponent(t)}`,
    );
  });

  it("isPendingConsentMethod", () => {
    expect(isPendingConsentMethod("contact_form_pending")).toBe(true);
    expect(isPendingConsentMethod("contact_form")).toBe(false);
    expect(isPendingConsentMethod(null)).toBe(false);
  });
});
