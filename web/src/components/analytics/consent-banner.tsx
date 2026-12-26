"use client";

// GA4 consent-mode v2 banner. Renders only after mount (so SSR/CSR match),
// only if consent has not been recorded, and never inside authenticated
// workspace surfaces where a modal is more appropriate.
//
// Wired from app/layout.tsx. The gtag() consent-default call happens in
// the layout head BEFORE gtag.js loads; this component only fires the
// consent-update after the user makes a choice.

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { Cookie } from "lucide-react";
import { answerRecognition, denyConsent, grantConsent, hasResponded, needsRecognitionAnswer } from "@/lib/analytics/consent";
import { FLOATING_SLOT, FloatingSlot } from "@/components/ui/floating-stack";

const HIDDEN_PREFIXES = ["/dashboard", "/workspace", "/admin", "/portal"];

function shouldShowOnRoute(pathname: string | null): boolean {
  if (!pathname) return false;
  for (const prefix of HIDDEN_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return false;
  }
  return true;
}

/** Tailwind's `sm` breakpoint — below it the banner is nearly half the screen. */
const PHONE_QUERY = "(max-width: 639px)";

/**
 * G42-E — on a phone the unanswered banner covered 306 of 667 px and, with
 * it, the primary button of every landing page. Nothing optional is set until
 * it is answered (consent defaults to denied), so there it waits until the
 * visitor has scrolled half a screen and is not typing. The Cookie prefs pill
 * opens it at any time. Pure; exported for tests.
 */
export function shouldRevealOnScroll(s: { scrollY: number; viewportHeight: number; typing: boolean }): boolean {
  return !s.typing && s.scrollY >= s.viewportHeight / 2;
}

function isTyping(): boolean {
  return /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
}

