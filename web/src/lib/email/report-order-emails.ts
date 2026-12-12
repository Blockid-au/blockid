// report-order-emails — the Pricing v5 order lifecycle e-mails (G35 P3,
// plan §1.5 G4 / §6.4.7).
//
// Report-delivery class (T): these complete something the buyer paid for, so
// they still send while marketing e-mail is paused (founder 25/09). They are
// pinned by the EM08 transactional lint (email-transactional-lint.test.ts):
// no offers, no "upgrade" / "buy" wording, no /pricing or billing links; the
// paid confirmation is a receipt (its amount is the transaction itself).
//
//   sendReportOrderPaid      PAID       tier + what happens next
//   sendReportOrderReady     READY      link to the report
//   sendReportOrderInReview  IN_REVIEW  Verified: "within N business days",
//                                       due date in Sydney time
//   sendGuestFullReportPaid  guest Full (D26, no account): receipt + tax-
//                                       invoice line + ETA + the signed live
//                                       progress link (G37); the report itself
//                                       (page link + PDF) follows from the
//                                       ReportV2 job
//   sendGuestFullReportRefunded  G37: the report failed for good and the
//                                       payment was refunded automatically
// (reviewed / delivered for Verified is wave W4's admin flow.)

import "server-only";
import { sendEmail, type SendResult } from "@/lib/email-core";
import { complianceFooter } from "@/lib/email";
import { EMAIL_BUTTON_STYLE, EMAIL_CARD_STYLE, EMAIL_THEME } from "./theme";
import type { PaygTier } from "@/lib/pricing/v5-payg";
import { legacyReportOrderPath, reportOrderPath } from "@/lib/paywall/report-delivery";
import { LEGAL_ENTITY_ABN_LABEL, tradingAsLine } from "@/lib/site/legal-entity";
import { FULL_REPORT_PRODUCT_NAME, FULL_REPORT_WAIT_MINUTES } from "@/lib/pricing/full-report-offer";

const TIER_NAME: Record<PaygTier, string> = { snapshot: "Snapshot", full: "Full", verified: "Verified" };

/** G37: the one-off product name (lib/pricing/full-report-offer.ts FULL_REPORT_PRODUCT_NAME). */
const FULL_BUSINESS_REPORT_NAME = FULL_REPORT_PRODUCT_NAME;
const GUEST_FULL_WAIT = FULL_REPORT_WAIT_MINUTES;

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://blockid.au").replace(/\/$/, "");
}

/**
 * Where an order e-mail sends the buyer. A founder lands on the ReportV2
 * page; an EVALUATOR (`report_orders.metadata.buyer_role = "evaluator"`)
 * lands on the order-scoped view — the ReportV2 page resolves access for the
 * buyer's own default project, so an evaluator who also owns a startup would
 * see their own report there. Same target as the evaluator checkout
 * success_url (`&view=legacy`).
 */
