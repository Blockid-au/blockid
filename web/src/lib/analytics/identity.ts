// Who a visit row belongs to (G42 § 5): `account` (signed in), `visitor`
// (agreed to analytics, so carries `blockid_vid`), or `day` (everyone else —
// only the daily visit code). No fingerprinting; `day` is never linked
// across days.
//
// `customer_identities` remembers which account / e-mail a consented browser
// belongs to. It is written here and only when there is a visitor id: with no
// consent there is nothing to link. The table ships in a migration the
// founder approves separately, so every write tolerates it missing.
//
// None of this runs until identityCaptureOn() says so.

import "server-only";
import { isPrivacyV27Effective } from "@/lib/legal/privacy-effective";
import { getSupabaseAdmin } from "@/lib/supabase";
import { normaliseUserId } from "./event-id";
import { cookieValue, hasOptOutSignal } from "./traffic-class";
import { CONSENT_COOKIE, CONSENT_VERSION, CONSENT_VERSION_COOKIE, VISITOR_COOKIE, isVisitorId } from "./visitor-id";
import { sydneyDay } from "./visit-session";

export type IdentityLevel = "account" | "visitor" | "day";

export function identityLevel(userId: string | null, visitorId: string | null): IdentityLevel {
  return userId ? "account" : visitorId ? "visitor" : "day";
}

/**
 * May we recognise anybody at all? Decided per request, OFF by default, and on
 * only when BOTH hold:
 *   · Privacy v2.7 is in effect (lib/legal/privacy-effective.ts), and
 *   · `G42_IDENTITY_CAPTURE` is exactly `on` — set by an operator once the
 *     notice e-mail went out at least 14 days earlier (Privacy clause 10;
 *     docs/ops/privacy-v2-7-notice-email.md). Any other value is off.
 * While off: no `blockid_vid`, no customer_identities / intake_records rows,
 * and every visit row is `day` with neither user_id nor visitor_id.
 */
export function identityCaptureOn(now: Date = new Date()): boolean {
  return process.env.G42_IDENTITY_CAPTURE === "on" && isPrivacyV27Effective(now);
}

/** Analytics accepted, and no browser signal that overrides it. Says nothing about being recognised. */
function hasAnalyticsConsent(headers: Headers): boolean {
  return cookieValue(headers, CONSENT_COOKIE) === "granted" && !hasOptOutSignal(headers);
}

/** Accepted on wording that described recognition and linking — an older Accept did not. */
export function hasVisitorConsent(headers: Headers): boolean {
  return hasAnalyticsConsent(headers) && cookieValue(headers, CONSENT_VERSION_COOKIE) === CONSENT_VERSION;
}

/** Someone who accepted under the old wording, now that the answer matters. */
export function shouldAskRecognition(headers: Headers): boolean {
  return identityCaptureOn() && hasAnalyticsConsent(headers) && !hasVisitorConsent(headers);
}

/** The visitor id we may use for this request; null without consent or before v2.7, whatever cookie was sent. */
export function visitorIdFromHeaders(headers: Headers): string | null {
  if (!identityCaptureOn() || !hasVisitorConsent(headers)) return null;
  const v = cookieValue(headers, VISITOR_COOKIE);
  return isVisitorId(v) ? v : null;
}

/** Lower-cased address, or null when it is not one. */
export function cleanEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

// ── Tables that may not exist yet ───────────────────────────────────────

const RETRY_MISSING_MS = 10 * 60_000;
const missingUntil = new Map<string, number>();

/** Postgres 42P01 / PostgREST "not in the schema cache". */
export function isMissingTable(error: { code?: string; message?: string } | null | undefined): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205" || /could not find the table/i.test(error.message ?? ""));
}

/** Run one write; a missing table switches it off for ten minutes. Never throws, never logs row values. */
export async function writeOptional(
  table: "customer_identities" | "intake_records",
  write: (admin: NonNullable<ReturnType<typeof getSupabaseAdmin>>) => PromiseLike<{ error: { code?: string; message?: string } | null }>,
): Promise<boolean> {
  if ((missingUntil.get(table) ?? 0) > Date.now()) return false;
  try {
    const admin = getSupabaseAdmin();
    if (!admin) return false;
    const { error } = await write(admin);
    if (!error) return true;
    if (isMissingTable(error)) missingUntil.set(table, Date.now() + RETRY_MISSING_MS);
    else console.warn(`[${table}] write failed: ${error.code ?? "unknown"}`);
  } catch {
    console.warn(`[${table}] write threw`);
  }
  return false;
}

// ── customer_identities ─────────────────────────────────────────────────

export interface IdentityLink {
  visitorId: string | null;
  userId?: string | null;
  email?: string | null;
}

const touched = new Set<string>();
let touchedDay = "";

/** Tests only. */
export function resetIdentityState(): void {
  missingUntil.clear();
  touched.clear();
}

/**
 * Remember that this browser belongs to this account / e-mail, and that it was
 * seen now. One row per (visitor, account, e-mail); a repeat only moves
 * `last_seen_at`, at most once a day per server process.
 */
export async function linkIdentity(link: IdentityLink, now: Date = new Date()): Promise<void> {
  if (!link.visitorId || !identityCaptureOn(now)) return;
  const row = { visitor_id: link.visitorId, user_id: normaliseUserId(link.userId ?? null), email: cleanEmail(link.email) };
  const day = sydneyDay(now);
  if (day !== touchedDay || touched.size > 20_000) {
    touched.clear();
    touchedDay = day;
  }
  const key = `${row.visitor_id}|${row.user_id ?? ""}|${row.email ?? ""}`;
  if (touched.has(key)) return;
  touched.add(key);
  const ok = await writeOptional("customer_identities", (admin) =>
    admin.from("customer_identities").upsert({ ...row, last_seen_at: now.toISOString() }, { onConflict: "visitor_id,user_id,email" }),
  );
  if (!ok) touched.delete(key);
}

/** Called by every sign-in path (lib/analyses/claim.ts). Fire-and-forget. */
export async function linkCurrentBrowser(params: { userId: string; email?: string | null }): Promise<void> {
  try {
    const { headers } = await import("next/headers");
    await linkIdentity({ visitorId: visitorIdFromHeaders(await headers()), userId: params.userId, email: params.email });
  } catch {
    /* outside a request, or the lookup failed: signing in matters more */
  }
}
