"use client";

/**
 * <GuestPaidCheckout /> — the review-before-pay dialog for the one-off report
 * bought from `/analyze` (guest or signed-in, by card).
 *
 * History: 2026-09-08 revenue repair (the A$3 guest checkout for
 * `/analyze?tier=paid`); G35 D26 added the Snapshot / Full picker.
 *
 * G37 (founder 12/12/2026, docs/plans/g37-one-time-full-report-2026-12-12.md
 * D31–D33, Lane A item 4) — with `payg_enabled` ON this is the review step
 * for the ONE public offer, the Full Business Report at A$9.99:
 *
 *   - product name, "what's inside" (16 sections: 8 dimensions, risk
 *     matrix, valuation as at today, competitor comparison, KPI targets,
 *     90-day plan …) from `lib/pricing/full-report-offer.ts`;
 *   - an estimated length of 10–25 pages from the input's completeness
 *     (a meter + the tip "add your website or pitch deck");
 *   - the estimated wait ("about 5 minutes, at most 10");
 *   - the delivery e-mail (locked to the account address when signed in);
 *   - the price "A$9.99 inc. GST · one-off" and the refund line;
 *   - one explicit "Pay A$9.99" button — the ONLY thing that posts to
 *     `/api/guest-analysis/create-order` (G25-D guard allow-list).
 *
 * Inputs it can sell: a pitch deck (uploaded first via
 * `/api/guest-analysis/upload-pitch`), a website URL, or (G37, flag ON only)
 * the typed description itself — so nobody re-enters what they already
 * typed. Flag OFF → the legacy single-report dialog for deck / site, as
 * before. While the price loads (or cannot be read) the Pay button is
 * disabled: a legacy price is never shown when v5 may be charging.
 */

import * as React from "react";
import { ArrowRight, Check, Clock, FileText, Loader2, Mail, X } from "lucide-react";
import { usePaygPricing, type PublicPaygPricing } from "@/lib/pricing/use-payg-pricing";
import { LEGACY_REPORT_CENTS, audFromCents } from "@/lib/pricing/payg-copy";
import { emitClientEvent } from "@/lib/analytics/client-emit";
import { REPORT_CHECKOUT_CONSENT_LABEL } from "@/lib/email/marketing-consent-copy";
import type { PaygTierOffer } from "@/lib/pricing/payg-offer";
import {
  estimateInputCompleteness,
  fullReportContents,
  fullReportReviewCopy,
  type OfferLocale,
} from "@/lib/pricing/full-report-offer";

/** Flag-OFF price copy — the legacy one-off report price, derived (never typed). */
const LEGACY_PRICE_LABEL = audFromCents(LEGACY_REPORT_CENTS);

/** G37 D33: the only tier sold to a guest is Full. Kept as a type for the /pricing deep links. */
export type GuestPaygTier = "full";

/** Pure: the tier a guest can buy (Full) and the Verified card (sign-in only, when on sale). */
export function guestPaygTiers(tiers: readonly PaygTierOffer[] | undefined): { buyable: PaygTierOffer[]; verified: PaygTierOffer | null } {
  const list = tiers ?? [];
  return {
    buyable: list.filter((t) => t.tier === "full"),
    verified: list.find((t) => t.tier === "verified") ?? null,
  };
}

export type GuestInputType = "pitch_file" | "website_url" | "description";

export interface GuestPaidCheckoutProps {
  open: boolean;
  onClose: () => void;
  /** Which input we are selling. `description` needs payg_enabled (G37). */
  inputType: GuestInputType;
  /** Required when inputType === "pitch_file". */
  file?: File | null;
  /** Required when inputType === "website_url". */
  url?: string;
  /** Required when inputType === "description" — the text the visitor typed. */
  description?: string;
  /** Flag-OFF price copy, inc. GST. */
  priceLabel?: string;
  /** Pre-filled address (the one given on the e-mail step, or the account address). */
  initialEmail?: string;
  /** Signed-in buyer: the address is the account's and cannot be edited here. */
  emailLocked?: boolean;
  /** Kept for the /pricing `?payg=` links; G37 sells Full only. */
  initialTier?: GuestPaygTier | "snapshot";
  /** Review copy language. */
  locale?: OfferLocale;
  /** "Add more detail" — back to the input box (the dialog closes). */
  onEdit?: () => void;
  /** Tests / previews: skip the /api/pricing/payg read. */
  pricingOverride?: PublicPaygPricing | null;
}

