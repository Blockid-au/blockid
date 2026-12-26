/**
 * POST /api/guest-analysis/create-order — A$3 One-Click Guest Analysis, Phase 2.
 *
 * Guest-friendly checkout: no auth required. The visitor supplies an email,
 * an input type (`pitch_file` uploaded via /api/guest-analysis/upload-pitch,
 * or `website_url` pasted directly), and pays A$3 inc. GST via Stripe Checkout.
 *
 * Row is inserted into `guest_analyses` (migration 20260825_guest_analysis)
 * BEFORE Stripe is called so the webhook always has a target keyed on
 * stripe_session_id. Rate-limited to 10/hour per IP to keep the /pending/
 * table clean.
 *
 * Input (JSON):
 *   {
 *     email: string,
 *     inputType: "pitch_file" | "website_url",
 *     inputValue: string,          // URL, or storage path returned by upload-pitch
 *     inputFilename?: string       // original filename (pitch_file only)
 *   }
 *
 * Output:
 *   200 { checkoutUrl, guestAnalysisId }
 *   400 { error }        invalid payload
 *   429 { error }        rate limit
 *   500/502/503 { error } upstream failure
 *
 * G35 D26 (Pricing v5, behind platform_config.payg_enabled):
 *   flag OFF → exactly the A$3 One-Click SKU above; a body naming `tier` → 403.
 *   flag ON  → `tier: "snapshot" | "full"` is REQUIRED (e-mail still
 *              required; the guest claims the report into an account later).
 *              Verified needs an account → 400 `sign_in_required`. Price =
 *              the v5 Stripe Price (`priceIdForSku`), metadata.sku = the v5
 *              SKU (webhook books its revenue kind), ATO tax invoice as today.
 *              The chosen tier is stamped on `report_data.payg` (no new
 *              column) so the runner delivers the matching product:
 *              Snapshot = the short SVI PDF; Full = the 16-section Trusted
 *              Business Report via the /analyze ReportV2 job
 *              (lib/guest-analysis/full-report.ts).
 *
 * G37 (founder 12/12/2026, D31–D33) — flag ON sells ONE thing: the Full
 * Business Report (A$9.99). `tier` may be omitted (= "full"); "snapshot" is
 * refused (`not_on_sale`). New input `inputType: "description"` with
 * `description` (lib/guest-analysis/description.ts rules) — the typed idea
 * buys the same Full report (flag ON only; the legacy SKU never sold text).
 * A SIGNED-IN caller pays by card too: the account e-mail replaces the body
 * e-mail and `user_id` is stamped, so the report lands in the account (the
 * G34 DC03 claim covers a guest who signs in later). The success URL
 * carries `order=<id>` + Stripe's `session_id`; the status route hands the
 * live report link only to that pair (G37 item 5).
 */

import { NextResponse } from "next/server";
import { LEGAL_ENTITY, LEGAL_ENTITY_ACN_LABEL } from "@/lib/site/legal-entity";
import { getStripe, isStripeConfigured, STRIPE_PRICE_MAP } from "@/lib/stripe";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";
import { enforceRateLimit } from "@/lib/rate-limit";
import { ONE_CLICK_REPORT_3AUD } from "@/lib/pricing/v3-skus";
import { noteIntake, withIntakeAttempt } from "@/lib/analytics/intake-attempt";
import { apiRoute } from "@/lib/audit/api-route";
import { readPaygConfig } from "@/lib/pricing/payg-flag";
import { PAYG_PRICING_VERSION, PAYG_SKUS, priceIdForSku, reportSkuForTier, type PaygTier } from "@/lib/pricing/v5-payg";
import { oneOffInvoiceCreation } from "@/lib/stripe/one-off-invoice";
import { getCurrentUser } from "@/lib/auth";
import { validateGuestDescription } from "@/lib/guest-analysis/description";
import { resolveGuestUploadPath } from "@/lib/guest-analysis/upload-path";
import { REPORT_CHECKOUT_CONSENT_VERSION } from "@/lib/email/marketing-consent-copy";

