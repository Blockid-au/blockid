// G37 D36 — the confirmation a person gets right after the contact / demo
// form. Transactional (T-class): it acknowledges the request they just made,
// so it still sends while customer marketing e-mail is paused (founder 25/09).
// One message per submission, no offer, no price, no /pricing link — pinned by
// the EM08 lint (email-transactional-lint.test.ts). For a demo request it
// says what happens next and links the public sample report (/tbr/demo).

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
  name: string | null;
  interest: FollowUpInterest;
  /** First 600 chars of their message, quoted back so they can check it. */
  message: string;
}

export interface RenderedConfirmation {
  subject: string;
  html: string;
  text: string;
}

/** Pure render — exported for tests. */
export function renderContactConfirmation(input: ContactConfirmationInput): RenderedConfirmation {
  const first = (input.name ?? "").trim().split(/\s+/)[0] ?? "";
  const greeting = first ? `Hi ${first},` : "Hi,";
  const isDemo = input.interest === "demo";
  const sampleUrl = `${siteUrl()}/tbr/demo`;
  const subject = isDemo ? "We got your BlockID demo request" : "We got your message — BlockID";
  const quoted = input.message.trim().slice(0, 600);
  const topicLabel = FOLLOW_UP_INTEREST_LABELS[input.interest];

  const p = (t: string) => `<p style="margin:0 0 12px 0;color:${EMAIL_THEME.inkMuted};font-size:15px;line-height:1.6;">${t}</p>`;
  const demoSteps = isDemo
    ? p("What to expect: we reply with two or three times for a 20-minute video call. On the call we walk through a real report on a startup like the ones you look at, answer your questions, and agree on next steps if it fits.") +
      p("While you wait, the sample report shows what a finished report looks like:")
    : "";

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BlockID</title></head><body style="margin:0;padding:0;background:${EMAIL_THEME.page};color:${EMAIL_THEME.ink};font-family:Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${EMAIL_THEME.page};padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="${EMAIL_CARD_STYLE}">
        <tr><td>
          <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:${EMAIL_THEME.navy};font-weight:500;">BlockID — Request received</p>
          <h1 style="margin:0 0 12px 0;font-size:22px;font-weight:600;color:${EMAIL_THEME.ink};">${isDemo ? "Thanks — your demo request is in" : "Thanks — we got your message"}</h1>
          ${p(esc(greeting))}
          ${p(`We received your request (${esc(topicLabel.toLowerCase())}). A person on the BlockID team will reply within 1 business day (Sydney time).`)}
          ${demoSteps}
          ${isDemo ? `<p style="margin:16px 0 20px;text-align:center;"><a href="${esc(sampleUrl)}" style="${EMAIL_BUTTON_STYLE}">Open the sample report</a></p>` : ""}
          ${quoted ? `<p style="margin:16px 0 6px 0;color:${EMAIL_THEME.inkTertiary};font-size:12px;">Your message</p><div style="background:${EMAIL_THEME.sunken};border:1px solid ${EMAIL_THEME.border};border-radius:8px;padding:12px;color:${EMAIL_THEME.inkMuted};font-size:14px;line-height:1.5;white-space:pre-wrap;">${esc(quoted)}</div>` : ""}
          ${p("You can reply to this e-mail to add anything.")}
        </td></tr>
      </table>
      <p style="margin:16px 0 0;color:${EMAIL_THEME.inkTertiary};font-size:12px;line-height:1.5;">You are getting this one message because this address was entered on the contact form at blockid.au. If that was not you, ignore it — nothing else will be sent.<br>${esc(sellerOfRecordLine())}</p>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    greeting,
    "",
    `We received your request (${topicLabel.toLowerCase()}). A person on the BlockID team will reply within 1 business day (Sydney time).`,
    ...(isDemo
      ? [
          "",
          "What to expect: we reply with two or three times for a 20-minute video call. On the call we walk through a real report, answer your questions, and agree on next steps if it fits.",
          "",
          `Sample report: ${sampleUrl}`,
        ]
      : []),
    ...(quoted ? ["", "Your message:", quoted] : []),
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
