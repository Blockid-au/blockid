"use client";

// FreeReportPayPanel — the quote after the two free reports (G25-C).
//
// POST /api/intake answered `free_allowance_used`: nothing ran, nothing was
// charged, and this is the quote — the price of the next report (lane A's
// SKU constant, filled server-side into the copy) and the way to pay:
//
//   * a guest with a deck or a site URL → the existing A$3 guest checkout
//     (GuestPaidCheckout, /api/guest-analysis/*), address pre-filled;
//   * a guest with a typed idea (no guest SKU) → create a free account, then
//     buy in the workspace (the unlock rail → ReportPaywallGate);
//   * a signed-in founder with enough credits → run THIS input now for the
//     quoted credits (2026-09-25; the uploaded file stays in hand). The
//     workspace unlock rail remains the fallback when the balance is short.
//
// G37 (payg_enabled): every input — deck, site or typed idea — is sellable
// as the Full Business Report, and a signed-in founder gets "Pay A$9.99 by
// card" (`onCardCheckout`, the same review dialog with the account address)
// next to the credits path.
//
// Quote first, pay second — the price is on screen before any checkout is
// created (G16 quote-then-pay; feedback_transparent_pricing).

import * as React from "react";
import Link from "next/link";
import { Receipt } from "lucide-react";

import type { FreeReportCopy } from "@/lib/reports/free-report-copy";

export interface FreeReportPayQuote {
  sku: string;
  amount_cents: number;
  label: string;
}

/** The credit price of running this input — from POST /api/intake, never computed client-side. */
export interface FreeReportCreditQuote {
  feature: string;
  cost: number;
  balance: number;
  canAfford: boolean;
}

/** Where a signed-in founder buys credits (opened in a new tab so this page keeps the upload). */
export const CREDITS_TOPUP_HREF = "/workspace/billing#credits";

