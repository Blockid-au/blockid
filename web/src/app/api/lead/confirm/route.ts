// POST /api/lead/confirm — G37 F2-1, the contact form's double opt-in.
//
// The confirmation e-mail links to /contact/keep-posted?token=…; that page
// shows one "Yes, keep me posted" button which POSTs the token here (a GET
// would let a mail scanner's link prefetch opt the person in). The token is
// signed + expiring (lib/leads/contact-consent-token.ts) and names the lead
// by its random `payload.consent_nonce` — no address in the URL.
//
// On a valid token: record the express consent (recordMarketingConsent,
// method contact_form, wording v2 — what the box said) for the lead's
// address, flip the lead from `contact_form_pending` to `contact_form`
// (consent_at = now) and spend the nonce. Then 303 back to the page with a
// status. Rate limit: the `lead` bucket (src/proxy.ts, prefix /api/lead).

import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/audit/api-route";
import { getSupabaseAdmin } from "@/lib/supabase";
import { recordMarketingConsent } from "@/lib/consent";
import { absoluteSiteUrl } from "@/lib/site-url";
import { FOLLOW_UP_CONSENT_VERSION, normaliseInterest } from "@/lib/email/marketing-consent-copy";
import { isMissingColumnError } from "@/lib/leads/store";
import {
  CONTACT_CONSENT_PATH,
  isPendingConsentMethod,
  verifyContactConsentToken,
} from "@/lib/leads/contact-consent-token";

type ConfirmStatus = "done" | "expired" | "invalid" | "used" | "error";

function back(status: ConfirmStatus): Response {
  const url = new URL(absoluteSiteUrl(CONTACT_CONSENT_PATH));
  url.searchParams.set("status", status);
  return NextResponse.redirect(url.toString(), { status: 303, headers: { "Cache-Control": "no-store" } });
}

async function readToken(request: Request): Promise<string | null> {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  try {
    if (type.includes("application/json")) {
      const b = (await request.json()) as { token?: unknown };
      return typeof b?.token === "string" ? b.token : null;
    }
    const form = await request.formData();
    const t = form.get("token");
    return typeof t === "string" ? t : null;
  } catch {
    return null;
  }
}

function clientIp(request: Request): string | null {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.headers.get("x-real-ip") ??
    null
  );
}

type LeadRow = {
  id: string;
  email: string | null;
  payload: Record<string, unknown> | null;
  interest?: string | null;
  topic?: string | null;
  consent_method?: string | null;
};

async function POST_handler(request: Request) {
  const verdict = verifyContactConsentToken(await readToken(request));
  if (!verdict.ok) return back(verdict.reason === "expired" ? "expired" : verdict.reason === "no_secret" ? "error" : "invalid");

  const sb = getSupabaseAdmin();
  if (!sb) return back("error");

  // Find the lead by its nonce (0480 columns optional).
  let rows: LeadRow[] = [];
  let hasColumns = true;
  const full = await sb
    .from("leads")
    .select("id, email, payload, interest, topic, consent_method")
    .eq("payload->>consent_nonce", verdict.nonce)
    .limit(5);
  if (full.error && isMissingColumnError(full.error)) {
    hasColumns = false;
    const base = await sb.from("leads").select("id, email, payload").eq("payload->>consent_nonce", verdict.nonce).limit(5);
    if (base.error) return back("error");
    rows = (base.data ?? []) as LeadRow[];
  } else if (full.error) {
    return back("error");
  } else {
    rows = (full.data ?? []) as LeadRow[];
  }

  const row = rows.find((r) => {
    const p = r.payload ?? {};
    return typeof r.email === "string" && r.email.includes("@") && (isPendingConsentMethod(r.consent_method) || isPendingConsentMethod(p.consent_method));
  });
  if (!row) return back("used");

  const email = row.email!.trim().toLowerCase();
  const p = row.payload ?? {};
  const interest = normaliseInterest(row.interest ?? p.interest) ?? "other";
  const topic = typeof (row.topic ?? p.topic) === "string" ? String(row.topic ?? p.topic) : null;

  // Never throws; stamps email_preferences (method contact_form, wording v2).
  await recordMarketingConsent({
    email,
    granted: true,
    method: "contact_form",
    version: FOLLOW_UP_CONSENT_VERSION,
    ip: clientIp(request),
    ua: request.headers.get("user-agent"),
    detail: { interest, topic, confirmed: "email_link" },
  });

  const now = new Date().toISOString();
  // The nonce is spent: the link cannot be replayed.
  const rest: Record<string, unknown> = { ...p };
  delete rest.consent_nonce;
  const payload = {
    ...rest,
    consent: true,
    consent_requested: true,
    consent_method: "contact_form",
    consent_version: typeof p.consent_version === "string" ? p.consent_version : FOLLOW_UP_CONSENT_VERSION,
    consent_confirmed_at: now,
  };
  const update = hasColumns
    ? await sb.from("leads").update({ payload, consent_at: now, consent_method: "contact_form", updated_at: now }).eq("id", row.id)
    : await sb.from("leads").update({ payload }).eq("id", row.id);
  if (update.error && hasColumns && isMissingColumnError(update.error)) {
    await sb.from("leads").update({ payload }).eq("id", row.id);
  } else if (update.error) {
    // The consent itself is recorded (email_preferences); only the lead row lags.
    console.error("[blockid:lead] consent confirm: lead update failed", update.error);
  }

  return back("done");
}

export const dynamic = "force-dynamic";

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/lead/confirm/route.ts", method: "POST" }, POST_handler);
