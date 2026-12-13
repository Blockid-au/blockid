// The free-allowance copy, resolved once on the server and handed to the
// /analyze client components as a plain object (G25-C, 2026-09-21).
//
// The catalogue (`lib/i18n/messages/{en,vi}.json`, `free_report.*`) holds the
// words; this module fills the tokens that are constants — the allowance
// count, the price label (from lane A's SKU constant, never a literal), the
// per-network limit — so no component and no catalogue line ever carries a
// number that could drift. Pure and isomorphic.

import type { Messages } from "@/lib/i18n/t";
import { t } from "@/lib/i18n/t";
import { trustReportPriceLabelLong } from "@/lib/pricing/trust-report-price";
import { withGst } from "@/lib/plans-v2";
import { PAYG_OFF_VIEW, type PaygView } from "@/lib/pricing/payg-copy";
import { DATA_PRINCIPLE_SENTENCE } from "@/lib/valuation-certificate/types";
import { FULL_REPORT_PRODUCT_NAME } from "@/lib/pricing/full-report-offer";
import { FREE_REPORTS_PER_EMAIL, FREE_REPORTS_PER_IP_PER_DAY } from "./free-grants-rules";

export interface FreeReportCopy {
  email: {
    heading: string;
    body: string;
    label: string;
    placeholder: string;
    cta: string;
    /** G37 UI review — "Full Business Report: A$9.99 inc. GST, one-off" on the e-mail step (paid copy only). */
    priceLine?: string;
    consent: string;
    /** The approved data-principle sentence, verbatim. */
    principle: string;
    edit: string;
    errors: { required: string; invalid: string; disposable: string };
  };
  status: {
    /** `{n}` and `{email}` are filled by the component (the run's own numbers). */
    sending: string;
    queued: string;
    remainingOne: string;
    remainingNone: string;
  };
  pay: {
    heading: string;
    body: string;
    cta: string;
    accountHint: string;
    signupCta: string;
    edit: string;
    creditsQuote: string;
    creditsShort: string;
    creditsCta: string;
    creditsError: string;
    topupCta: string;
    recheckCta: string;
    /** G37: "Pay {price} by card" — the signed-in card path next to credits. */
    cardCta: string;
  };
  ipLimit: string;
  /** The line under the /analyze input box. */
  intakeBanner: string;
  /** G37: false when free reports are off — every e-mail / pay line then sells the paid report. */
  freeAvailable: boolean;
}

function fill(text: string, tokens: Record<string, string | number>): string {
  return text.replace(/\{([a-zA-Z0-9]+)\}/g, (whole, key: string) => (key in tokens ? String(tokens[key]) : whole));
}

/**
 * `view` — G35 P5 Pricing v5 switch (server-read). OFF (default) = the legacy
 * one-off price; ON = the Full PAYG report price (D26: the paid guest report
 * defaults to Full), e.g. "A$49 inc. GST".
 */
export function freeReportCopy(
  m: Messages,
  locale: "en" | "vi" = "en",
  view: Pick<PaygView, "enabled" | "full"> = PAYG_OFF_VIEW,
  opts: { freeAvailable?: boolean } = {},
): FreeReportCopy {
  const count = FREE_REPORTS_PER_EMAIL;
  const price = view.enabled ? withGst(view.full) : trustReportPriceLabelLong();
  const k = (key: string) => t(m, key);
  // G37 D31: with free reports off (FREE_REPORTS_DAILY_CAP 0 — the default)
  // nothing on /analyze may promise a free report: the e-mail step, the pay
  // panel and the intake banner all sell the paid report at its price.
  const freeAvailable = opts.freeAvailable ?? true;
  const product = view.enabled ? FULL_REPORT_PRODUCT_NAME : "Trusted Business Report";
  const paid = (key: string) => fill(k(`free_report.paid.${key}`), { product, price });
  const base = freeReportCopyBase(k, locale, count, price);
  if (freeAvailable) return base;
  return {
    ...base,
    email: { ...base.email, body: paid("email_body"), cta: paid("email_cta"), priceLine: paid("email_price") },
    pay: { ...base.pay, heading: paid("heading"), body: paid("body"), cta: paid("cta") },
    intakeBanner: paid("intake_banner"),
    freeAvailable: false,
  };
}

function freeReportCopyBase(k: (key: string) => string, locale: "en" | "vi", count: number, price: string): FreeReportCopy {
  return {
    email: {
      heading: k("free_report.email.heading"),
      body: fill(k("free_report.email.body"), { count }),
      label: k("free_report.email.label"),
      placeholder: k("free_report.email.placeholder"),
      cta: k("free_report.email.cta"),
      consent: k("free_report.email.consent"),
      // EN: the constant itself (the catalogue line is pinned equal by the
      // parity test); VI: the approved translation from the catalogue.
      principle: locale === "en" ? DATA_PRINCIPLE_SENTENCE : k("free_report.email.principle"),
      edit: k("free_report.email.edit"),
      errors: {
        required: k("free_report.email.error.required"),
        invalid: k("free_report.email.error.invalid"),
        disposable: k("free_report.email.error.disposable"),
      },
    },
    status: {
      sending: fill(k("free_report.status.sending"), { count }),
      queued: k("free_report.status.queued"),
      remainingOne: k("free_report.status.remaining_one"),
      remainingNone: k("free_report.status.remaining_none"),
    },
    pay: {
      heading: fill(k("free_report.pay.heading"), { count: locale === "en" ? "two" : count }),
      body: fill(k("free_report.pay.body"), { price }),
      cta: k("free_report.pay.cta"),
      accountHint: k("free_report.pay.account_hint"),
      signupCta: k("free_report.pay.signup_cta"),
      edit: k("free_report.pay.edit"),
      creditsQuote: k("free_report.pay.credits_quote"),
      creditsShort: k("free_report.pay.credits_short"),
      creditsCta: k("free_report.pay.credits_cta"),
      creditsError: k("free_report.pay.credits_error"),
      topupCta: k("free_report.pay.topup_cta"),
      recheckCta: k("free_report.pay.recheck_cta"),
      // The button carries the bare amount ("Pay A$9.99 by card"); GST is on the quote line.
      cardCta: fill(k("free_report.pay.card_cta"), { price: price.replace(/ inc\. GST$/, "") }),
    },
    ipLimit: fill(k("free_report.ip_limit"), { limit: FREE_REPORTS_PER_IP_PER_DAY }),
    intakeBanner: k("free_report.intake_banner"),
    freeAvailable: true,
  };
}

/** Fill the run-specific tokens of a status line. */
export function fillStatusLine(template: string, tokens: { n?: number | null; email?: string | null }): string {
  return fill(template, { n: tokens.n ?? "", email: tokens.email ?? "your inbox" });
}
