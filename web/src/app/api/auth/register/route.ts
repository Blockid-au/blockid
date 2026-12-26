// POST /api/auth/register — Email + Password registration
//
// Body: { email, password, displayName?, marketingConsent? (G34-BT2 EM05, unticked by default) }
// Creates new user with bcrypt-hashed password.
// Sets blockid_session cookie on success.

import { NextResponse } from "next/server";
import { registerWithPassword, setSessionCookie, isValidEmail } from "@/lib/auth";
import { sendExistingAccountNotice } from "@/lib/email";
import { checkAuthIdentityLimit, checkAuthIpCeiling } from "@/lib/security/auth-rate-limit";
import { claimForCurrentBrowser } from "@/lib/analyses/claim";
import { hashIp, clientIpFromHeaders } from "@/lib/iphash";
import { noteIntake, withIntakeAttempt } from "@/lib/analytics/intake-attempt";
import { apiRoute } from "@/lib/audit/api-route";
import { recordMarketingConsent } from "@/lib/consent";

export const dynamic = "force-dynamic";

/** Generic response body for a signup that could not be completed inline (P2-a). */
export const CHECK_EMAIL_MESSAGE =
  "Check your email to continue — we've sent you a message with your next step.";

// Strip HTML tags to prevent stored XSS
function sanitizeName(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  return raw.replace(/<[^>]*>/g, "").trim().slice(0, 100);
}

function tooMany(resetIn: number) {
  return NextResponse.json(
    { ok: false, error: "Too many registration attempts. Please try again later." },
    { status: 429, headers: { "Retry-After": String(Math.ceil(resetIn / 1000)) } },
  );
}

async function POST_handler(request: Request) {
  // Release QA-2 F7: per-IP ceiling (trusted hop, 20/15 min) before the
  // body is parsed; the tight per-(IP, email) bucket (5/15 min) is checked
  // once the email is known. See lib/security/auth-rate-limit.ts.
  const ceiling = checkAuthIpCeiling("register", request.headers);
  if (!ceiling.allowed) return tooMany(ceiling.resetIn);
  let body: Record<string, unknown> | null = null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body" }, { status: 400 });
  }

  try {
    const { email, password, displayName } = body ?? {};

    noteIntake(request, { email: typeof email === "string" ? email : null, content: { display_name: displayName } });
    if (!isValidEmail(email)) {
      noteIntake(request, { reason: "email_invalid" });
      return NextResponse.json({ ok: false, error: "Valid email is required" }, { status: 400 });
    }
    const identity = checkAuthIdentityLimit("register", request.headers, email as string);
    if (!identity.allowed) return tooMany(identity.resetIn);
    if (!password || typeof password !== "string") {
      noteIntake(request, { reason: "password_missing" });
      return NextResponse.json({ ok: false, error: "Password is required" }, { status: 400 });
    }
    if ((password as string).length < 8) {
      noteIntake(request, { reason: "weak_password" });
      return NextResponse.json({ ok: false, error: "Password must be at least 8 characters" }, { status: 400 });
    }

    const result = await registerWithPassword({
      email: email as string,
      password: password as string,
      displayName: sanitizeName(displayName),
      ipHash: hashIp(clientIpFromHeaders(request.headers)),
      userAgent: request.headers.get("user-agent"),
    });

    if (!result.ok) {
      if (result.reason === "email_taken") {
        noteIntake(request, { outcome: "rejected", reason: "email_taken" });
        // Release QA-4 P2-a — never confirm to the caller that an account
        // exists. The response is the same generic "check your email" a
        // fresh signup would get when it needs confirmation; the mailbox
        // owner is told they already have an account (with sign-in / reset
        // links) so the legitimate user is not stranded. No session, no
        // claim. Fire-and-forget: a mail failure must not change the response.
        void sendExistingAccountNotice({ to: (email as string).trim().toLowerCase() }).catch((err) => {
          console.error("[auth:register] existing-account notice failed", err);
        });
        return NextResponse.json({ ok: true, pending: true, message: CHECK_EMAIL_MESSAGE });
      }
      const msg = result.reason === "weak_password"
        ? "Password must be at least 8 characters"
        : "Registration failed";
      return NextResponse.json({ ok: false, error: msg }, { status: 400 });
    }

    noteIntake(request, { userId: result.user!.id });
    await setSessionCookie(result.sessionToken!);

    // G34-BT2 EM05 (D24-e): express marketing consent from the UNTICKED
    // checkbox. Unticked → nothing written; the new preference row already
    // has every commercial category off. Never fails the signup.
    await recordMarketingConsent({
      email: result.user!.email,
      userId: result.user!.id,
      granted: (body ?? {}).marketingConsent === true,
      method: "register_password",
      ua: request.headers.get("user-agent"),
    }).catch(() => false);

    // Rescue the work this browser did before it had an account: analyses
    // written against the blockid_anon cookie, plus any paid guest report
    // bought with the same email. Fail-soft and idempotent — see
    // lib/analyses/claim.ts. A failed claim must never fail a signup.
    const claimed = await claimForCurrentBrowser({
      userId: result.user!.id,
      email: result.user!.email,
    });

    return NextResponse.json({
      ok: true,
      claimed,
      user: {
        id: result.user!.id,
        email: result.user!.email,
        displayName: result.user!.displayName,
        role: result.user!.role,
        plan: result.user!.plan,
      },
    });
  } catch (err) {
    console.error("[auth:register] error:", err);
    return NextResponse.json({ ok: false, error: "Internal server error" }, { status: 500 });
  }
}

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/auth/register/route.ts", method: "POST" }, withIntakeAttempt({ surface: "signup", kind: "password", success: "completed" }, POST_handler));
