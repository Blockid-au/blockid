// G37 D36 — the optional "Keep me posted / I'd like a demo" box on the
// magic-link and Google sign-in.
//
// The box is UNTICKED by default. Its state travels with the sign-in and is
// recorded only AFTER the sign-in succeeded, against the account that signed
// in — never trusted for anything else, never before authentication:
//
//   magic link  POST /api/auth/request stores `{ interest, nonce }` in the
//               magic link's pendingPayload (server-side row) AND sets an
//               HttpOnly cookie carrying the same nonce on the requesting
//               browser. /auth/verify records the consent only when the link
//               is opened in that browser (cookie nonce === payload nonce):
//               somebody who types a stranger's address and ticks the box
//               cannot opt the stranger in. Another device → no consent
//               (fail-safe), the sign-in itself still works.
//   Google      redirect flow: `{ interest }` rides inside the HMAC-sealed
//               OAuth state cookie (lib/auth/google-oauth.ts), so it is bound
//               to the CSRF-checked round trip. GIS pop-up: the same-origin
//               POST /api/auth/google carries `followUp` next to the
//               credential and it is read after the token verified.
//
// Recording = lib/consent recordMarketingConsent (method magic_link /
// google, wording FOLLOW_UP_CONSENT_VERSION, interest in detail) + one
// `leads` row (source signin_<method>) so the admin inbox sees the request.

import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { recordMarketingConsent } from "@/lib/consent";
import { FOLLOW_UP_CONSENT_VERSION, normaliseInterest, type FollowUpInterest } from "@/lib/email/marketing-consent-copy";
import { getSupabaseAdmin } from "@/lib/supabase";
import { insertLeadWithFallback } from "@/lib/leads/store";

export const FOLLOW_UP_COOKIE = "blockid_followup";
/** Matches the magic-link lifetime (MAGIC_LINK_TTL_MIN = 15) with slack. */
export const FOLLOW_UP_COOKIE_MAX_AGE_SEC = 20 * 60;

export type SignInConsentMethod = "magic_link" | "google";

export interface FollowUpChoice {
  interest: FollowUpInterest;
}

/**
 * Read the client's `followUp` field. Only `{ consent: true }` (strict
 * boolean) counts; the interest defaults to "demo" (the box's own wording).
 */
export function parseFollowUp(raw: unknown): FollowUpChoice | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { consent?: unknown; interest?: unknown };
  if (r.consent !== true) return null;
  return { interest: normaliseInterest(r.interest) ?? "demo" };
}

/** The pendingPayload slot for a magic link (see PendingPayload.followUpConsent). */
export interface PendingFollowUp {
  interest: FollowUpInterest;
  version: string;
  nonce: string;
}

export function newFollowUpNonce(): string {
  return randomBytes(18).toString("base64url");
}

export function pendingFollowUp(choice: FollowUpChoice, nonce: string): PendingFollowUp {
  return { interest: choice.interest, version: FOLLOW_UP_CONSENT_VERSION, nonce };
}

export function followUpCookieOptions(env: Record<string, string | undefined> = process.env) {
  return {
    name: FOLLOW_UP_COOKIE,
    httpOnly: true as const,
    sameSite: "lax" as const,
    // Read only by the magic-link click target.
    path: "/auth/verify",
    secure: env.NODE_ENV === "production" ? true : (env.NEXT_PUBLIC_SITE_URL?.startsWith("https") ?? false),
    maxAge: FOLLOW_UP_COOKIE_MAX_AGE_SEC,
  };
}

/**
 * The magic link's stored follow-up, if the link is being opened in the
 * browser that asked for it. Anything malformed → null.
 */
export function followUpFromMagicLink(stored: unknown, cookieNonce: string | null | undefined): FollowUpChoice | null {
  if (!stored || typeof stored !== "object") return null;
  const s = stored as Partial<PendingFollowUp>;
  const interest = normaliseInterest(s.interest);
  if (!interest || typeof s.nonce !== "string" || !s.nonce || typeof cookieNonce !== "string" || !cookieNonce) return null;
  const a = Buffer.from(s.nonce, "utf8");
  const b = Buffer.from(cookieNonce, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { interest };
}

function clientIp(headers: Headers): string | null {
  return (
    headers.get("cf-connecting-ip") ??
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    headers.get("x-real-ip") ??
    null
  );
}

/**
 * Record the follow-up consent for a signed-in user. Call only after the
 * session exists. Never throws — a consent write must not break a sign-in.
 */
export async function recordSignInFollowUp(args: {
  user: { id: string; email: string; displayName?: string | null };
  method: SignInConsentMethod;
  choice: FollowUpChoice;
  request: Request;
}): Promise<void> {
  try {
    const email = args.user.email.trim().toLowerCase();
    if (!email.includes("@")) return;
    const ip = clientIp(args.request.headers);
    const ua = args.request.headers.get("user-agent");
    await recordMarketingConsent({
      email,
      userId: args.user.id,
      granted: true,
      method: args.method,
      version: FOLLOW_UP_CONSENT_VERSION,
      ip,
      ua,
      detail: { interest: args.choice.interest },
    });
    const sb = getSupabaseAdmin();
    if (!sb) return;
    const now = new Date().toISOString();
    const { error } = await insertLeadWithFallback(
      sb as unknown as Parameters<typeof insertLeadWithFallback>[0],
      {
        email,
        source: `signin_${args.method}`,
        payload: {
          interest: args.choice.interest,
          consent: true,
          consent_version: FOLLOW_UP_CONSENT_VERSION,
          consent_method: args.method,
          user_id: args.user.id,
          ...(args.user.displayName ? { name: args.user.displayName } : {}),
        },
      },
      {
        name: args.user.displayName ?? null,
        interest: args.choice.interest,
        topic: args.choice.interest === "demo" ? "demo" : "general",
        status: "new",
        consent_at: now,
        consent_method: args.method,
      },
    );
    if (error) console.error("[auth:follow-up] leads insert failed", error);
  } catch (err) {
    console.error("[auth:follow-up] record failed", err instanceof Error ? err.message : err);
  }
}