interface UploadResponse {
  inputValue?: string;
  filename?: string;
  error?: string;
}

interface CreateOrderResponse {
  checkoutUrl?: string;
  guestAnalysisId?: string;
  error?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Exported for tests — the request shape /api/guest-analysis/create-order validates. */
export async function startGuestCheckout(opts: {
  email: string;
  inputType: GuestInputType;
  file?: File | null;
  url?: string;
  description?: string;
  /** Pricing v5 tier (only sent when payg_enabled). */
  tier?: GuestPaygTier;
  /** G37 D36: the optional "Keep me posted" box was ticked (recorded by the webhook after payment). */
  followUp?: boolean;
}): Promise<string> {
  let inputValue: string | undefined;
  let inputFilename: string | undefined;
  let description: string | undefined;

  if (opts.inputType === "pitch_file") {
    if (!opts.file) throw new Error("No pitch file to upload.");
    const fd = new FormData();
    fd.append("file", opts.file);
    const uploadRes = await fetch("/api/guest-analysis/upload-pitch", {
      method: "POST",
      body: fd,
    });
    const uploadData = (await uploadRes.json()) as UploadResponse;
    if (!uploadRes.ok || !uploadData.inputValue) {
      throw new Error(uploadData.error || "Couldn't upload your pitch. Please try again.");
    }
    inputValue = uploadData.inputValue;
    inputFilename = uploadData.filename;
  } else if (opts.inputType === "website_url") {
    inputValue = (opts.url ?? "").trim();
    if (!inputValue) throw new Error("No website URL to analyse.");
  } else {
    description = (opts.description ?? "").trim();
    if (!description) throw new Error("No description to analyse.");
  }

  const orderRes = await fetch("/api/guest-analysis/create-order", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: opts.email.trim().toLowerCase(),
      inputType: opts.inputType,
      ...(inputValue !== undefined ? { inputValue } : {}),
      ...(inputFilename ? { inputFilename } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(opts.tier ? { tier: opts.tier } : {}),
      ...(opts.followUp === true ? { followUp: { consent: true } } : {}),
    }),
  });
  const orderData = (await orderRes.json()) as CreateOrderResponse;
  if (!orderRes.ok || !orderData.checkoutUrl) {
    throw new Error(orderData.error || "Couldn't create your order. Please try again in a moment.");
  }
  return orderData.checkoutUrl;
}

/** The completeness estimate for what this dialog is selling (pure; exported for tests). */
export function completenessForInput(props: Pick<GuestPaidCheckoutProps, "inputType" | "url" | "description" | "file">) {
  return estimateInputCompleteness({
    description: props.description ?? null,
    websiteUrl: props.inputType === "website_url" ? (props.url ?? null) : null,
    hasPitchDeck: props.inputType === "pitch_file" && Boolean(props.file),
  });
}

