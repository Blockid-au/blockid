// G37 F2-1 — double opt-in for the contact form's "Keep me posted" box.
//
// Anyone can type any address into /contact, so a ticked box is only a
// REQUEST: the lead is stored with consent_method `contact_form_pending`
// (consent_at null) and a random `consent_nonce` in its payload. The
// confirmation e-mail to that address carries a signed, expiring link
// (`/contact/keep-posted?token=…`); only the person who can read that inbox
// can press "Yes, keep me posted", which records the express consent
// (lib/consent recordMarketingConsent, method contact_form, wording v2) and
// flips the lead to `contact_form`.
//
// Token = `<nonce>.<exp>.<sig>`, sig = HMAC-SHA256 over a domain-separated
// string, so a report-download token (same key source) can never be replayed
// here. The URL carries no e-mail address — the nonce finds the lead row.
// Pure node:crypto, no `server-only` (route + page tests sign and verify).

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { downloadTokenSecret } from "@/lib/analyses/first-analysis/download-token";

/** Pending marker on leads.consent_method / payload.consent_method (matches the 0480 CHECK pattern). */
export const CONTACT_CONSENT_PENDING_METHOD = "contact_form_pending";
/** How long the "Yes, keep me posted" link stays valid. */
export const CONTACT_CONSENT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const CONTACT_CONSENT_PATH = "/contact/keep-posted";

const DOMAIN = "blockid:contact-consent:v1";
const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function newContactConsentNonce(): string {
  return randomBytes(18).toString("base64url");
}

/** A pending marker on a lead (column or payload) — never an express consent. */
export function isPendingConsentMethod(method: unknown): boolean {
  return typeof method === "string" && method.endsWith("_pending");
}

function sign(secret: string, nonce: string, exp: number): string {
  return createHmac("sha256", secret).update(`${DOMAIN}|${nonce}|${exp}`, "utf8").digest("base64url");
}

/** `nonce.exp.sig` — or null when no server secret is configured (then no link is offered). */
export function mintContactConsentToken(
  nonce: string,
  opts: { now?: number; ttlMs?: number; secret?: string | null } = {},
): string | null {
  const secret = opts.secret === undefined ? downloadTokenSecret() : opts.secret;
  if (!secret || !NONCE_RE.test(nonce)) return null;
  const exp = (opts.now ?? Date.now()) + (opts.ttlMs ?? CONTACT_CONSENT_TTL_MS);
  return `${nonce}.${exp}.${sign(secret, nonce, exp)}`;
}

export type ContactConsentVerdict =
  | { ok: true; nonce: string }
  | { ok: false; reason: "malformed" | "mismatch" | "expired" | "no_secret" };

export function verifyContactConsentToken(
  token: unknown,
  opts: { now?: number; secret?: string | null } = {},
): ContactConsentVerdict {
  const secret = opts.secret === undefined ? downloadTokenSecret() : opts.secret;
  if (!secret) return { ok: false, reason: "no_secret" };
  if (typeof token !== "string" || token.length > 300) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [nonce, expRaw, sig] = parts as [string, string, string];
  const exp = /^\d{10,16}$/.test(expRaw) ? Number(expRaw) : Number.NaN;
  if (!NONCE_RE.test(nonce) || !Number.isFinite(exp) || !sig) return { ok: false, reason: "malformed" };
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(sign(secret, nonce, exp), "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "mismatch" };
  if ((opts.now ?? Date.now()) > exp) return { ok: false, reason: "expired" };
  return { ok: true, nonce };
}

export function contactConsentUrl(token: string, env: Record<string, string | undefined> = process.env): string {
  const base = (env.NEXT_PUBLIC_SITE_URL || "https://blockid.au").replace(/\/$/, "");
  return `${base}${CONTACT_CONSENT_PATH}?token=${encodeURIComponent(token)}`;
}
