// GET /api/auth/google/start?next=/path
//
// Server-side Google sign-in, step 1 of 2 (see lib/auth/google-oauth.ts for
// why this exists next to the GIS pop-up). Mints a state nonce + PKCE
// verifier, seals them in an HttpOnly cookie scoped to /api/auth/google,
// and sends the browser to Google's account chooser. Google returns to
// /api/auth/google/callback.
//
// GET + top-level navigation: outside the S20-A mutating-route audit guard
// (like /api/oauth/*/callback); the session it eventually creates is the
// audited record (createSession → setAuditActor). Nothing is mutated here.

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { absoluteSiteUrl } from "@/lib/site-url";
import { safeNextPath } from "@/lib/security/safe-redirect";
import { normaliseInterest } from "@/lib/email/marketing-consent-copy";
import {
  GOOGLE_FOLLOW_UP_COOKIE,
  followUpNonceMatches,
  googleFollowUpCookieOptions,
} from "@/lib/auth/follow-up-consent";
import {
  buildGoogleAuthorizeUrl,
  createGoogleOAuthState,
  googleOAuthStateCookieOptions,
  googleRedirectUri,
  isGoogleRedirectFlowConfigured,
  sealGoogleOAuthState,
} from "@/lib/auth/google-oauth";

export const dynamic = "force-dynamic";

function backToLogin(code: string, next: string | null): NextResponse {
  const url = new URL(absoluteSiteUrl("/auth/login"));
  url.searchParams.set("google_error", code);
  if (next) url.searchParams.set("next", next);
  return NextResponse.redirect(url.toString(), { status: 302, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  // Open-redirect guard: same-origin absolute path only, else dropped.
  const next = safeNextPath(searchParams.get("next"), "") || null;
  const loginHint = (searchParams.get("login_hint") ?? "").trim().toLowerCase();

  if (!isGoogleRedirectFlowConfigured()) {
    console.error("[auth:google] start not_configured", JSON.stringify({ stage: "start", code: "not_configured" }));
    return backToLogin("not_configured", next);
  }

  // G37 D36 / F2-2 — `?follow_up=<nonce>&interest=demo` from the login
  // page's unticked "Keep me posted" box. Sealed into the state (recorded
  // after sign-in only) ONLY when the nonce equals the HttpOnly SameSite=Strict
  // cookie /api/auth/google/follow-up set on this browser. A crafted
  // cross-site `?follow_up=1` link carries neither → no consent.
  const store = await cookies();
  const followUpParam = searchParams.get("follow_up");
  const followUp =
    followUpParam && followUpNonceMatches(store.get(GOOGLE_FOLLOW_UP_COOKIE)?.value, followUpParam)
      ? { interest: normaliseInterest(searchParams.get("interest")) ?? "demo" }
      : null;
  const state = createGoogleOAuthState(next, Date.now(), followUp);
  let sealed: string;
  try {
    sealed = sealGoogleOAuthState(state);
  } catch {
    return backToLogin("not_configured", next);
  }

  const authorizeUrl = buildGoogleAuthorizeUrl({
    clientId: process.env.GOOGLE_CLIENT_ID!,
    redirectUri: googleRedirectUri(),
    state: state.state,
    codeVerifier: state.codeVerifier,
    loginHint: loginHint.includes("@") && loginHint.length <= 254 ? loginHint : null,
  });

  store.set({ ...googleOAuthStateCookieOptions(), value: sealed });
  // The nonce is single-use: spent once it was offered (matched or not).
  if (followUpParam) store.set({ ...googleFollowUpCookieOptions(), value: "", maxAge: 0 });

  return NextResponse.redirect(authorizeUrl, { status: 302, headers: { "Cache-Control": "no-store" } });
}
