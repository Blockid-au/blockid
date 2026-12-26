// `intake_records` — what a visitor SUBMITTED at each entry point, including
// tries that were refused or broke (G42 § 5, founder 26/12). The matching
// `intake_attempt` event never carries any of this, and neither do logs.
//
// Only what a route hands over with `noteIntake(request, { content })` gets
// here, after the submit button. Passwords, sign-in codes, tokens and card
// numbers are never handed over; the scrub below is the second line of
// defence for the ones people paste into a text box.
// A run that succeeded points at `analyses` / `guest_analyses` instead.

import "server-only";
import { normaliseUserId } from "./event-id";
import { cleanEmail, identityCaptureOn, writeOptional } from "./identity";
import type { IntakeAttemptParams } from "./web-events";

/** The column CHECK is 65,536 bytes of `content::text`, which adds spaces our count does not see. */
export const MAX_CONTENT_BYTES = 60_000;

const SECRET_KEY_RE = /pass(word|wd|code|phrase)|secret|token|api_?key|authori[sz]ation|cookie|session|credential|otp\b|\bpin\b|cvv|cvc|card_?n|payment_?method|captcha|signature|nonce/i;
const SECRET_TEXT_RES: readonly RegExp[] = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bwhsec_[A-Za-z0-9]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
const LABELLED_SECRET_RE = /\b(password|passcode|passwd|pwd|m\u1eadt kh\u1ea9u)(\s*(?:is\b|:|=|l\u00e0\b)\s*)\S+/giu;
const CARD_RE = /\b\d(?:[ -]?\d){12,18}\b/g;
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi;
const REDACTED = "[removed]";

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1 && (d *= 2) > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
}

/** Strip a login and token-like query values from a URL; anything unparsable is returned as is. */
function cleanUrl(raw: string): string {
  try {
    const u = new URL(raw);
    let changed = false;
    if (u.username || u.password) {
      u.username = u.password = "";
      changed = true;
    }
    for (const k of new Set(u.searchParams.keys())) {
      if (SECRET_KEY_RE.test(k) || /^(sig|sign|code|key|auth|jwt)$|[-_](sig|key|auth)$/i.test(k)) {
        u.searchParams.delete(k);
        changed = true;
      }
    }
    return changed ? u.toString() : raw;
  } catch {
    return raw;
  }
}

/** Remove secrets and card numbers from typed text. Exported for the test. */
export function scrubSubmittedText(raw: string): string {
  let s = raw.replace(/\u0000/g, "").replace(URL_RE, cleanUrl);
  for (const re of SECRET_TEXT_RES) s = s.replace(re, REDACTED);
  s = s.replace(LABELLED_SECRET_RE, `$1$2${REDACTED}`);
  s = s.replace(CARD_RE, (m) => (luhn(m.replace(/\D/g, "")) ? REDACTED : m));
  // jsonb refuses half a surrogate pair.
  return s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
}

type Json = string | number | boolean | Json[] | { [k: string]: Json };

function clean(value: unknown, depth: number): Json | undefined {
  if (typeof value === "string") return value.trim() ? scrubSubmittedText(value.slice(0, MAX_CONTENT_BYTES)) : undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (depth >= 4 || !value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    const items = value.slice(0, 100).map((v) => clean(v, depth + 1)).filter((v): v is Json => v !== undefined);
    return items.length ? items : undefined;
  }
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(value).slice(0, 80)) {
    if (SECRET_KEY_RE.test(k)) continue;
    const c = clean(v, depth + 1);
    if (c !== undefined) out[k.slice(0, 64)] = c;
  }
  return Object.keys(out).length ? out : undefined;
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), "utf8");

/** What is stored in `content`: scrubbed, at most 60,000 bytes of JSON, or null when nothing is left. */
export function buildContent(raw: Record<string, unknown> | null | undefined): Record<string, Json> | null {
  const out = clean(raw, 0) as Record<string, Json> | undefined;
  if (!out) return null;
  // Too big: halve the longest top-level text until it fits, keep the rest.
  while (bytes(out) > MAX_CONTENT_BYTES) {
    const longest = Object.entries(out)
      .filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length > 200)
      .sort((a, b) => b[1].length - a[1].length)[0];
    if (!longest) return { truncated: true };
    out[longest[0]] = scrubSubmittedText(longest[1].slice(0, Math.floor(longest[1].length / 2)));
    out.truncated = true;
  }
  return out;
}

export interface IntakeRecordInput {
  row: IntakeAttemptParams;
  visitorId: string | null;
  userId: string | null;
  email: string | null;
  sessionId: string | null;
  content?: Record<string, unknown> | null;
  analysisId?: string | null;
  guestAnalysisId?: string | null;
}

/** The table row. Exported for the test. */
export function intakeRecordRow(input: IntakeRecordInput): Record<string, unknown> {
  const { row } = input;
  const analysis_id = normaliseUserId(input.analysisId);
  const guest_analysis_id = normaliseUserId(input.guestAnalysisId);
  const bad = row.outcome === "rejected" || row.outcome === "failed";
  return {
    surface: row.surface,
    input_kind: row.input_kind,
    outcome: row.outcome,
    reason: row.reason ?? null,
    traffic: row.traffic,
    visitor_id: input.visitorId,
    user_id: normaliseUserId(input.userId),
    email: cleanEmail(input.email),
    session_id: input.sessionId,
    analysis_id,
    guest_analysis_id,
    content: !bad && (analysis_id || guest_analysis_id) ? null : buildContent(input.content),
  };
}

/** Never throws; a missing table is silent. Nothing is stored before Privacy v2.7 takes effect. */
export async function writeIntakeRecord(input: IntakeRecordInput): Promise<void> {
  if (!identityCaptureOn()) return;
  const row = intakeRecordRow(input);
  await writeOptional("intake_records", (admin) => admin.from("intake_records").insert(row));
}
