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
 *   - the delivery e-mail (locked to the account address when signed in),
 *     re-synced from the e-mail step every time the dialog opens; delivery
 *     is stated as text, never a required checkbox (G37 UI review);
 *   - the price "A$9.99 inc. GST · one-off" and the refund line, plus
 *     "By paying you agree to the Terms (refunds: clause 3A)" — no checkbox;
 *   - ONE optional "Keep me posted" box (the only marketing box in the flow);
 *   - focus moves in on open, Tab is trapped, Esc / close return focus
 *     (`useModalDialog`); a sticky footer keeps the price + Pay in view;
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
import { useModalDialog } from "@/hooks/useModalDialog";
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

const TITLE_ID = "guest-paid-checkout-title";

/** Terms clause 3A (refunds) — linked from the line above the Pay button. */
export const TERMS_REFUNDS_HREF = "/legal/terms#refunds";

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

/**
 * The address the dialog shows when it opens (pure; exported for tests).
 * The e-mail step's address (or the account address) always wins on open —
 * the dialog stays mounted between opens, so reading `initialEmail` only on
 * mount lost the address the visitor had just typed (G37 UI review P1).
 */
export function emailOnOpen(current: string, initialEmail: string | undefined): string {
  // The e-mail step's (or the account's) address; with none given, keep
  // whatever was typed in this dialog before.
  return (initialEmail ?? "").trim() || current;
}

