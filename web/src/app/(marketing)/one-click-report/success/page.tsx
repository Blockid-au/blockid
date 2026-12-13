/**
 * /one-click-report/success — post-checkout confirmation page.
 *
 * Stripe redirects here after a successful A$3 guest checkout, appending
 * `?session_id=<checkout_session_id>`. We deliberately do NOT block on that
 * value — the Stripe webhook is the source of truth for report generation,
 * and this page's job is simply to reassure the visitor that (a) payment was
 * received and (b) the email is on its way. Aligns with the "one-click →
 * close tab" UX.
 *
 * G17 P2-A: on the unicorn template (PageHero → CtaBand) inside
 * MarketingShell; noindex.
 *
 * G37 Lane A item 5: create-order's success URL is
 * `?order=<guest order id>&session_id=<cs_…>`. When both are present (and
 * payg_enabled is on) the page mounts <GuestOrderProgress>, which polls the
 * order status with the session id; the status route verifies it against the
 * order row server-side and hands back the signed `/analyze/<id>?t=` link,
 * so the buyer moves straight onto the live stage timeline with its ETA.
 * Without both params the page stays the static reassurance it always was.
 *
 * G37 F1-3: the pair is a capability (it unlocks the signed report link), so
 * <GuestOrderLive> moves it into sessionStorage and `history.replaceState`s
 * the address bar to the bare path after mount; a reload (no params) picks
 * the order back up from sessionStorage. The GA4 bootstrap strips both from
 * page_location before the first hit (lib/security/inline-scripts.ts).
 *
 * G37 UI review: with NO params at all (a direct visit, a bookmark, or the
 * reload after F1-3 stripped them) nothing proves a payment, so the page does
 * not say "Payment received" — it shows a neutral "Looking for your order?"
 * state (the live progress still appears below if this tab holds an order).
 * Stripe always returns `session_id`, so a real redirect keeps the receipt
 * wording. Support is the one address in lib/site/legal-entity.
 */
import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo/page-meta";
import { MarketingShell } from "@/components/marketing/marketing-shell";
import { CtaBand, PageHero } from "@/components/marketing/template";
import { PageTracker } from "@/components/analytics/page-tracker";
import { ObfuscatedEmail } from "@/components/marketing/obfuscated-email";
import { isPaygEnabled } from "@/lib/pricing/payg-view.server";
import { GuestOrderLive } from "@/components/marketing/guest-order-live";
import { FULL_REPORT_WAIT_MINUTES } from "@/lib/pricing/full-report-offer";
import { CHECKOUT_SESSION_RE } from "@/lib/guest-analysis/session-binding";
import { LEGAL_ENTITY } from "@/lib/site/legal-entity";
import { successPageState } from "./success-state";

/** The one support address (lib/site/legal-entity), split for <ObfuscatedEmail>. */
const [SUPPORT_USER, SUPPORT_DOMAIN] = LEGAL_ENTITY.supportEmail.split("@") as [string, string];

const ORDER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(v: string | string[] | undefined): string | null {
  return typeof v === "string" ? v : null;
}

export const metadata: Metadata = pageMetadata({
  title: "Payment received — report on the way",
  description:
    "Your BlockID report is being written and will arrive by e-mail. Check your spam folder or email support if it does not.",
  path: "/one-click-report/success",
  index: false,
});

export default async function OneClickSuccessPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Pricing v5 P5 (D26): a guest Full can be claimed into an account later
  // with the same e-mail — the closing band says so when payg_enabled is on;
  // OFF keeps today's copy.
  const paygOn = await isPaygEnabled();
  const sp = (await searchParams) ?? {};
  const order = one(sp.order);
  const session = one(sp.session_id);
  const live = paygOn && order && ORDER_RE.test(order) && session && CHECKOUT_SESSION_RE.test(session) ? { order, session } : null;
  const neutral = successPageState({ order, session }) === "neutral";
  const supportLink = (
    <ObfuscatedEmail user={SUPPORT_USER} domain={SUPPORT_DOMAIN} href className="text-action underline underline-offset-2" />
  );
  if (neutral) {
    return (
      <MarketingShell>
        <PageTracker page="one_click_report_success" tool="one_click_report" />
        <PageHero
          eyebrow="Your order"
          title="Looking for your order?"
          sub={
            <>
              Your receipt e-mail links to your report and its live progress — check your inbox (and spam folder). If you
              cannot find it, e-mail {supportLink} with the address you paid with and we will help.
            </>
          }
          visual={paygOn ? <GuestOrderLive initial={null} /> : undefined}
        />
        <CtaBand
          title="Want a report on another startup?"
          sub="Describe the business, paste its website or upload a pitch deck — you see the price and review the order before anything is charged."
          primary={{ href: "/one-click-report", label: "Order a report", ctaId: "ocr_success_neutral_order" }}
          secondary={{ href: "/product", label: "How the score works" }}
        />
      </MarketingShell>
    );
  }
  return (
    <MarketingShell>
      <PageTracker page="one_click_report_success" tool="one_click_report" />
      <PageHero
        eyebrow="Payment received"
        title="Payment received. Report on the way."
        sub={
          paygOn ? (
            // G37: the one public offer is the Full Business Report (16
            // sections, written by the ReportV2 job).
            <>
              Your Full Business Report covers all 16 sections and is usually ready in{" "}
              <span className="font-semibold text-primary">
                about {FULL_REPORT_WAIT_MINUTES.typical} minutes, at most {FULL_REPORT_WAIT_MINUTES.max}
              </span>
              . {live ? "We will move you to its live progress page as soon as it starts." : "Your receipt e-mail links to its live progress."}{" "}
              The finished report is e-mailed to you as a PDF.
            </>
          ) : (
            <>
              Your report is being generated and will arrive in your inbox in{" "}
              <span className="font-semibold text-primary">1 to 3 minutes</span>. You can safely close this page.
            </>
          )
        }
        footnote={
          <>
            Trouble? Check your spam folder, or email{" "}
            {supportLink}{" "}
            and we&apos;ll re-send it.
          </>
        }
        visual={paygOn ? <GuestOrderLive initial={live} /> : undefined}
      />
      <CtaBand
        title="Meanwhile — create a free account"
        sub={
          paygOn
            ? "Sign up with the email you paid with to keep this report in your account, track your SVI over time, and upgrade it later. No credit card required."
            : "Save your report, track your SVI over time, and unlock deeper analysis. No credit card required."
        }
        primary={{ href: "/signup", label: "Create free account", ctaId: "ocr_success_signup" }}
        secondary={{ href: "/product", label: "How the score works" }}
      />
    </MarketingShell>
  );
}
