/**
 * /contact/keep-posted — G37 F2-1, the contact form's double opt-in.
 *
 * The confirmation e-mail links here with a signed, expiring token. The page
 * does NOT record anything on load (mail scanners prefetch links): it shows
 * one "Yes, keep me posted" button, a plain same-origin form POST to
 * /api/lead/confirm (works without JavaScript; CSP form-action 'self'), which
 * records the consent and sends the browser back here with `?status=`.
 */

import type { Metadata } from "next";
import { MarketingShell } from "@/components/marketing/marketing-shell";
import { FOCUS_RING, MOTION, PageHero, Section } from "@/components/marketing/template";
import { FOLLOW_UP_CONSENT_LABEL } from "@/lib/email/marketing-consent-copy";
import { verifyContactConsentToken } from "@/lib/leads/contact-consent-token";

export const metadata: Metadata = {
  title: "Keep me posted — BlockID",
  description: "Confirm that BlockID may keep you posted after your contact request.",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const CARD = "rounded-xl border border-line-subtle bg-surface p-6 shadow-1";
const BUTTON = `inline-flex min-h-11 items-center rounded-lg bg-action px-5 text-sm font-semibold text-on-action hover:bg-action-hover cursor-pointer ${MOTION} ${FOCUS_RING}`;

const STATUS_COPY: Record<string, { title: string; body: string }> = {
  done: {
    title: "Thanks — you're on the list",
    body: "We will keep you posted about what you picked on the form. Every e-mail has an unsubscribe link, and you can stop any time.",
  },
  expired: {
    title: "This link has expired",
    body: "Nothing was recorded. If you still want updates, send the contact form again and tick the box.",
  },
  used: {
    title: "This link was already used",
    body: "Nothing changed. If you confirmed earlier, you are already on the list.",
  },
  invalid: {
    title: "This link is not valid",
    body: "Nothing was recorded. Please use the button in the most recent e-mail from BlockID.",
  },
  error: {
    title: "We could not record that just now",
    body: "Nothing was recorded. Please try the button in the e-mail again in a few minutes.",
  },
};

export default async function KeepPostedPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" && params.status in STATUS_COPY ? params.status : null;
  const token = typeof params.token === "string" ? params.token : null;
  const verdict = token ? verifyContactConsentToken(token) : null;
  const shown = status
    ? STATUS_COPY[status]
    : !token || !verdict || !verdict.ok
      ? STATUS_COPY[verdict && !verdict.ok && verdict.reason === "expired" ? "expired" : "invalid"]
      : null;

  return (
    <MarketingShell>
      <PageHero eyebrow="Contact" title={shown ? shown.title : "Keep you posted?"} align="start" />
      <Section id="keep-posted" ariaLabel="Confirm follow-up e-mails" tone="sunken">
        <div className={`${CARD} max-w-xl`} data-testid="keep-posted">
          {shown ? (
            <p className="text-sm leading-relaxed text-secondary" role="status">
              {shown.body}
            </p>
          ) : (
            <form method="post" action="/api/lead/confirm" className="space-y-4">
              <p className="text-sm leading-relaxed text-secondary">
                Your contact request asked us to keep you posted. Press the button to confirm — this is the only step,
                and nothing is recorded until you do.
              </p>
              <p className="rounded-lg border border-line-subtle bg-surface-sunken p-3 text-xs leading-relaxed text-secondary">
                {FOLLOW_UP_CONSENT_LABEL}
              </p>
              <input type="hidden" name="token" value={token ?? ""} />
              <button type="submit" className={BUTTON} data-testid="keep-posted-confirm">
                Yes, keep me posted
              </button>
              <p className="text-xs text-muted">Not you, or changed your mind? Close this page — nothing else will be sent.</p>
            </form>
          )}
        </div>
      </Section>
    </MarketingShell>
  );
}