export const dynamic = "force-dynamic";

const ORIGIN_FALLBACK = "https://blockid.au";

// Basic RFC-5322-ish sanity check. Guests are just filling a webform — the
// real "is this deliverable" check happens when we try to email the report.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Domains that provide free disposable/throwaway addresses. Blocking them
// prevents cheap-cycle abuse where one person generates many orders.
// Not exhaustive — updated reactively when patterns emerge.
const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.info", "guerrillamail.net",
  "guerrillamail.org", "guerrillamail.de", "guerrillamailblock.com",
  "sharklasers.com", "guerrillamail.biz", "grr.la", "spam4.me",
  "yopmail.com", "yopmail.fr", "cool.fr.nf", "jetable.fr.nf", "nospam.ze.tc",
  "nomail.xl.cx", "mega.zik.dj", "speed.1s.fr", "courriel.fr.nf",
  "moncourrier.fr.nf", "monemail.fr.nf", "monmail.fr.nf",
  "trashmail.com", "trashmail.at", "trashmail.io", "trashmail.me",
  "trashmail.net", "trashmail.org", "dispostable.com", "discard.email",
  "mailnull.com", "spamgourmet.com", "spamgourmet.net", "spamgourmet.org",
  "10minutemail.com", "10minutemail.net", "20minutemail.com",
  "throwam.com", "throwam.net", "throwam.org",
  "tempmail.com", "temp-mail.org", "tmpmail.org", "tmpmail.net",
  "fakeinbox.com", "mailnesia.com", "mailnull.com",
  "maildrop.cc", "harakirimail.com",
  "tempr.email", "cust.in", "binkmail.com", "bobmail.info",
]);

function isDisposableEmail(email: string): boolean {
  const domain = email.split("@")[1]?.toLowerCase();
  return domain ? DISPOSABLE_DOMAINS.has(domain) : false;
}

interface CreateOrderBody {
  email?: unknown;
  inputType?: unknown;
  inputValue?: unknown;
  inputFilename?: unknown;
  /** G37: the typed description (inputType "description", payg_enabled only). */
  description?: unknown;
  /** payg_enabled only: "full" (default). Snapshot is not sold (G37 D33); Verified requires sign-in. */
  tier?: unknown;
  /**
   * G37 D36: `{ consent: true }` when the buyer ticked the optional "Keep me
   * posted" box. Only rides on the Checkout Session metadata — it is recorded
   * by the webhook after payment, never here, and never changes the order.
   */
  followUp?: unknown;
}

/** G37 D36: only a strict `{ consent: true }` counts — anything else is "not ticked". */
function followUpRequested(raw: unknown): boolean {
  return Boolean(raw && typeof raw === "object" && (raw as { consent?: unknown }).consent === true);
}

function siteOrigin(request: Request): string {
  const envOrigin = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (envOrigin && envOrigin.length > 0) return envOrigin.replace(/\/$/, "");
  try {
    return new URL(request.url).origin;
  } catch {
    return ORIGIN_FALLBACK;
  }
}

