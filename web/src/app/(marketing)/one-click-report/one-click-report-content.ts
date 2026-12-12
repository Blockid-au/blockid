/**
 * /one-click-report copy (G17 P2-A moved it out of page.tsx). The price is
 * the guest Trusted Business Report SKU; this page is one of the places a
 * price may appear because it IS the checkout landing (the price is the
 * offer). React-free.
 *
 * Pricing v5 P5 (D26) / G37 D31–D33: with `platform_config.payg_enabled`
 * on, the page is the guest entry for the ONE product on sale — the Full
 * Business Report (e-mail required, review dialog before pay, claimable
 * into an account later); Snapshot / Verified are not offered here. Every
 * builder takes the PaygView; the `ONE_CLICK_*` constants are the flag-OFF
 * copy (today's page). Amounts are read from the view, never typed.
 */

import { PAYG_OFF_VIEW, type PaygView } from "@/lib/pricing/payg-copy";
import { FULL_REPORT_PAGES, FULL_REPORT_PRODUCT_NAME, FULL_REPORT_WAIT_MINUTES, fullReportContents } from "@/lib/pricing/full-report-offer";

export type OneClickIcon = "upload" | "credit-card" | "mail";

export interface OneClickStep {
  icon: OneClickIcon;
  title: string;
  body: string;
}

export function oneClickSteps(view: PaygView): readonly OneClickStep[] {
  return [
    {
      icon: "upload",
      title: "Choose pitch or URL",
      body: "Upload a PDF or DOCX pitch deck (up to 10 MB), or paste your website URL. Both feed the same analysis pipeline.",
    },
    view.enabled
      ? {
          icon: "credit-card",
          title: "Review your order",
          body: `${FULL_REPORT_PRODUCT_NAME}, ${view.full} inc. GST, one-off. You review what is inside, the estimated length and wait before secure checkout via Stripe, and an ATO tax invoice is emailed automatically.`,
        }
      : {
          icon: "credit-card",
          title: `Pay ${view.reportEntry}`,
          body: "Secure checkout via Stripe. The price is GST-inclusive, and an ATO tax invoice is emailed automatically.",
        },
    {
      icon: "mail",
      title: "Report emailed",
      body: view.enabled
        ? `Usually ready in about ${FULL_REPORT_WAIT_MINUTES.typical} minutes (at most ${FULL_REPORT_WAIT_MINUTES.max}) — watch it being written, then get the PDF by e-mail. Create an account later with the same e-mail to keep it.`
        : "Your full SVI investor brief arrives in ~2 minutes. Score, dimensions, valuation range, action list.",
    },
  ];
}

export const ONE_CLICK_STEPS: readonly OneClickStep[] = oneClickSteps(PAYG_OFF_VIEW);

export const ONE_CLICK_DELIVERABLES: readonly string[] = [
  "SVI investor-ready score with confidence band",
  "8-dimension scorecard (FTV, MPC, PTD, TRE, CGH, IRI, LCO, SVM)",
  "Valuation range (low / mid / high) with method rationale",
  "Prioritised action list — the fastest score-lifting moves",
  "Comparable Australian exits pattern (anonymised)",
];

/** Flag ON (G37 D33): what the Full Business Report contains — the review step's list. */
export function oneClickDeliverables(view: PaygView): readonly string[] {
  if (!view.enabled) return ONE_CLICK_DELIVERABLES;
  return fullReportContents("en");
}

export const ONE_CLICK_TRUST: readonly string[] = [
  "GST tax invoice",
  "Emailed in ~2 min",
  "No signup required",
];

/** Flag ON (G37): the trust strip names the real wait, not the legacy "~2 min". */
export function oneClickTrust(view: PaygView): readonly string[] {
  if (!view.enabled) return ONE_CLICK_TRUST;
  return ["GST tax invoice", `Usually ready in about ${FULL_REPORT_WAIT_MINUTES.typical} min`, "Automatic refund if it cannot be produced", "No signup required"];
}

export interface OneClickFaqCopy {
  refundQ: string;
  /** Plain text of the refund answer (FAQ JSON-LD). */
  refundText: string;
  rest: readonly { q: string; a: string }[];
}

const DATA_FAQ = [
  {
    q: "How is my data used?",
    // T0275 (2026-09-10): founder-approved data principle, verbatim. Says
    // nothing about model training either way.
    a: "Your data belongs to your startup. We store it so every report builds on your own evidence and the AI reasons on your case. Founder-consented access tiers control who sees what. Your inputs are stored in Australia, never sold, and never shown to other users; you can request full deletion at any time. See /legal/privacy for the AI providers that may process a request.",
  },
  {
    q: "Do you keep my pitch deck?",
    a: "Only for as long as we need to generate your report — typically under an hour. After analysis, the raw upload is deleted. The generated PDF report is retained so we can re-send it if you lose the email.",
  },
] as const;

