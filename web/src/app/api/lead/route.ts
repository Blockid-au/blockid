import { NextResponse } from "next/server";
import { LEGAL_ENTITY } from "@/lib/site/legal-entity";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase";
import { sendEmail } from "@/lib/email";
import { sendOpsAlert } from "@/lib/ops-alert";
import { isFoundingPromoActive } from "@/lib/founding-promo";
import { noteIntake, withIntakeAttempt } from "@/lib/analytics/intake-attempt";
import { apiRoute } from "@/lib/audit/api-route";
import { sendContactConfirmation } from "@/lib/email/contact-confirmation";
import { FOLLOW_UP_CONSENT_VERSION, normaliseInterest } from "@/lib/email/marketing-consent-copy";
import { interestFromTopic } from "@/lib/leads/model";
import { insertLeadWithFallback } from "@/lib/leads/store";
import {
  CONTACT_CONSENT_PENDING_METHOD,
  contactConsentUrl,
  mintContactConsentToken,
  newContactConsentNonce,
} from "@/lib/leads/contact-consent-token";

// QA-3 P1-9 (2026-09-12) — the contact form notified nobody and had no bot
// defence. Now: a hidden honeypot field (`company_website`) that humans never
// fill — a non-empty value is dropped silently with the same 200 a real lead
// gets, so the bot learns nothing; `?topic=` from the page is carried in the
// payload and drives the alert subject; and every source="contact" lead
// pages ops by e-mail and lands in the support inbox. The IP rate limit
// (10 / 10 min) lives in src/proxy.ts (bucket "lead").
export const HONEYPOT_FIELD = "company_website";
export const SUPPORT_INBOX = "admin@blockid.au";
export const CONTACT_TOPICS = ["general", "demo", "pilot", "sales", "support", "legal", "partnership", "press"] as const;
export type ContactTopic = (typeof CONTACT_TOPICS)[number];
/** G37 D36 — the admin inbox (was the broken /admin/leads link in every alert). */
export const ADMIN_INBOX_PATH = "/admin/leads";
/** G37 D36 — one confirmation per address per window (a bot cannot mail-bomb a stranger through the form). */
export const CONFIRMATION_WINDOW_MS = 24 * 60 * 60 * 1000;

/** G37 F2-1 — payload keys only the server may write (the contact branch below sets them). */
const CLIENT_CONSENT_KEYS = ["consent_version", "consent_method", "consent_nonce", "consent_requested", "consent_confirmed_at"] as const;

export function normaliseTopic(raw: unknown): ContactTopic {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (CONTACT_TOPICS as readonly string[]).includes(v) ? (v as ContactTopic) : "general";
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function clip(s: unknown, max: number): string {
  return typeof s === "string" ? s.slice(0, max) : "";
}

/** Page ops + the support inbox for a contact-form lead. Fire-and-forget. */
function adminInboxUrl(): string {
  return `${(process.env.NEXT_PUBLIC_SITE_URL || "https://blockid.au").replace(/\/$/, "")}${ADMIN_INBOX_PATH}`;
}

export function notifyContactLead(args: {
  email: string;
  topic: ContactTopic;
  name: string;
  message: string;
  ip: string | null;
  interest?: string | null;
  /** G37 F2-1 — the box was ticked: a REQUEST until the e-mail link is pressed. */
  consent?: boolean;
}): void {
  const subject = `[Contact · ${args.topic}] ${args.name || args.email}`;
  const inbox = adminInboxUrl();
  const text = [
    `📨 *Contact form* — ${args.topic}`,
    `From: ${args.name ? `${args.name} <${args.email}>` : args.email}`,
    args.interest ? `Interest: ${args.interest}` : null,
    `Follow-up consent: ${args.consent ? "requested — pending e-mail confirmation" : "no"}`,
    args.ip ? `IP: ${args.ip}` : null,
    "",
    args.message.slice(0, 1500),
    "",
    `Reply from admin@blockid.au · ${inbox}`,
  ]
    .filter((l) => l !== null)
    .join("\n");
  sendOpsAlert(text).catch((err) => console.error("[blockid:lead] ops alert failed", err));
  sendEmail({
    to: SUPPORT_INBOX,
    subject,
    html: `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0f172a;max-width:600px;margin:0 auto;padding:24px;">
  <p style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#64748b;margin:0 0 8px">Contact form · ${escapeHtml(args.topic)}</p>
  <h1 style="font-size:18px;margin:0 0 12px">${escapeHtml(args.name || args.email)}</h1>
  <p style="margin:0 0 4px"><strong>Email:</strong> <a href="mailto:${escapeHtml(args.email)}">${escapeHtml(args.email)}</a></p>
  ${args.interest ? `<p style="margin:0 0 4px"><strong>Interest:</strong> ${escapeHtml(args.interest)}</p>` : ""}
  <p style="margin:0 0 4px"><strong>Follow-up consent:</strong> ${args.consent ? "requested (form wording " + FOLLOW_UP_CONSENT_VERSION + ") — pending until they press the link in the confirmation e-mail; not on the express export until then" : "no"}</p>
  ${args.ip ? `<p style="margin:0 0 12px;color:#64748b;font-size:12px">IP: ${escapeHtml(args.ip)}</p>` : ""}
  <pre style="white-space:pre-wrap;font:inherit;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px">${escapeHtml(args.message)}</pre>
  <p style="font-size:12px;color:#64748b;margin-top:16px">Reply directly to the founder. The lead is also listed at <a href="${escapeHtml(inbox)}">${escapeHtml(inbox)}</a>. Internal notification — ${LEGAL_ENTITY.operator}.</p>
</body></html>`,
  }).catch((err) => console.error("[blockid:lead] support email failed", err));
}

function clientIp(request: Request): string | null {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.headers.get("x-real-ip") ??
    null
  );
}

type LeadsClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

/** True when this address already sent a contact-form lead inside CONFIRMATION_WINDOW_MS. Fail-open. */
async function hadRecentContactLead(supabase: LeadsClient, email: string): Promise<boolean> {
  try {
    const since = new Date(Date.now() - CONFIRMATION_WINDOW_MS).toISOString();
    const { data, error } = await supabase
      .from("leads")
      .select("id")
      .eq("email", email)
      .eq("source", "contact")
      .gte("created_at", since)
      .limit(1);
    if (error) return false;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

// Zod ceiling schema — CISO P1 (2026-08-23 audit). Runs AFTER the existing
// email/source validators so their tested error strings ("Valid email is
// required", "source is required") are preserved for backward-compat.
const LeadSchema = z
  .object({
    email: z.string().email().max(320),
    source: z.string().max(128),
    payload: z.unknown().optional(),
  })
  .strip();

// POST /api/lead
// Captures a lead from the marketing surfaces. Persists to Supabase if
// configured, otherwise logs to console. Always returns { ok: true } on a
// well-formed request — we never want to block the funnel on infra issues.
//
// When source === "founding50" and Stripe is configured, also creates a
// Checkout Session and emails the payment link to the user.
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

  const { source, email, payload } =
    (body as {
      source?: string;
      email?: string;
      payload?: unknown;
    }) ?? {};

  // Honeypot — checked on the raw body AND inside payload (the form posts
  // it at top level; a scraper replaying the JSON shape may nest it).
  const rawPayload = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const honey = (body as Record<string, unknown>)?.[HONEYPOT_FIELD] ?? rawPayload[HONEYPOT_FIELD];
  const submitted = { ...rawPayload };
  delete submitted[HONEYPOT_FIELD];
  noteIntake(request, {
    surface: source === "contact" ? "contact" : "lead",
    email: typeof email === "string" ? email : null,
    honeypot: typeof honey === "string" && honey.trim() !== "",
    content: { source, ...submitted },
  });
  if (typeof honey === "string" && honey.trim() !== "") {
    console.warn("[blockid:lead] honeypot tripped — dropped", { source: typeof source === "string" ? source : null });
    return NextResponse.json({ ok: true });
  }

  // Sanitize email: reject HTML tags, scripts, and invalid formats
  const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  if (!email || typeof email !== "string" || !emailRegex.test(email) || /<|>|script/i.test(email)) {
    return NextResponse.json(
      { ok: false, error: "Valid email is required" },
      { status: 400 },
    );
  }
  if (!source || typeof source !== "string") {
    return NextResponse.json(
      { ok: false, error: "source is required" },
      { status: 400 },
    );
  }

  // Strip HTML tags from all string values in payload to prevent stored XSS
  function stripHtml(val: unknown): unknown {
    if (typeof val === "string") return val.replace(/<[^>]*>/g, "");
    if (Array.isArray(val)) return val.map(stripHtml);
    if (val && typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = stripHtml(v);
      }
      return out;
    }
    return val;
  }

  const safePayload =
    payload && typeof payload === "object" ? stripHtml(payload) : {};
  if (safePayload && typeof safePayload === "object") {
    delete (safePayload as Record<string, unknown>)[HONEYPOT_FIELD];
  }
  // `?topic=` from /contact (demo / legal / sales …) — normalised so the
  // alert subject and /admin/leads filter on a closed set.
  const topic = normaliseTopic((safePayload as Record<string, unknown>).topic);
  const isContact = source === "contact";
  const p = safePayload as Record<string, unknown>;
  // G37 F2-1 — consent markers are server-written only. A client could
  // otherwise post `{ consent: true, consent_version: … }` under any source
  // and land on the admin's express-consent export.
  for (const k of CLIENT_CONSENT_KEYS) delete p[k];
  // G37 D36 — contact / demo form: name, interest, message, and a follow-up
  // consent REQUEST from an UNTICKED box (the client sends `consent: true`
  // only when it was ticked; anything else is "no"). G37 F2-1: anyone can
  // type any address here, so a tick is double opt-in — stored as
  // `contact_form_pending` (no consent_at) and only made express when the
  // signed link in the confirmation e-mail is pressed (/api/lead/confirm).
  const contactName = clip(p.name, 120).trim();
  const contactMessage = clip(p.message, 4000).trim();
  const interest = isContact ? (normaliseInterest(p.interest) ?? interestFromTopic(topic)) : null;
  const consentRequested = isContact && (p.consent === true || (body as Record<string, unknown>)?.consent === true);
  const consentNonce = consentRequested ? newContactConsentNonce() : null;
  if (isContact) {
    if (!contactMessage) {
      return NextResponse.json({ ok: false, error: "Please add a message." }, { status: 400 });
    }
    p.topic = topic;
    p.interest = interest;
    if (contactName) p.name = contactName;
    p.message = contactMessage;
    // Never `consent: true` here — that only follows the e-mail confirmation.
    // The wording version the box carried is kept with the request.
    p.consent = false;
    p.consent_requested = consentRequested;
    p.consent_version = consentRequested ? FOLLOW_UP_CONSENT_VERSION : null;
    p.consent_method = consentRequested ? CONTACT_CONSENT_PENDING_METHOD : null;
    if (consentNonce) p.consent_nonce = consentNonce;
    else delete p.consent_nonce;
  }

  // Zod ceiling check — protects against oversized email/source strings that
  // slipped past the format regex. Runs post-normalisation so the tested
  // "Valid email is required" / "source is required" strings remain intact.
  const zparse = LeadSchema.safeParse({ email, source, payload: safePayload });
  if (!zparse.success) {
    console.warn("[blockid:lead] zod validation failed", {
      issues: zparse.error.issues.map((i) => ({ path: i.path, code: i.code })),
    });
    return NextResponse.json(
      { ok: false, error: "invalid_input", issues: zparse.error.issues },
      { status: 400 },
    );
  }

  const ip = clientIp(request);
  const supabase = getSupabaseAdmin();
  let confirmAlreadySent = false;
  if (supabase) {
    if (isContact) {
      // One confirmation per address per 24 h: an earlier contact row for this
      // address inside the window means it already got one. Fail-open (send).
      confirmAlreadySent = await hadRecentContactLead(supabase, email);
    }
    const base = { email, source, payload: safePayload as Record<string, unknown> };
    const extra = isContact
      ? {
          name: contactName || null,
          topic,
          interest,
          status: "new",
          // Pending until the double opt-in link is pressed.
          consent_at: null,
          consent_method: consentRequested ? CONTACT_CONSENT_PENDING_METHOD : null,
        }
      : {};
    const { error } = await insertLeadWithFallback(supabase, base, extra);
    if (error) {
      // Don't block the funnel — log and still return ok.
      console.error("[blockid:lead] Supabase insert failed", error);
    }
  } else {
    console.warn("[blockid:lead] Supabase not configured — logging only", {
      at: new Date().toISOString(),
      source,
      email,
      payload: safePayload,
    });
  }

  if (isContact) {
    notifyContactLead({
      email,
      topic,
      name: contactName,
      message: contactMessage,
      ip,
      interest,
      consent: consentRequested,
    });
    if (!confirmAlreadySent) {
      // Transactional: acknowledges the request they just made (allowed while
      // marketing e-mail is paused). Fire-and-forget; never throws. F2-1:
      // generic copy only — nothing the submitter typed goes to this
      // unverified address — plus the signed double opt-in link when ticked.
      const token = consentNonce ? mintContactConsentToken(consentNonce) : null;
      if (consentNonce && !token) console.warn("[blockid:lead] no link secret — follow-up consent stays pending");
      void sendContactConfirmation(email, {
        interest: interest ?? "other",
        consentUrl: token ? contactConsentUrl(token) : null,
      });
    }
  }

  // --- Founding 50 (closed 2026-09-01) ---------------------------------------

  // Post-cutover guard — refuse to mint Stripe checkout sessions for the
  // Founding 100 A$5 promo once the window has closed (2026-09-01 UTC).
  // Mirrors /api/stripe/checkout so a stale /founding-50 page or an old
  // email link cannot backdoor a new founding50 subscription after cutover.
  // Waitlist inserts (this route always writes to `leads`) still succeed —
  // only the Stripe side-effect is gated.
  if (source === "founding50" && !isFoundingPromoActive()) {
    return NextResponse.json(
      {
        ok: true,
        message:
          "The Founding 100 promo ended on 2026-08-31. See /pricing for the current plans.",
        promo_ended: true,
      },
    );
  }

  // G18-A (2026-09-19): the Stripe Checkout + payment-link e-mail this route
  // used to mint for `source === "founding50"` is gone. The promo guard above
  // has answered every such request since the 2026-09-01 cutover, so the
  // block could never run again — and it was the last consumer of
  // `STRIPE_PRICE_FOUNDING50`, which is now safe to archive in Stripe.

  return NextResponse.json({ ok: true });
}

export const dynamic = "force-dynamic";

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/lead/route.ts", method: "POST" }, withIntakeAttempt({ surface: "lead", kind: "form" }, POST_handler));