async function POST_handler(request: Request) {
  // Per-IP throttle — 10/hour. No auth identity here (guest), so IP is the
  // only stable key. enforceRateLimit falls back to "anon" if all headers
  // are missing which is acceptable — that only happens in test contexts.
  const limited = enforceRateLimit(
    "guest-analysis-create-order",
    null,
    request,
    10,
    60 * 60 * 1000,
  );
  if (limited) return limited;

  if (!isStripeConfigured() || !isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Payments not configured" },
      { status: 503 },
    );
  }

  let body: CreateOrderBody = {};
  try {
    body = (await request.json()) as CreateOrderBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  {
    const { inputType: kind, inputValue: value, inputFilename: file_name, description, email: typedEmail } = body;
    const typed = typeof value === "string" ? value : undefined;
    noteIntake(request, {
      kind: kind === "pitch_file" ? "deck" : kind === "website_url" ? "website" : kind === "description" ? "text" : "unknown",
      email: typeof typedEmail === "string" ? typedEmail : null,
      // A pitch_file `inputValue` is a path on our disk, not something typed.
      content: kind === "pitch_file" ? { file_name } : kind === "website_url" ? { url: typed } : { description: description ?? typed },
    });
  }

  // G37: a signed-in buyer pays by card with the ACCOUNT address — the
  // report and the receipt go there and the order is theirs from the start.
  let signedIn: { id: string; email: string } | null = null;
  try {
    const user = await getCurrentUser();
    if (user?.id && typeof user.email === "string" && EMAIL_RE.test(user.email.trim())) {
      signedIn = { id: user.id, email: user.email.trim().toLowerCase() };
    }
  } catch {
    signedIn = null; // anonymous is the normal case
  }

  const email = signedIn
    ? signedIn.email
    : typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length === 0 || email.length > 254 || !EMAIL_RE.test(email)) {
    noteIntake(request, { reason: "email_invalid" });
    return NextResponse.json({ error: "Invalid email" }, { status: 400 });
  }

  // Block disposable/throwaway email domains — real analyses require a
  // deliverable address so the report can be emailed.
  if (isDisposableEmail(email)) {
    noteIntake(request, { reason: "email_disposable" });
    return NextResponse.json(
      { error: "Please use a real email address to receive your report." },
      { status: 400 },
    );
  }

  // Per-email throttle — 3 per 24h. Prevents the same address paying A$3
  // three times in a row to re-scrape an iterating pitch deck.
  const emailLimited = enforceRateLimit(
    "guest-analysis-per-email",
    email,
    request,
    3,
    24 * 60 * 60 * 1000,
  );
  if (emailLimited) return emailLimited;

  const inputType = body.inputType;
  if (inputType !== "pitch_file" && inputType !== "website_url" && inputType !== "description") {
    return NextResponse.json(
      { error: "inputType must be 'pitch_file', 'website_url' or 'description'" },
      { status: 400 },
    );
  }

  // G37: a typed description — same rules as the /analyze box.
  let descriptionValue: string | null = null;
  if (inputType === "description") {
    const checked = validateGuestDescription(body.description ?? body.inputValue);
    if (!checked.ok) {
      return NextResponse.json({ error: checked.message, code: checked.reason }, { status: 400 });
    }
    descriptionValue = checked.value;
  }

  const inputValue = descriptionValue
    ?? (typeof body.inputValue === "string" ? body.inputValue.trim() : "");
  if (!descriptionValue && (inputValue.length === 0 || inputValue.length > 2048)) {
    return NextResponse.json(
      { error: "inputValue is required (max 2048 chars)" },
      { status: 400 },
    );
  }

  const inputFilename =
    inputType !== "description" && typeof body.inputFilename === "string" ? body.inputFilename.trim() : null;
  if (inputFilename && inputFilename.length > 255) {
    return NextResponse.json(
      { error: "inputFilename too long (max 255)" },
      { status: 400 },
    );
  }

  // website_url: cheap structural check — reject obviously bad values before
  // Stripe. Full reachability check happens in the analysis runner (Phase 4).
  if (inputType === "website_url") {
    try {
      const url = new URL(inputValue);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("bad protocol");
      }
    } catch {
      return NextResponse.json(
        { error: "inputValue must be a valid http(s) URL for website_url" },
        { status: 400 },
      );
    }
  }

  // G37 F1-2: a pitch_file inputValue is the path upload-pitch returned —
  // never trust it as such. Only a real file the upload route wrote (its
  // dir, its random name, no `..`, no symlink) can reach the runner.
  if (inputType === "pitch_file" && !(await resolveGuestUploadPath(inputValue))) {
    return NextResponse.json(
      { error: "Upload not found — please upload your pitch deck again.", code: "invalid_upload" },
      { status: 400 },
    );
  }

  // ── G35 D26: Pricing v5 tier (fails closed: unreadable config = off) ──
  const payg = (await readPaygConfig()).payg_enabled;
  if (body.tier !== undefined && !payg) {
    return NextResponse.json({ error: "Snapshot and Full reports are not on sale yet.", code: "payg_disabled" }, { status: 403 });
  }
  if (!payg && inputType === "description") {
    return NextResponse.json(
      { error: "A report from a typed description is not on sale yet — add your website or pitch deck.", code: "payg_disabled" },
      { status: 403 },
    );
  }
  let paygTier: Extract<PaygTier, "full"> | null = null;
  if (payg) {
    if (body.tier === "verified") {
      return NextResponse.json(
        { error: "Verified reports need a BlockID account — sign in to choose Verified.", code: "sign_in_required" },
        { status: 400 },
      );
    }
    // G37 D33: one public offer. Snapshot is withdrawn; no tier = Full.
    if (body.tier === "snapshot") {
      return NextResponse.json({ error: "The Snapshot report is no longer sold — choose the Full report.", code: "not_on_sale" }, { status: 400 });
    }
    if (body.tier !== undefined && body.tier !== null && body.tier !== "full") {
      return NextResponse.json({ error: "Choose the Full report — reload the page to see the offer.", code: "tier_required" }, { status: 400 });
    }
    paygTier = "full";
  }
  const v5Sku = paygTier ? PAYG_SKUS[reportSkuForTier(paygTier)] : null;

  const priceId = v5Sku ? priceIdForSku(v5Sku.id) : STRIPE_PRICE_MAP.one_click_report?.trim();
  if (v5Sku && !priceId) {
    return NextResponse.json(
      { error: `${v5Sku.label} price not provisioned. Run scripts/stripe/mint-payg-v5.mjs and set ${v5Sku.envVar}.` },
      { status: 503 },
    );
  }
  if (!priceId || priceId.length === 0) {
    return NextResponse.json(
      {
        error:
          "One-Click Report price not provisioned. Run scripts/stripe/sync-plans.mjs to mint STRIPE_PRICE_ONE_CLICK_REPORT.",
      },
      { status: 503 },
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: "Database not configured" },
      { status: 503 },
    );
  }

  // Insert BEFORE Stripe: the webhook keys off stripe_session_id, but we
  // want the row to exist even if Stripe returns and the network drops
  // before we can UPDATE stripe_session_id. Row starts at status='pending'
  // (i.e. checkout initiated) and the webhook flips it to 'paid'.
  const { data: inserted, error: insertErr } = await supabase
    .from("guest_analyses")
    .insert({
      email,
      input_type: inputType,
      input_value: inputValue,
      input_filename: inputFilename,
      ...(signedIn ? { user_id: signedIn.id } : {}),
      status: "pending",
      amount_paid_aud_cents: v5Sku ? v5Sku.amountCents : ONE_CLICK_REPORT_3AUD.unit_amount_incl_gst_cents,
      // G35 D26: the tier rides on report_data until the runner writes the report.
      ...(v5Sku && paygTier
        ? { report_data: { payg: { tier: paygTier, sku: v5Sku.id, pricing_version: PAYG_PRICING_VERSION, ...(signedIn ? { user_id: signedIn.id } : {}) } } }
        : {}),
    })
    .select("id")
    .single();

  if (insertErr?.code === "23514" && inputType === "description") {
    // G37: migration 0482 (input_type 'description') not applied yet.
    console.error("[guest-analysis:create-order] description input refused by the input_type CHECK — apply 0482");
    return NextResponse.json(
      { error: "Reports from a typed description are not available just yet — add your website or pitch deck, or try again shortly.", code: "description_unavailable" },
      { status: 503 },
    );
  }

  if (insertErr || !inserted) {
    console.error(
      "[guest-analysis:create-order] insert failed",
      insertErr?.message ?? "no row returned",
    );
    return NextResponse.json(
      { error: "Failed to create order row" },
      { status: 500 },
    );
  }

  const guestAnalysisId = inserted.id as string;
  noteIntake(request, { guestAnalysisId, email });

  const stripe = getStripe();
  if (!stripe) {
    return NextResponse.json(
      { error: "Payments not configured" },
      { status: 503 },
    );
  }

  const origin = siteOrigin(request);
  // G37 item 5: `order` + Stripe's `session_id` together unlock the live
  // progress link on the success page (status route checks the pair).
  const successUrl = `${origin}/one-click-report/success?order=${encodeURIComponent(guestAnalysisId)}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = v5Sku ? `${origin}/analyze?tier=paid&canceled=1` : `${origin}/one-click-report?canceled=true`;

  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [{ price: priceId, quantity: 1 }],
      customer_email: email,
      // Match the Trust Report / one-off checkout pattern (ATO GST-inclusive
      // display) — Stripe splits the A$3.00 into net + GST via automatic_tax
      // and the Product's tax_behavior: inclusive.
      automatic_tax: { enabled: true },
      // ATO tax invoice — same shape as /api/stripe/checkout one-off branch.
      invoice_creation: v5Sku
        ? oneOffInvoiceCreation(v5Sku.productName)
        : {
            enabled: true,
            invoice_data: {
              description: `BlockID.au — ${ONE_CLICK_REPORT_3AUD.name}`,
              custom_fields: [{ name: "Seller ABN", value: LEGAL_ENTITY.abn }],
              footer: `${LEGAL_ENTITY.operator} · ${LEGAL_ENTITY_ACN_LABEL} · GST-registered`,
            },
          },
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: {
        scope: "guest_analysis",
        guest_analysis_id: guestAnalysisId,
        sku: v5Sku ? v5Sku.id : ONE_CLICK_REPORT_3AUD.id,
        email,
        input_type: inputType,
        ...(signedIn ? { user_id: signedIn.id } : {}),
        ...(v5Sku && paygTier ? { bid_tier: paygTier, pricing_version: PAYG_PRICING_VERSION } : {}),
        ...(followUpRequested(body.followUp) ? { follow_up_consent: REPORT_CHECKOUT_CONSENT_VERSION } : {}),
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Stripe error";
    // Mark the row as failed so it doesn't sit forever in 'pending'.
    await supabase
      .from("guest_analyses")
      .update({ status: "failed", error_message: `stripe: ${message}` })
      .eq("id", guestAnalysisId);
    return NextResponse.json(
      { error: `Stripe checkout failed: ${message}` },
      { status: 502 },
    );
  }

  // Stamp the session id so the webhook can find this row.
  const { error: updateErr } = await supabase
    .from("guest_analyses")
    .update({ stripe_session_id: session.id })
    .eq("id", guestAnalysisId);

  if (updateErr) {
    // Not fatal — the webhook falls back to matching on stripe_session_id
    // via UNIQUE constraint. Log and continue so the buyer still gets a URL.
    console.warn(
      "[guest-analysis:create-order] stripe_session_id update failed",
      updateErr.message,
    );
  }

  if (!session.url) {
    return NextResponse.json(
      { error: "Stripe returned no checkout URL" },
      { status: 502 },
    );
  }

  return NextResponse.json({
    checkoutUrl: session.url,
    guestAnalysisId,
    ...(v5Sku && paygTier ? { tier: paygTier, sku: v5Sku.id, amountCents: v5Sku.amountCents } : {}),
  });
}

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/guest-analysis/create-order/route.ts", method: "POST" }, withIntakeAttempt({ surface: "guest_checkout" }, POST_handler));
