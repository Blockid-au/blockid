// G37 D36 — the confirmation a person gets right after the contact / demo
// form. Transactional (T-class): it acknowledges the request they just made,
// so it still sends while customer marketing e-mail is paused (founder 25/09).
// One message per submission, no offer, no price, no /pricing link — pinned by
// the EM08 lint (email-transactional-lint.test.ts). For a demo request it
// says what happens next and links the public sample report (/tbr/demo).
// G37 F2-1: generic copy only (the address is unverified — nothing the
// submitter typed is echoed), plus the double opt-in button when the
// "Keep me posted" box was ticked.

import "server-only";
import { sendEmail, type SendResult } from "@/lib/email-core";
import { sellerOfRecordLine } from "@/lib/site/legal-entity";
import { EMAIL_BUTTON_STYLE, EMAIL_CARD_STYLE, EMAIL_THEME } from "./theme";
import { FOLLOW_UP_INTEREST_LABELS, type FollowUpInterest } from "./marketing-consent-copy";

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://blockid.au").replace(/\/$/, "");
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export interface ContactConfirmationInput {
  interest: FollowUpInterest;
  /**
   * G37 F2-1 — the signed "Yes, keep me posted" link, present only when the
   * box was ticked. The address is unverified until this is pressed.
   */
  consentUrl?: string | null;
}

export interface RenderedConfirmation {
  subject: string;
  html: string;
  text: string;
}

/**
 * Pure render — exported for tests.
 *
 * G37 F2-1: the address typed into the form is NOT verified, so this message
 * must never relay what the submitter wrote: no name, no quoted message, no
 * free text at all — only fixed copy (what happens next, the sample report
 * for a demo request, and the optional double opt-in button). A stranger who
 * types someone else's address can make us send this one generic note, and
 * nothing more.
 */
export function renderContactConfirmation(input: ContactConfirmationInput): RenderedConfirmation {
  const isDemo = input.interest === "demo";
  const sampleUrl = `${siteUrl()}/tbr/demo`;
  const subject = isDemo ? "We got your BlockID demo request" : "We got your message — BlockID";
  const topicLabel = FOLLOW_UP_INTEREST_LABELS[input.interest];
  const consentUrl = input.consentUrl && /^https?:\/\//.test(input.consentUrl) ? input.consentUrl : null;

  const p = (t: string) => `<p style="margin:0 0 12px 0;color:${EMAIL_THEME.inkMuted};font-size:15px;line-height:1.6;">${t}</p>`;
  const demoSteps = isDemo
    ? p("What to expect: we reply with two or three times for a 20-minute video call. On the call we walk through a real report on a startup like the ones you look at, answer your questions, and agree on next steps if it fits.") +
      p("While you wait, the sample report shows what a finished report looks like:")
    : "";
  const consentBlock = consentUrl
    ? `<div style="margin:20px 0 8px;padding:14px;border:1px solid ${EMAIL_THEME.border};border-radius:8px;background:${EMAIL_THEME.sunken};">` +
      p("The form also asked us to keep you posted. We only do that once you confirm it from this inbox:") +
      `<p style="margin:8px 0 8px;text-align:center;"><a href="${esc(consentUrl)}" style="${EMAIL_BUTTON_STYLE}">Yes, keep me posted</a></p>` +
      `<p style="margin:0;color:${EMAIL_THEME.inkTertiary};font-size:12px;line-height:1.5;">Not you, or changed your mind? Ignore this — without the click we send nothing beyond the reply to the request. The link expires in 14 days.</p>` +
      `</div>`
    : "";

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BlockID</title></head><body style="margin:0;padding:0;background:${EMAIL_THEME.page};color:${EMAIL_THEME.ink};font-family:Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${EMAIL_THEME.page};padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="${EMAIL_CARD_STYLE}">
        <tr><td>
          <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:${EMAIL_THEME.navy};font-weight:500;">BlockID — Request received</p>
          <h1 style="margin:0 0 12px 0;font-size:22px;font-weight:600;color:${EMAIL_THEME.ink};">${isDemo ? "Thanks — your demo request is in" : "Thanks — we got your message"}</h1>
          ${p("Hi,")}
          ${p(`We received a request from the contact form at blockid.au (${esc(topicLabel.toLowerCase())}). A person on the BlockID team will reply within 1 business day (Sydney time).`)}
          ${demoSteps}
          ${isDemo ? `<p style="margin:16px 0 20px;text-align:center;"><a href="${esc(sampleUrl)}" style="${EMAIL_BUTTON_STYLE}">Open the sample report</a></p>` : ""}
          ${consentBlock}
          ${p("You can reply to this e-mail to add anything.")}
        </td></tr>
      </table>
      <p style="margin:16px 0 0;color:${EMAIL_THEME.inkTertiary};font-size:12px;line-height:1.5;">You are getting this one message because this address was entered on the contact form at blockid.au. If that was not you, ignore it — nothing else will be sent.<br>${esc(sellerOfRecordLine())}</p>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    "Hi,",
    "",
    `We received a request from the contact form at blockid.au (${topicLabel.toLowerCase()}). A person on the BlockID team will reply within 1 business day (Sydney time).`,
    ...(isDemo
      ? [
          "",
          "What to expect: we reply with two or three times for a 20-minute video call. On the call we walk through a real report, answer your questions, and agree on next steps if it fits.",
          "",
          `Sample report: ${sampleUrl}`,
        ]
      : []),
    ...(consentUrl
      ? [
          "",
          "The form also asked us to keep you posted. We only do that once you confirm it from this inbox:",
          `Yes, keep me posted: ${consentUrl}`,
          "Not you, or changed your mind? Ignore this — without the click we send nothing beyond the reply to the request. The link expires in 14 days.",
        ]
      : []),
    "",
    "You can reply to this e-mail to add anything.",
    "",
    "—",
    "You are getting this one message because this address was entered on the contact form at blockid.au. If that was not you, ignore it — nothing else will be sent.",
    sellerOfRecordLine(),
  ].join("\n");

  return { subject, html, text };
}

/** Send the one confirmation (T-class, template `contact_confirmation`). Never throws. */
export async function sendContactConfirmation(to: string, input: ContactConfirmationInput): Promise<SendResult> {
  try {
    const r = renderContactConfirmation(input);
    return await sendEmail({
      to,
      subject: r.subject,
      html: r.html,
      text: r.text,
      emailClass: "T",
      flow: "contact-confirmation",
      template: "contact_confirmation",
    });
  } catch (err) {
    console.error("[blockid:lead] confirmation e-mail failed", err instanceof Error ? err.message : err);
    return { ok: false, reason: "send_error", error: err };
  }
}