export function orderUrl(orderId: string, evaluator = false): string {
  return `${siteUrl()}${evaluator ? legacyReportOrderPath(orderId) : reportOrderPath(orderId)}`;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function audCents(cents: number): string {
  return `A$${(cents / 100).toFixed(2)}`;
}

/** "Thursday 23 October 2026, 11:59 pm (Sydney time)". */
export function sydneyDueLabel(at: Date): string {
  const s = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
  return `${s} (Sydney time)`;
}

function card(eyebrow: string, heading: string, bodyHtml: string, cta: { href: string; label: string } | null, footerHtml: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BlockID</title></head><body style="margin:0;padding:0;background:${EMAIL_THEME.page};color:${EMAIL_THEME.ink};font-family:Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${EMAIL_THEME.page};padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="${EMAIL_CARD_STYLE}">
        <tr><td>
          <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:${EMAIL_THEME.navy};font-weight:500;">${esc(eyebrow)}</p>
          <h1 style="margin:0 0 12px 0;font-size:22px;font-weight:600;color:${EMAIL_THEME.ink};">${esc(heading)}</h1>
          ${bodyHtml}
          ${cta ? `<p style="margin:24px 0;text-align:center;"><a href="${cta.href.replace(/&/g, "&amp;")}" style="${EMAIL_BUTTON_STYLE}">${esc(cta.label)}</a></p>` : ""}
        </td></tr>
      </table>
    </td></tr>
  </table>
  ${footerHtml}</body></html>`;
}

function para(text: string): string {
  return `<p style="margin:0 0 12px 0;color:${EMAIL_THEME.inkSubtle};font-size:15px;line-height:1.6;">${text}</p>`;
}

/** What happens after payment, per tier. Plain sentences — no offers. */
export function nextStepsText(tier: PaygTier, slaBusinessDays: number, isTierChange: boolean): string {
  if (isTierChange && tier === "full") return "Every section of your existing report is now open — no new analysis is needed.";
  if (tier === "verified") {
    return `${isTierChange ? "Your Full report is now with the BlockID team" : "We are preparing your Full report now; the BlockID team then reviews the evidence behind it"}. Your Verified report is delivered within ${slaBusinessDays} business day${slaBusinessDays === 1 ? "" : "s"} and we will e-mail you when it is ready.`;
  }
  return "We are preparing your report now — it is usually ready within an hour. We will e-mail you the link as soon as it is done.";
}

export async function sendReportOrderPaid(args: {
  to: string;
  orderId: string;
  tier: PaygTier;
  amountCents: number;
  slaBusinessDays: number;
  /** true for a D28 tier change on an existing report. */
  isTierChange?: boolean;
  /** true when the buyer is an evaluator — order-scoped link (see orderUrl). */
  evaluator?: boolean;
}): Promise<SendResult> {
  const { unsubscribeUrl, footerHtml } = await complianceFooter(args.to, { theme: "light" });
  const name = `${TIER_NAME[args.tier]} report`;
  const html = card(
    "BlockID — Payment received",
    `Thank you — your ${name} is paid`,
    para(`We received ${esc(audCents(args.amountCents))} inc. GST for your ${esc(name)}. Stripe e-mails your tax invoice separately.`) +
      para(esc(nextStepsText(args.tier, args.slaBusinessDays, args.isTierChange === true))),
    { href: orderUrl(args.orderId, args.evaluator === true), label: "Track your report" },
    footerHtml,
  );
  return sendEmail({
    to: args.to,
    subject: `Payment received — your BlockID ${name}`,
    html,
    unsubscribeUrl,
    template: "report_order_paid",
  });
}

export async function sendReportOrderReady(args: { to: string; orderId: string; tier: PaygTier; evaluator?: boolean }): Promise<SendResult> {
  const { unsubscribeUrl, footerHtml } = await complianceFooter(args.to, { theme: "light" });
  const name = `${TIER_NAME[args.tier]} report`;
  const html = card(
    "BlockID — Report ready",
    `Your ${name} is ready`,
    para(`Your ${esc(name)} is ready to read online and download as a PDF.`),
    { href: orderUrl(args.orderId, args.evaluator === true), label: "Open your report" },
    footerHtml,
  );
  return sendEmail({ to: args.to, subject: `Your BlockID ${name} is ready`, html, unsubscribeUrl, template: "report_order_ready" });
}

export async function sendReportOrderInReview(args: {
  to: string;
  orderId: string;
  dueAt: Date;
  slaBusinessDays: number;
  evaluator?: boolean;
}): Promise<SendResult> {
  const { unsubscribeUrl, footerHtml } = await complianceFooter(args.to, { theme: "light" });
  const days = args.slaBusinessDays;
  const html = card(
    "BlockID — Verified report in review",
    "Your Verified report is with our team",
    para("Your Full report has been written and the BlockID team is now reviewing the evidence behind it.") +
      para(`It will be ready within ${days} business day${days === 1 ? "" : "s"} — by <strong>${esc(sydneyDueLabel(args.dueAt))}</strong>. We will e-mail you as soon as it is delivered.`),
    { href: orderUrl(args.orderId, args.evaluator === true), label: "Track your report" },
    footerHtml,
  );
  return sendEmail({
    to: args.to,
    subject: `Your BlockID Verified report is in review — ready within ${days} business day${days === 1 ? "" : "s"}`,
    html,
    unsubscribeUrl,
    template: "report_order_in_review",
  });
}

/**
 * G35 D26 — receipt for a GUEST Full order (no account, no report_orders
 * row). The 16-section report is written by the /analyze ReportV2 job and
 * e-mailed separately with its PDF; this message confirms the payment,
 * carries the tax-invoice line the A$3 guest e-mail always carried, and
 * links the signed report page (it shows the live progress until the report
 * lands). `reportUrl` null = no link secret configured: the report e-mail
 * still arrives, so the button is simply left out.
 */
export async function sendGuestFullReportPaid(args: {
  to: string;
  guestOrderId: string;
  amountCents: number;
  reportUrl: string | null;
}): Promise<SendResult> {
  const { unsubscribeUrl, footerHtml } = await complianceFooter(args.to, { theme: "light" });
  const name = FULL_BUSINESS_REPORT_NAME;
  const html = card(
    "BlockID — Payment received",
    `Thank you — your ${name} is paid`,
    para(`We received ${esc(audCents(args.amountCents))} inc. GST for your ${esc(name)}. Stripe e-mails your tax invoice separately.`) +
      // G37 item 5: the estimated wait + the live progress link.
      para(`<strong>Estimated wait: about ${GUEST_FULL_WAIT.typical} minutes, at most ${GUEST_FULL_WAIT.max}.</strong>`) +
      para(
        args.reportUrl
          ? "We are writing your report now — all 16 sections. The link below shows its progress live and opens the report the moment it is done. We will also e-mail you the report with its PDF."
          : "We are writing your report now — all 16 sections. We will e-mail you the report with its PDF as soon as it is done.",
      ) +
      para("To keep the report in a BlockID account, sign in with this e-mail address (magic link or Google) — the report moves into the account automatically.") +
      `<p style="margin:16px 0 0 0;color:${EMAIL_THEME.inkTertiary};font-size:12px;line-height:1.5;">Tax invoice · ${esc(tradingAsLine())} · ${esc(LEGAL_ENTITY_ABN_LABEL)} · ${esc(name)} · ${esc(audCents(args.amountCents))} inc. GST · Order ${esc(args.guestOrderId.slice(0, 8))}</p>`,
    args.reportUrl ? { href: args.reportUrl, label: "Watch your report being written" } : null,
    footerHtml,
  );
  return sendEmail({
    to: args.to,
    subject: `Payment received — your ${name} is being written (about ${GUEST_FULL_WAIT.typical} minutes)`,
    html,
    unsubscribeUrl,
    template: "guest_full_report_paid",
  });
}

/**
 * G37 Lane A item 6 — the paid Full report could not be generated after
 * every attempt, so the payment was refunded automatically. Transactional
 * (it completes the purchase): no offer, no price ladder, no links to
 * /pricing — just what happened, the amount, and how long the bank takes.
 */
export async function sendGuestFullReportRefunded(args: {
  to: string;
  guestOrderId: string;
  amountCents: number;
}): Promise<SendResult> {
  const { unsubscribeUrl, footerHtml } = await complianceFooter(args.to, { theme: "light" });
  const html = card(
    "BlockID — Refund issued",
    "We could not finish your report — you have been refunded",
    para(`Your ${esc(FULL_BUSINESS_REPORT_NAME)} could not be generated after several attempts, so we have refunded the full ${esc(audCents(args.amountCents))} (inc. GST) to your original payment method.`) +
      para("Refunds usually reach your account within 5 to 10 business days, depending on your bank. You do not need to do anything.") +
      para("We are sorry about this. If you would like to know what went wrong, reply to this e-mail or write to support@blockid.au and quote your order number.") +
      `<p style="margin:16px 0 0 0;color:${EMAIL_THEME.inkTertiary};font-size:12px;line-height:1.5;">Refund · ${esc(tradingAsLine())} · ${esc(LEGAL_ENTITY_ABN_LABEL)} · ${esc(FULL_BUSINESS_REPORT_NAME)} · ${esc(audCents(args.amountCents))} inc. GST · Order ${esc(args.guestOrderId.slice(0, 8))}</p>`,
    null,
    footerHtml,
  );
  return sendEmail({
    to: args.to,
    subject: `Refund issued — your BlockID ${FULL_BUSINESS_REPORT_NAME} could not be generated`,
    html,
    unsubscribeUrl,
    template: "guest_full_report_refunded",
  });
}