/** The paid upload route (`/api/guest-analysis/upload-pitch`) accepts PDF and DOCX only. */
export function isPaidUploadFile(file: { name: string; type?: string } | null): boolean {
  if (!file) return false;
  const type = (file.type ?? "").toLowerCase();
  if (type === "application/pdf" || type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return true;
  return /\.(pdf|docx)$/i.test(file.name);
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
  // Re-sync the address every time the dialog opens (adjust-state-on-prop
  // pattern: no effect, no extra paint with a stale value).
  const [syncedOpen, setSyncedOpen] = React.useState(open);
  if (open !== syncedOpen) {
    setSyncedOpen(open);
    if (open) setEmail((cur) => emailOnOpen(cur, initialEmail));
  }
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
  // A pitch file must be one the paid upload route accepts (PDF / DOCX) —
  // say so before Pay instead of failing at the upload step (G37 UI review).
  const unsupportedFile = inputType === "pitch_file" && Boolean(file) && !isPaidUploadFile(file ?? null);
  const sellable = !unsupportedFile && (inputType !== "description" || Boolean(payg && chosen));
  const shownPrice = payg && chosen ? chosen.priceLabel : priceLabel;
  const copy = fullReportReviewCopy(locale);
  const completeness = completenessForInput({ inputType, url, description, file });
  const contents = fullReportContents(locale);
  const viewedRef = React.useRef(false);

  // Focus management (G37 UI review P1): focus moves to the heading on open,
  // Tab stays inside, Esc / close / backdrop hand focus back to the opener.
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const submittingRef = React.useRef(false);
  React.useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);
  const requestClose = React.useCallback(() => {
    if (!submittingRef.current) onClose();
  }, [onClose]);
  useModalDialog(dialogRef, { active: open, onClose: requestClose, initialFocus: `#${TITLE_ID}` });

  React.useEffect(() => {
    if (!open || !payg || !chosen || viewedRef.current) return;
    viewedRef.current = true;
    void emitClientEvent("payg_tier_viewed", { tier: chosen.tier, sku: chosen.sku, surface: "analyze_guest", amount_cents: chosen.amountCents });
  }, [open, payg, chosen]);

  if (!open) return null;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!email.trim() || !EMAIL_RE.test(email.trim())) {
      setErrorMsg(copy.errors.email);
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
  const [termsBefore, termsAfter] = copy.termsLine.split("{terms}");

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={TITLE_ID}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      data-testid="guest-paid-checkout"
      data-payg={payg ? "on" : "off"}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-line-subtle bg-surface-raised text-left shadow-xl sm:max-h-[90vh] sm:rounded-2xl">
        <button
          type="button"
          onClick={requestClose}
          disabled={submitting}
          aria-label={copy.close}
          data-testid="guest-paid-close"
          className="absolute right-2 top-2 z-10 inline-flex h-11 w-11 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-hover hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-action"
        >
          <X className="h-5 w-5" aria-hidden />
        </button>

        <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          {/* Scrolling body — the footer with the price and Pay stays in view (mobile too). */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 sm:p-6" data-testid="guest-review-body">
            {payg ? (
              <>
                <h2 id={TITLE_ID} tabIndex={-1} className="pr-10 text-lg font-semibold text-primary focus:outline-none">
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
                    <span className="block text-xs text-secondary">{copy.priceSuffix}</span>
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
                  <p className="text-xs text-secondary">{copy.pagesRange}</p>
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
                    <div className="mt-2 text-xs text-secondary" data-testid="guest-review-tip">
                      <p>{copy.tip}</p>
                      {onEdit ? (
                        <button
                          type="button"
                          onClick={onEdit}
                          disabled={submitting}
                          data-testid="guest-review-edit"
                          className="-ml-1 mt-1 inline-flex min-h-11 items-center rounded-md px-1 text-sm font-semibold text-action underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-action"
                        >
                          {copy.tipEdit}
                        </button>
                      ) : null}
                    </div>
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
                <h2 id={TITLE_ID} tabIndex={-1} className="pr-10 text-lg font-semibold text-primary focus:outline-none">
                  {`Get your full report — ${priceLabel}`}
                </h2>
                <p className="mt-1 text-xs text-secondary">
                  One-off payment, inc. GST. No account needed. We email the PDF a couple of minutes after payment clears.
                </p>
              </>
            )}

            <div className="mt-5 space-y-3">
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
                  aria-describedby={emailLocked ? "guest-paid-email-note guest-paid-email-locked" : "guest-paid-email-note"}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-11 w-full rounded-lg border border-line-subtle bg-surface px-3 text-base text-primary outline-none read-only:bg-surface-sunken focus-visible:ring-2 focus-visible:ring-action/50 sm:text-sm"
                />
                {/* Delivery is part of the purchase — said, not ticked. */}
                <p id="guest-paid-email-note" className="text-xs text-secondary" data-testid="guest-review-delivery">
                  {copy.deliveryNote}
                </p>
                {emailLocked ? (
                  <p id="guest-paid-email-locked" className="text-xs text-secondary">
                    {copy.emailLocked}
                  </p>
                ) : null}
              </div>

              {payg ? (
                // G37 D36 — the ONE optional marketing box in the /analyze
                // flow, its own wording (v3) verbatim (the stored version must
                // name the exact words shown). Recorded by the Stripe webhook
                // only after payment, for this address.
                <label htmlFor="guest-paid-follow-up" className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md py-2 text-sm text-secondary">
                  <input
                    id="guest-paid-follow-up"
                    type="checkbox"
                    checked={followUp}
                    onChange={(e) => setFollowUp(e.target.checked)}
                    data-testid="guest-review-follow-up"
                    className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-action"
                  />
                  <span>{REPORT_CHECKOUT_CONSENT_LABEL}</span>
                </label>
              ) : null}

              {payg ? (
                <p className="rounded-lg border border-line-subtle bg-surface px-3 py-2 text-xs leading-relaxed text-secondary" data-testid="guest-review-refund">
                  {copy.refund}
                </p>
              ) : null}

              <p className="text-xs text-secondary">{payg ? copy.footnote : "Not financial advice. GST tax invoice included."}</p>
            </div>
          </div>

          {/* Sticky footer: the price and the one explicit Pay button (G25-D). */}
          <div className="shrink-0 border-t border-line-subtle bg-surface-raised px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-6" data-testid="guest-review-footer">
            <div role="alert" aria-live="polite" className={errorMsg || unsupportedFile ? "mb-2" : ""}>
              {errorMsg ? <p className="text-sm text-bear">{errorMsg}</p> : null}
              {!errorMsg && unsupportedFile ? (
                <p className="text-sm text-bear" data-testid="guest-unsupported-file">
                  {locale === "vi"
                    ? "Báo cáo trả phí nhận file PDF hoặc DOCX. Hãy xuất pitch deck sang PDF, hoặc quay lại và mô tả doanh nghiệp của bạn."
                    : "The paid report accepts a PDF or DOCX file. Export your deck as a PDF, or go back and describe your business instead."}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-3">
              {payg ? (
                <p className="shrink-0 leading-tight" data-testid="guest-review-footer-price">
                  <span className="block font-mono text-base font-semibold tabular-nums text-primary">{chosen ? chosen.priceLabel : "…"}</span>
                  <span className="block text-[11px] text-secondary">{copy.priceSuffix}</span>
                </p>
              ) : null}
              <button
                type="submit"
                disabled={submitting || priceLoading || !sellable}
                data-testid="guest-paid-submit"
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-action px-4 py-2.5 text-sm font-semibold text-on-action transition-colors hover:bg-action-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-action focus-visible:ring-offset-2 disabled:opacity-60"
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
            </div>
            {/* No delivery / terms checkbox: paying is the agreement (G37 UI review). */}
            <p className="mt-2 text-center text-xs text-secondary" data-testid="guest-review-terms">
              {termsBefore}
              <a href={TERMS_REFUNDS_HREF} target="_blank" rel="noopener" className="font-medium text-action underline underline-offset-2">
                {copy.termsLink}
              </a>
              {termsAfter}
            </p>
          </div>
        </form>
      </div>
    </div>
  );
}

export default GuestPaidCheckout;