export function ConsentBanner() {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mounted flag flipped after hydration so the server render stays deterministic
    setMounted(true);
    if (hasResponded()) void needsRecognitionAnswer().then((ask) => ask && setAsking(true));
  }, []);

  // Re-armed per page: an unanswered banner must not follow a phone visitor
  // onto the next page's form either.
  useEffect(() => {
    if (hasResponded()) return;
    if (!window.matchMedia(PHONE_QUERY).matches) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- consent and viewport are only known in the browser
      setVisible(true);
      return;
    }
    setVisible(false);
    const onScroll = () => {
      if (hasResponded()) return window.removeEventListener("scroll", onScroll);
      if (!shouldRevealOnScroll({ scrollY: window.scrollY, viewportHeight: window.innerHeight, typing: isTyping() })) return;
      window.removeEventListener("scroll", onScroll);
      setVisible(true);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [pathname]);

  if (!mounted || !shouldShowOnRoute(pathname)) return null;

  const accept = () => {
    grantConsent();
    setVisible(false);
    setAsking(false);
  };
  const reject = () => {
    denyConsent();
    setVisible(false);
    setAsking(false);
  };
  const answer = (allowed: boolean) => {
    answerRecognition(allowed);
    setAsking(false);
  };

  // Accepted before the banner mentioned being recognised: one question about
  // that alone (G42). Google analytics stays as they left it either way.
  if (asking && !visible) {
    return (
      <div role="dialog" aria-label="Recognise this browser" aria-live="polite" className="consent-banner fixed inset-x-0 bottom-0 z-[80] px-4 pb-4 sm:px-6 sm:pb-6">
        <div className="mx-auto flex max-w-4xl flex-col gap-4 rounded-2xl border border-line bg-surface p-4 shadow-2xl sm:flex-row sm:items-center sm:gap-6 sm:p-5">
          <div className="flex-1 text-sm leading-6 text-secondary">
            <p className="font-semibold text-primary">May we recognise this browser when you return?</p>
            <p className="mt-1">
              A cookie would do this for up to 13 months and link your visits to your account or email. Your analytics choice stays as it is either way.{" "}
              <Link href="/legal/privacy#cookies" prefetch={false} className="underline underline-offset-2 hover:text-action">
                Learn more
              </Link>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <button
              type="button"
              onClick={() => answer(false)}
              className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-xs font-medium text-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy"
            >
              No, thanks
            </button>
            <button
              type="button"
              onClick={() => answer(true)}
              className="inline-flex min-h-11 items-center rounded-lg bg-action px-4 text-xs font-semibold text-on-action shadow-sm transition hover:bg-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy focus-visible:ring-offset-2"
            >
              Yes, recognise it
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Always render the small "Cookie prefs" pill on public routes so users
  // can revoke or re-open the banner at any time (OAIC APP 6 — revocable
  // consent). The full banner only shows while `visible` is true. The pill
  // lives in the shared bottom-right FloatingStack (G29-C) so it never
  // overlaps the feedback FAB or a page's primary CTA at 375 px.
  if (!visible) {
    return (
      <FloatingSlot order={FLOATING_SLOT.cookiePrefs} testId="cookie-prefs-slot">
        <button
          type="button"
          onClick={() => setVisible(true)}
          aria-label="Open cookie preferences"
          data-testid="cookie-prefs-pill"
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-line bg-surface/90 text-xs sm:px-3 font-medium text-primary shadow-md backdrop-blur hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy"
        >
          {/* An icon on phones (G42): the full label covered text at the foot of the screen. */}
          <Cookie className="size-5 sm:hidden" aria-hidden />
          <span className="hidden sm:inline">Cookie prefs</span>
        </button>
      </FloatingSlot>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="Analytics consent"
      aria-live="polite"
      // `consent-banner`: globals.css hides it while an aria-modal dialog is
      // open — at z-80 it covered the review dialog's sticky Pay button
      // (G37 qa:live 34-k). It comes back as soon as the dialog closes.
      className="consent-banner fixed inset-x-0 bottom-0 z-[80] px-4 pb-4 sm:px-6 sm:pb-3"
    >
      <div className="mx-auto max-w-6xl rounded-2xl border border-brand-900/10 bg-white/95 p-3 shadow-2xl backdrop-blur dark:border-white/10 dark:bg-brand-900/90 sm:px-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-6">
          <div className="flex-1 text-xs leading-[1.125rem] text-brand-900/90 dark:text-ink-100">
            <p className="font-semibold">We use analytics to improve BlockID.</p>
            <p className="mt-0.5 text-brand-900/75 dark:text-ink-200">
              Optional analytics cookies stay off until you agree. We count visits ourselves without them; Google may receive measurement signals without cookies. From 17 January 2027 at the earliest, accepting also lets a cookie recognise this browser when you return and link it to your account or email.{" "}
              <Link href="/legal/privacy#cookies" className="underline underline-offset-2 hover:text-action">
                Learn more
              </Link>
              .
            </p>
            {showPrefs && (
              <ul className="mt-3 space-y-1 text-xs text-brand-900/70 dark:text-ink-300">
                <li>Analytics storage — page views, feature usage, conversion funnels and, from 17 January 2027 at the earliest, a 13-month cookie that recognises this browser</li>
                <li>Ad storage — off by default; only used for paid-campaign attribution</li>
                <li>You can change this at any time with the Cookie prefs button</li>
              </ul>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <button
              type="button"
              onClick={() => setShowPrefs((v) => !v)}
              className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-xs font-medium text-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy"
            >
              {showPrefs ? "Hide details" : "Customize"}
            </button>
            <button
              type="button"
              onClick={reject}
              className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-xs font-medium text-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy"
            >
              Reject
            </button>
            <button
              type="button"
              onClick={accept}
              className="inline-flex min-h-11 items-center rounded-lg bg-action px-4 text-xs font-semibold text-on-action shadow-sm transition hover:bg-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy focus-visible:ring-offset-2"
            >
              Accept
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ConsentBanner;