/**
 * FAQ answers that are plain strings. The refund answer carries a support
 * e-mail (ObfuscatedEmail) and is composed in page.tsx; its plain text lives
 * here for the FAQ JSON-LD. Flag ON follows Terms v2.2 (refund in full when
 * the report does not arrive or the analysis clearly failed).
 */
export function oneClickFaq(view: PaygView): OneClickFaqCopy {
  if (!view.enabled) {
    return {
      refundQ: "What if I need my money back?",
      refundText: `If your report doesn't arrive or the analysis clearly failed, email admin@blockid.au and we'll refund the ${view.reportEntry} in full — no questions. It's a low-stakes trial for both of us.`,
      rest: [
        ...DATA_FAQ,
        {
          q: "Can I upgrade to a subscription?",
          a: `Yes. After your Trusted Business Report, create a free BlockID account to save it, track your SVI over time, and unlock deeper analysis (comparables, evidence vault, per-investor share links). No upgrade pressure — the ${view.reportEntry} report is complete on its own.`,
        },
      ],
    };
  }
  return {
    refundQ: "What if I need my money back?",
    refundText:
      "If we can't generate your report, you are refunded automatically — nothing to ask for. Once it is delivered it is non-refundable, except where the Australian Consumer Law requires. Questions: email admin@blockid.au.",
    rest: [
      {
        q: "What is in the Full Business Report?",
        a: `All 16 sections for ${view.full}, one-off inc. GST: your Startup Value Index across 8 dimensions, a valuation as at today, a risk matrix, a competitor comparison, KPI targets for 30/60/90 days and a 90-day action plan. It runs to ${FULL_REPORT_PAGES.min}–${FULL_REPORT_PAGES.max} pages depending on how much you give us — a pitch deck or website makes it deeper.`,
      },
      {
        q: "How long does it take?",
        a: `Usually about ${FULL_REPORT_WAIT_MINUTES.typical} minutes, at most ${FULL_REPORT_WAIT_MINUTES.max}. You can watch each stage being written, and the PDF arrives by e-mail when it is done.`,
      },
      ...DATA_FAQ,
      {
        q: "Can I keep the report in an account later?",
        a: "Yes. Create a free BlockID account with the same email and the report is yours to keep, re-run and share. No upgrade pressure — a single report is complete on its own.",
      },
    ],
  };
}

export const ONE_CLICK_FAQ = oneClickFaq(PAYG_OFF_VIEW);

/** Page copy that names the price (hero sub, closing lede, metadata). */
export function oneClickPageCopy(view: PaygView): {
  heroSub: string;
  ctaLede: string;
  metaTitle: string;
  metaDescription: string;
} {
  if (!view.enabled) {
    return {
      heroSub: `Upload your pitch deck or paste your website. Get the full Trusted Business Report — your Startup Value Index score across 8 dimensions and an AUD valuation range — in your inbox. No signup. ${view.reportEntry} inc. GST`,
      ctaLede: `${view.reportEntry} GST-inclusive, with an ATO tax invoice. Emailed in ~2 minutes. No signup.`,
      metaTitle: `Trusted Business Report — ${view.reportEntry}, no signup`,
      metaDescription:
        "How investors see your startup: upload a pitch or paste a URL and get the full Trusted Business Report — SVI score and AUD valuation range — by e-mail in minutes.",
    };
  }
  return {
    heroSub: `Upload your pitch deck or paste your website and get the ${FULL_REPORT_PRODUCT_NAME} (${view.full} inc. GST, one-off) — your Startup Value Index across 8 dimensions, valuation, risks and a 90-day plan, in about ${FULL_REPORT_WAIT_MINUTES.typical} minutes. No signup; keep it in an account later.`,
    ctaLede: `${FULL_REPORT_PRODUCT_NAME} ${view.full} inc. GST, one-off, with an ATO tax invoice. No signup — just your email.`,
    metaTitle: `${FULL_REPORT_PRODUCT_NAME} — ${view.full}, no signup`,
    metaDescription:
      "How investors see your startup: upload a pitch or paste a URL and get the Full Business Report — SVI score, valuation, risks and a 90-day plan — by e-mail.",
  };
}

/**
 * The illustrative sample card (no live figures; the caption says so). Bar
 * widths are Tailwind literals, not inline styles (CSP: no inline styles).
 */
export const ONE_CLICK_SAMPLE = {
  score: 72,
  bars: ["w-[62%]", "w-[78%]", "w-[71%]", "w-[84%]", "w-[55%]", "w-[69%]", "w-[74%]", "w-[80%]"],
  range: "A$3.2M · A$5.8M · A$9.1M",
} as const;