function formatCreditAmount(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/**
 * G37 UI review — the price is said once. When the body line already states
 * the quote's amount ("Full Business Report — A$9.99 inc. GST, one-off …"),
 * the separate bold quote line would repeat it word for word. Pure; tested.
 */
export function quoteRepeatsBody(quoteLabel: string, body: string): boolean {
  const amount = /A\$\s?\d[\d,]*(?:\.\d+)?/.exec(quoteLabel)?.[0];
  return Boolean(amount) && body.includes(amount as string);
}

export interface FreeReportPayPanelProps {
  copy: FreeReportCopy["pay"];
  quote: FreeReportPayQuote | null;
  /** Where a signed-in founder buys (the API's `payHref`). */
  payHref: string;
  authenticated: boolean;
  /** A guest whose input has a guest SKU — the CTA opens the guest checkout instead of a link. */
  guestSellable: boolean;
  onGuestCheckout?: () => void;
  onEdit?: () => void;
  /** Signed-in only: the credit quote for this input. */
  credits?: FreeReportCreditQuote | null;
  /** Pay for this run with credits (present only when the balance covers it). */
  onPayWithCredits?: () => void;
  /** The server refused the charge — the balance moved since the quote. */
  creditsError?: boolean;
  /** Signed-in: ask the server for a fresh quote for the same input (after a top-up in another tab). */
  onRecheck?: () => void;
  /** G37 — signed-in: open the card review dialog (account address). Present only when payg_enabled. */
  onCardCheckout?: () => void;
  busy?: boolean;
  className?: string;
  /**
   * G35 P5 (D26) — when payg_enabled is ON, the quote line shown in place of
   * the legacy SKU label (e.g. "Full A$49 inc. GST"). Omitted → `quote.label`
   * (today). The quote's sku / amount are untouched.
   */
  paygQuoteLabel?: string | null;
}

export function FreeReportPayPanel({
  copy,
  quote,
  payHref,
  authenticated,
  guestSellable,
  onGuestCheckout,
  onEdit,
  credits,
  onPayWithCredits,
  creditsError = false,
  onRecheck,
  onCardCheckout,
  busy = false,
  className,
  paygQuoteLabel = null,
}: FreeReportPayPanelProps) {
  const payByCredits = authenticated && Boolean(credits?.canAfford) && Boolean(onPayWithCredits);
  const signupHref = `/auth/login?mode=register&next=${encodeURIComponent(payHref)}`;
  const cardButton = (primary: boolean) =>
    onCardCheckout ? (
      <button
        type="button"
        onClick={onCardCheckout}
        disabled={busy}
        className={
          primary
            ? "inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 py-2.5 text-sm font-semibold text-on-action transition-opacity hover:opacity-90 disabled:opacity-60"
            : "inline-flex min-h-11 items-center justify-center rounded-lg border border-line-subtle px-4 py-2.5 text-sm font-medium text-primary transition-colors hover:border-action disabled:opacity-60"
        }
        data-testid="analyze-free-report-card-cta"
      >
        {copy.cardCta}
      </button>
    ) : null;
  return (
    <section
      className={[
        "w-full rounded-2xl border border-line-subtle bg-surface-raised p-5 text-left sm:p-6",
        className ?? "",
      ]
        .join(" ")
        .trim()}
      aria-labelledby="free-report-pay-heading"
      data-testid="analyze-free-report-pay"
      data-analyze-step-panel=""
      data-sku={quote?.sku ?? undefined}
    >
      <div className="flex items-start gap-3">
        <Receipt aria-hidden strokeWidth={1.75} className="mt-0.5 h-5 w-5 shrink-0 text-action" />
        <div className="min-w-0">
          <h2 id="free-report-pay-heading" className="text-base font-semibold text-primary">
            {copy.heading}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-secondary">{copy.body}</p>
          {quote && !quoteRepeatsBody(paygQuoteLabel ?? quote.label, copy.body) && (
            <p className="mt-2 text-sm font-semibold text-primary" data-testid="analyze-free-report-quote">
              {paygQuoteLabel ?? quote.label}
            </p>
          )}
          {authenticated && <p className="mt-1 text-xs text-tertiary">{copy.accountHint}</p>}
          {authenticated && credits && (
            <p
              className="mt-2 text-sm text-primary"
              data-testid="analyze-free-report-credits"
              data-can-afford={credits.canAfford ? "1" : "0"}
            >
              {(credits.canAfford ? copy.creditsQuote : copy.creditsShort)
                .replace("{cost}", formatCreditAmount(credits.cost))
                .replace("{balance}", formatCreditAmount(credits.balance))}
            </p>
          )}
          {creditsError && (
            <p role="alert" className="mt-2 text-sm text-danger" data-testid="analyze-free-report-credits-error">
              {copy.creditsError}
            </p>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        {payByCredits ? (
          <button
              type="button"
              onClick={onPayWithCredits}
              disabled={busy}
              aria-busy={busy || undefined}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 py-2.5 text-sm font-semibold text-on-action transition-opacity hover:opacity-90 disabled:opacity-60"
              data-testid="analyze-free-report-credits-cta"
            >
            {copy.creditsCta.replace("{cost}", formatCreditAmount(credits?.cost ?? 0))}
          </button>
        ) : authenticated && onCardCheckout ? (
          // G37: no credits to cover it → card is the primary way to pay.
          cardButton(true)
        ) : authenticated ? (
          // AF03: never the workspace report page — that page shows the
          // founder's PREVIOUS report and this upload would be lost. Top up
          // in a new tab (this tab keeps the file), then re-check.
          <>
            <a
              href={CREDITS_TOPUP_HREF}
              target="_blank"
              rel="noopener"
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 py-2.5 text-sm font-semibold text-on-action transition-opacity hover:opacity-90"
              data-testid="analyze-free-report-topup-cta"
            >
              {copy.topupCta}
            </a>
            {onRecheck && (
              <button
                type="button"
                onClick={onRecheck}
                disabled={busy}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-line-subtle px-4 py-2.5 text-sm font-medium text-primary transition-colors hover:border-action disabled:opacity-60"
                data-testid="analyze-free-report-recheck"
              >
                {copy.recheckCta}
              </button>
            )}
          </>
        ) : guestSellable && onGuestCheckout ? (
          <button
            type="button"
            onClick={onGuestCheckout}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 py-2.5 text-sm font-semibold text-on-action transition-opacity hover:opacity-90"
            data-testid="analyze-free-report-pay-cta"
          >
            {copy.cta}
          </button>
        ) : (
          <Link
            href={signupHref}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 py-2.5 text-sm font-semibold text-on-action transition-opacity hover:opacity-90"
            data-testid="analyze-free-report-pay-cta"
          >
            {copy.signupCta}
          </Link>
        )}
        {payByCredits ? cardButton(false) : null}
        {authenticated && !payByCredits && onCardCheckout ? (
          <a
            href={CREDITS_TOPUP_HREF}
            target="_blank"
            rel="noopener"
            className="text-sm font-medium text-action underline-offset-2 hover:underline sm:ml-1"
            data-testid="analyze-free-report-topup-cta"
          >
            {copy.topupCta}
          </a>
        ) : null}
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            className="text-sm font-medium text-action underline-offset-2 hover:underline sm:ml-1"
            data-testid="analyze-free-report-pay-edit"
          >
            {copy.edit}
          </button>
        )}
      </div>
    </section>
  );
}

export default FreeReportPayPanel;