export function GuestPaidCheckout({
  open,
  onClose,
  inputType,
  file,
  url,
  description,
  priceLabel = LEGACY_PRICE_LABEL,
  initialEmail,
  emailLocked = false,
  locale = "en",
  onEdit,
  pricingOverride,
}: GuestPaidCheckoutProps) {
  const [email, setEmail] = React.useState(initialEmail ?? "");
  const [consent, setConsent] = React.useState(false);
  // G37 D36 — optional, unticked, independent of price / button / checkout.
  const [followUp, setFollowUp] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const fetched = usePaygPricing();
  const pricing = pricingOverride !== undefined ? (pricingOverride ? { status: "ready" as const, pricing: pricingOverride } : { status: "error" as const }) : fetched;
  const payg = pricing.status === "ready" && pricing.pricing.enabled ? pricing.pricing : null;
  const { buyable } = guestPaygTiers(payg?.tiers);
  const chosen = buyable[0] ?? null;
  const priceLoading = pricing.status === "loading";
  // A typed description is sold only as the v5 Full report.
  const sellable = inputType !== "description" || Boolean(payg && chosen);
  const shownPrice = payg && chosen ? chosen.priceLabel : priceLabel;
  const copy = fullReportReviewCopy(locale);
  const completeness = completenessForInput({ inputType, url, description, file });
  const contents = fullReportContents(locale);
  const viewedRef = React.useRef(false);

  React.useEffect(() => {
    if (!open || !payg || !chosen || viewedRef.current) return;
    viewedRef.current = true;
    void emitClientEvent("payg_tier_viewed", { tier: chosen.tier, sku: chosen.sku, surface: "analyze_guest", amount_cents: chosen.amountCents });
  }, [open, payg, chosen]);

  React.useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !submitting) onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!email.trim() || !EMAIL_RE.test(email.trim())) {
      setErrorMsg(copy.errors.email);
      return;
    }
    if (!consent) {
      setErrorMsg(copy.errors.consent);
      return;
    }
    if (priceLoading || !sellable) return;
    setErrorMsg(null);
    setSubmitting(true);
    if (payg && chosen) {
      void emitClientEvent("payg_checkout_started", {
        tier: chosen.tier,
        sku: chosen.sku,
        surface: "analyze_guest",
        amount_cents: chosen.amountCents,
        is_upgrade: false,
      });
    }
    try {
      const checkoutUrl = await startGuestCheckout({
        email,
        inputType,
        file,
        url,
        description,
        ...(payg && chosen ? { tier: "full" as const } : {}),
        ...(payg && followUp ? { followUp: true } : {}),
      });
      window.location.assign(checkoutUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : copy.errors.generic);
      setSubmitting(false);
    }
  };

  const meterPct = Math.max(4, completeness.score);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="guest-paid-checkout-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      data-testid="guest-paid-checkout"
      data-payg={payg ? "on" : "off"}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="relative max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-line-subtle bg-surface-raised p-5 text-left shadow-xl sm:rounded-2xl sm:p-6">
        <button
          type="button"
          onClick={() => !submitting && onClose()}
          disabled={submitting}
          aria-label={copy.close}
          className="absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-md text-tertiary transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-action"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>

        {payg ? (
          <>
            <h2 id="guest-paid-checkout-title" className="pr-8 text-lg font-semibold text-primary">
              {copy.title}
            </h2>

            {/* The product + the price, inc. GST, one-off. */}
            <div className="mt-4 flex items-start justify-between gap-4 rounded-xl border border-line-subtle bg-surface p-4" data-testid="guest-review-product">
              <div className="flex items-start gap-3">
                <FileText className="mt-0.5 h-5 w-5 shrink-0 text-action" aria-hidden />
                <p className="font-semibold text-primary">{copy.productName}</p>
              </div>
              <p className="text-right">
                <span className="block font-mono text-xl font-semibold tabular-nums text-primary" data-testid="guest-review-price">
                  {chosen ? chosen.priceLabel : "…"}
                </span>
                <span className="block text-xs text-muted">{copy.priceSuffix}</span>
              </p>
            </div>

            {/* What's inside. */}
            <h3 className="mt-5 text-sm font-semibold text-primary">{copy.insideHeading}</h3>
            <ul className="mt-2 grid gap-1.5 text-sm text-secondary" data-testid="guest-review-contents">
              {contents.map((line) => (
                <li key={line} className="flex items-start gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-action" aria-hidden />
                  <span>{line}</span>
                </li>
              ))}
            </ul>

            {/* Estimated length from input completeness. */}
            <div className="mt-5 rounded-xl border border-line-subtle bg-surface-sunken p-4" data-testid="guest-review-estimate" data-pages={completeness.pages} data-score={completeness.score}>
              <p className="text-sm font-semibold text-primary">{copy.pagesLine.replace("{pages}", String(completeness.pages))}</p>
              <p className="text-xs text-muted">{copy.pagesRange}</p>
              <div className="mt-3 flex items-center justify-between text-xs text-secondary">
                <span id="guest-review-meter-label">{copy.completenessLabel}</span>
                <span className="font-medium text-primary">{copy.levels[completeness.level]} · {completeness.score}%</span>
              </div>
              <div
                role="meter"
                aria-labelledby="guest-review-meter-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={completeness.score}
                className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface"
              >
                <div className="h-full rounded-full bg-action transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${meterPct}%` }} />
              </div>
              {completeness.tips.length > 0 ? (
                <p className="mt-2 text-xs text-secondary" data-testid="guest-review-tip">
                  {copy.tip}
                  {onEdit ? (
                    <>
                      {" "}
                      <button type="button" onClick={onEdit} disabled={submitting} className="font-semibold text-action underline underline-offset-2">
                        {copy.tipEdit}
                      </button>
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>

            {/* Estimated wait. */}
            <p className="mt-4 flex items-start gap-2 text-sm text-secondary" data-testid="guest-review-wait">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-action" aria-hidden />
              <span>
                <span className="font-semibold text-primary">{copy.waitHeading}: </span>
                {copy.waitLine}
              </span>
            </p>
          </>
        ) : (
          <>
            <h2 id="guest-paid-checkout-title" className="pr-8 text-lg font-semibold text-primary">
              {`Get your full report — ${priceLabel}`}
            </h2>
            <p className="mt-1 text-xs text-muted">
              One-off payment, inc. GST. No account needed. We email the PDF a couple of minutes after payment clears.
            </p>
          </>
        )}

        <form onSubmit={onSubmit} noValidate className="mt-5 space-y-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="guest-paid-email" className="flex items-center gap-1.5 text-sm font-medium text-primary">
              <Mail className="h-4 w-4 text-tertiary" aria-hidden />
              {payg ? copy.emailLabel : "Your email (report is sent here)"}
            </label>
            <input
              id="guest-paid-email"
              type="email"
              autoComplete="email"
              placeholder="founder@yourstartup.com.au"
              value={email}
              readOnly={emailLocked}
              aria-describedby={emailLocked ? "guest-paid-email-locked" : undefined}
              onChange={(e) => setEmail(e.target.value)}
              className="h-11 w-full rounded-lg border border-line-subtle bg-surface px-3 text-sm text-primary outline-none read-only:bg-surface-sunken focus-visible:ring-2 focus-visible:ring-action/50"
            />
            {emailLocked ? (
              <p id="guest-paid-email-locked" className="text-xs text-muted">
                {copy.emailLocked}
              </p>
            ) : null}
          </div>

          <label htmlFor="guest-paid-consent" className="flex cursor-pointer items-start gap-3 text-sm text-secondary">
            <input
              id="guest-paid-consent"
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
            />
            <span>{payg ? copy.consent : "I agree to receive my report by email."}</span>
          </label>

          {payg ? (
            // G37 D36 — optional marketing consent, its own wording (v3) verbatim
            // (the stored version must name the exact words shown). Recorded
            // by the Stripe webhook only after payment, for this address.
            <label htmlFor="guest-paid-follow-up" className="flex cursor-pointer items-start gap-3 text-sm text-secondary">
              <input
                id="guest-paid-follow-up"
                type="checkbox"
                checked={followUp}
                onChange={(e) => setFollowUp(e.target.checked)}
                data-testid="guest-review-follow-up"
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
              />
              <span>{REPORT_CHECKOUT_CONSENT_LABEL}</span>
            </label>
          ) : null}

          {payg ? (
            <p className="rounded-lg border border-line-subtle bg-surface px-3 py-2 text-xs leading-relaxed text-secondary" data-testid="guest-review-refund">
              {copy.refund}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={submitting || priceLoading || !sellable}
            data-testid="guest-paid-submit"
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-action px-4 py-2.5 text-sm font-semibold text-on-action transition-colors hover:bg-action-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-action focus-visible:ring-offset-2 disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
                {payg ? copy.paying : "Starting checkout…"}
              </>
            ) : payg ? (
              <>
                {copy.pay.replace("{price}", shownPrice)}
                <ArrowRight className="h-4 w-4" aria-hidden />
              </>
            ) : (
              <>
                Pay {shownPrice} &amp; get my report
                <ArrowRight className="h-4 w-4" aria-hidden />
              </>
            )}
          </button>

          <p className="text-center text-xs text-muted">{payg ? copy.footnote : "Not financial advice. GST tax invoice included."}</p>

          <div role="alert" aria-live="polite" className="min-h-[1.25rem]">
            {errorMsg ? <p className="text-sm text-bear">{errorMsg}</p> : null}
          </div>
        </form>
      </div>
    </div>
  );
}

export default GuestPaidCheckout;
