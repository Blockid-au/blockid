import { NextResponse } from "next/server";
import { safeNextPath } from "@/lib/security/safe-redirect";
import {
  isValidEmail,
  normaliseEmail,
  requestMagicLink,
  MAGIC_LINK_TTL_MIN,
  type MagicLinkIntent,
  type PendingPayload,
} from "@/lib/auth";
import { sendMagicLink } from "@/lib/email";
import { hashIp, clientIpFromHeaders } from "@/lib/iphash";
import { enforceRateLimit } from "@/lib/rate-limit";
import { noteIntake, withIntakeAttempt } from "@/lib/analytics/intake-attempt";
import { apiRoute } from "@/lib/audit/api-route";
import {
  followUpCookieOptions,
  newFollowUpNonce,
  parseFollowUp,
  pendingFollowUp,
} from "@/lib/auth/follow-up-consent";

// POST /api/auth/request
// Body: { email, intent?, pendingPayload? }
// Behaviour:
//   - Validates email; rejects on bad input.
//   - Creates a magic_links row (15-min expiry) with optional pendingPayload
//     (the in-flight idea-eval / equity-split / funding-plan state).
//   - Fires the magic-link email via Resend. Email is fire-and-forget so we
//     don't leak existence-of-account through timing (always returns ok=true
//     for any well-formed input).
//
// We never confirm or deny whether the email already has an account. Account
// upsert happens at consume-time, so a bad actor can't enumerate users.

async function POST_handler(request: Request) {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON body" },
      { status: 400 },
    );
  }

  const { email, intent, pendingPayload, next, followUp } =
    (body as {
      email?: string;
      intent?: MagicLinkIntent;
      pendingPayload?: PendingPayload;
      next?: string;
      followUp?: unknown;
    }) ?? {};

  // A sign-in link for an existing account is not a try at signing up.
  noteIntake(request, { email: typeof email === "string" ? email : null, skip: intent === "login" });
  if (!isValidEmail(email)) {
    noteIntake(request, { reason: "email_invalid" });
    return NextResponse.json(
      { ok: false, error: "Valid email is required" },
      { status: 400 },
    );
  }

  // Rate-limit: max 5 magic-link requests per email per 15 minutes
  const rateLimited = enforceRateLimit("magic-link", email, request, 5, 15 * 60 * 1000);
  if (rateLimited) return rateLimited;

  const safeIntent: MagicLinkIntent =
    intent === "login" ? "login" : "save_founder_pack";

  const ipHash = hashIp(clientIpFromHeaders(request.headers));

  // Merge the post-login redirect into the pending payload so the verify
  // route can honour it after the magic link is consumed.
  // G37 D36 — a client may never write followUpConsent itself.
  const { followUpConsent: _clientFollowUp, ...clientPayload } =
    pendingPayload && typeof pendingPayload === "object" ? pendingPayload : ({} as PendingPayload);
  void _clientFollowUp;
  const followUpChoice = parseFollowUp(followUp);
  const followUpNonce = followUpChoice ? newFollowUpNonce() : null;
  const mergedPayload: PendingPayload = {
    ...clientPayload,
    ...(followUpChoice && followUpNonce ? { followUpConsent: pendingFollowUp(followUpChoice, followUpNonce) } : {}),
    // S8-C: same-origin absolute path only — "//evil.com" and "/\\evil.com"
    // start with "/" yet resolve off-site, so the check is safeNextPath().
    ...(typeof next === "string" && safeNextPath(next, "") ? { next: safeNextPath(next, "") } : {}),
  };

  const result = await requestMagicLink({
    email: normaliseEmail(email),
    intent: safeIntent,
    pendingPayload: mergedPayload,
    ipHash,
  });

  if (result.ok) {
    // Fire-and-forget. Don't block the funnel on Resend latency / failure.
    void sendMagicLink({
      to: normaliseEmail(email),
      token: result.token,
      intent: safeIntent,
      ttlMinutes: MAGIC_LINK_TTL_MIN,
    });
  } else if (result.reason === "not_configured") {
    // Dev convenience: print the verify URL so localhost flows work without
    // Resend / Supabase configured.
    const siteUrl = (
      process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"
    ).replace(/\/$/, "");
    console.warn(
      "[blockid:auth] Dev magic-link (Supabase not configured):",
      `${siteUrl}/auth/verify?token=${encodeURIComponent(result.token)}`,
    );
  }

  // Always 200 — never disclose whether the email exists or whether infra is
  // healthy. The user sees "check your inbox" either way.
  const res = NextResponse.json({ ok: true, ttlMinutes: MAGIC_LINK_TTL_MIN });
  // G37 D36 — bind the follow-up box to THIS browser (see follow-up-consent.ts).
  if (followUpNonce) res.cookies.set({ ...followUpCookieOptions(), value: followUpNonce });
  return res;
}

export const dynamic = "force-dynamic";

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/auth/request/route.ts", method: "POST" }, withIntakeAttempt({ surface: "signup", kind: "magic_link" }, POST_handler));
