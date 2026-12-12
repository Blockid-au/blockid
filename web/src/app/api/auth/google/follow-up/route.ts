// POST /api/auth/google/follow-up — G37 F2-2.
//
// The login page's optional "Keep me posted" box, Google half. When the box
// is ticked the page calls this (same-origin fetch) right before it starts a
// Google sign-in. It mints a one-off nonce, sets it as an HttpOnly,
// SameSite=Strict cookie scoped to /api/auth/google and returns it:
//
//   redirect flow  → /api/auth/google/start?follow_up=<nonce>&interest=…
//   GIS pop-up     → POST /api/auth/google { credential, followUp: { consent, interest, nonce } }
//
// Both read the follow-up only when the nonce equals the cookie's. A crafted
// cross-site link (`?follow_up=1`) has neither, so it can never opt a person
// in. Nothing is recorded here — the consent is written after the sign-in
// succeeded (lib/auth/follow-up-consent.ts recordSignInFollowUp).

import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/audit/api-route";
import { googleFollowUpCookieOptions, newFollowUpNonce } from "@/lib/auth/follow-up-consent";

async function POST_handler() {
  const nonce = newFollowUpNonce();
  const res = NextResponse.json({ ok: true, nonce }, { headers: { "Cache-Control": "no-store" } });
  res.cookies.set({ ...googleFollowUpCookieOptions(), value: nonce });
  return res;
}

export const dynamic = "force-dynamic";

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/auth/google/follow-up/route.ts", method: "POST" }, POST_handler);
