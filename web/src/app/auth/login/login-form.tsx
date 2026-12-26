"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { trackEvent } from "@/lib/analytics";
import { useEarlyInput } from "@/lib/use-early-input";
import { useHydrated } from "@/lib/use-hydrated";
import { HOMEPAGE_HERO } from "@/lib/marketing/homepage-hero";
import { broadcastAuthEvent } from "@/components/auth/auth-sync-logic";
import { withClaimedParam } from "@/lib/analyses/summary";
import { safeNextPath, withRedirectQueryParam } from "@/lib/security/safe-redirect";
import {
  FOLLOW_UP_CONSENT_LABEL,
  FOLLOW_UP_INTERESTS,
  FOLLOW_UP_INTEREST_LABELS,
  MARKETING_CONSENT_LABEL,
  normaliseInterest,
  type FollowUpInterest,
} from "@/lib/email/marketing-consent-copy";
import {
  GOOGLE_START_PATH,
  describeGoogleSignInError,
  sanitizeGoogleErrorCode,
} from "@/lib/auth/google-sign-in-errors";

/* ---------- Types ---------- */
type EmailState = "idle" | "sending" | "sent" | "error";
type CouponState = "idle" | "validating" | "valid" | "invalid";

interface CouponResult {
  code: string;
  discount_pct: number;
  label?: string;
}

/* ========================================================================== */
/*  Google Sign-In                                                            */
/* ========================================================================== */

const GOOGLE_LOGO = (
  <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>
);

/** G37 D36 — the optional, UNTICKED "Keep me posted" box shared by Google + magic link. */
export interface FollowUpState {
  consent: boolean;
  interest: FollowUpInterest;
}

/**
 * `/api/auth/google/start?next=…[&follow_up=<nonce>&interest=…]` — the
 * server-side OAuth redirect flow. G37 F2-2: the follow-up rides only with
 * the nonce /api/auth/google/follow-up just set as an HttpOnly cookie; the
 * start route ignores it otherwise.
 */
export function googleRedirectHref(nextUrl: string | null, followUp?: FollowUpState | null, nonce?: string | null): string {
  const parts: string[] = [];
  if (nextUrl) parts.push(`next=${encodeURIComponent(nextUrl)}`);
  if (followUp?.consent && nonce) parts.push(`follow_up=${encodeURIComponent(nonce)}`, `interest=${encodeURIComponent(followUp.interest)}`);
  return parts.length ? `${GOOGLE_START_PATH}?${parts.join("&")}` : GOOGLE_START_PATH;
}

/** Body field for /api/auth/google and /api/auth/request — only sent when ticked (the Google pop-up adds the nonce). */
export function followUpBody(
  f: FollowUpState,
  nonce?: string | null,
): { followUp?: { consent: true; interest: FollowUpInterest; nonce?: string } } {
  if (!f.consent) return {};
  return { followUp: { consent: true, interest: f.interest, ...(nonce ? { nonce } : {}) } };
}

/** G37 F2-2 — ask the server for the HttpOnly follow-up nonce cookie. Null on any failure (→ no consent, sign-in still works). */
export async function fetchGoogleFollowUpNonce(): Promise<string | null> {
  try {
    const res = await fetch("/api/auth/google/follow-up", { method: "POST", credentials: "same-origin" });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { nonce?: unknown };
    return typeof data.nonce === "string" && data.nonce ? data.nonce : null;
  } catch {
    return null;
  }
}

function FollowUpBox({ value, onChange }: { value: FollowUpState; onChange: (v: FollowUpState) => void }) {
  const consentRef = useEarlyInput<HTMLInputElement, boolean>(value.consent, (consent) => onChange({ ...value, consent }));
  return (
    <div className="rounded-lg border border-surface-200 bg-surface-50 px-3 py-2.5 mb-4" data-testid="signin-follow-up">
      <label className="block">
        <span className="block text-[11px] font-medium uppercase tracking-[0.12em] text-ink-500 mb-1">Updates (optional)</span>
        <span className="flex items-start gap-2">
          <input
            id="signin-follow-up"
            ref={consentRef}
            type="checkbox"
            checked={value.consent}
            onChange={(e) => onChange({ ...value, consent: e.target.checked })}
            className="mt-0.5 h-4 w-4 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            aria-describedby="signin-follow-up-scope"
          />
          <span className="text-xs leading-relaxed text-ink-600">{FOLLOW_UP_CONSENT_LABEL}</span>
        </span>
      </label>
      {/* G37 UI review: the wording names "the interest I picked", so the
          picker is always on screen (it only matters once the box is ticked). */}
      <div className="mt-2 pl-6">
        <label htmlFor="signin-follow-up-interest" className="block text-xs font-medium text-ink-700 mb-1">
          I&rsquo;m interested in
        </label>
        <select
          id="signin-follow-up-interest"
          value={value.interest}
          onChange={(e) => onChange({ ...value, interest: e.target.value as FollowUpInterest })}
          className="w-full h-11 rounded-md border border-surface-300 bg-white px-2 text-sm text-ink-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
        >
          {FOLLOW_UP_INTERESTS.map((v) => (
            <option key={v} value={v}>
              {FOLLOW_UP_INTEREST_LABELS[v]}
            </option>
          ))}
        </select>
      </div>
      <p id="signin-follow-up-scope" className="mt-1.5 pl-6 text-[11px] text-ink-500">
        Applies when you continue with Google or a sign-in link.
      </p>
    </div>
  );
}

// One Tap "not displayed" reasons that mean the integration is broken (worth
// an analytics event); everything else (no Google session, cooldown, user
// closed it) is normal and only goes to the console.
const ONE_TAP_HARD_REASONS = new Set([
  "unregistered_origin",
  "invalid_client",
  "missing_client_id",
  "secure_http_required",
  "browser_not_supported",
  "unknown_reason",
]);

type GoogleFlow = "gis" | "redirect";

/**
 * G37 UI review — whether the redirect Google button is shown (pure; tested).
 * The GIS pop-up button is the one Google button; the redirect button replaces
 * it once the pop-up failed / never loaded, or after a redirect-flow error.
 */
export function showGoogleRedirect(s: { gsiError: boolean; errorCode: string | null }): boolean {
  return s.gsiError || s.errorCode !== null;
}

function GoogleSignIn({
  nextUrl,
  initialError,
  followUp,
}: {
  nextUrl: string | null;
  /** `?google_error=` from the redirect flow's callback (already sanitised). */
  initialError: string | null;
  /** G37 D36 — the shared "Keep me posted" box. */
  followUp: FollowUpState;
}) {
  // GIS calls handleCredentialResponse long after initialise — read the box
  // through a ref so a late tick / untick is what gets sent.
  const followUpRef = useRef(followUp);
  useEffect(() => {
    followUpRef.current = followUp;
  }, [followUp]);
  const btnRef = useRef<HTMLDivElement>(null);
  const [errorCode, setErrorCode] = useState<string | null>(initialError);
  const [errorFlow, setErrorFlow] = useState<GoogleFlow>(initialError ? "redirect" : "gis");
  const [loading, setLoading] = useState(false);
  const [gsiReady, setGsiReady] = useState(false);
  const [gsiError, setGsiError] = useState(false);

  const redirectHref = googleRedirectHref(nextUrl, followUp);

  // One place for every client-side failure: console line (never the token),
  // analytics event, visible copy, and the redirect button gets emphasised.
  const fail = useCallback((flow: GoogleFlow, reason: string, detail?: unknown) => {
    console.error(`[auth:google] client ${flow} ${reason}`, detail ?? "");
    trackEvent("login_google_error", { flow, reason });
    setErrorFlow(flow);
    setErrorCode(reason);
    setLoading(false);
  }, []);

  // The redirect flow already failed once on the server → record that too.
  useEffect(() => {
    if (initialError) trackEvent("login_google_error", { flow: "redirect", reason: initialError });
  }, [initialError]);

  const handleCredentialResponse = useCallback(
    async (response: { credential?: string }) => {
      setLoading(true);
      setErrorCode(null);
      if (!response?.credential) {
        fail("gis", "no_credential");
        return;
      }
      const choice = followUpRef.current;
      const nonce = choice.consent ? await fetchGoogleFollowUpNonce() : null;
      let res: Response;
      try {
        res = await fetch("/api/auth/google", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ credential: response.credential, ...followUpBody(choice, nonce) }),
        });
      } catch (err) {
        fail("gis", "network", err instanceof Error ? err.message : err);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        fail("gis", typeof data.code === "string" ? data.code : `http_${res.status}`, {
          status: res.status,
          error: data.error,
        });
        return;
      }
      trackEvent("login_google_success", {});
      broadcastAuthEvent("SIGNED_IN", data.user?.id);
      const target = nextUrl ?? data.redirect ?? "/";
      window.location.href = withRedirectQueryParam(target, "logged_in", "true");
    },
    [nextUrl, fail],
  );

  useEffect(() => {
    const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    if (!clientId) return;

    const scriptId = "google-gsi-script";

    function initGoogle(id: string) {
      const gis = window.google?.accounts?.id;
      if (!gis) {
        setGsiError(true);
        return;
      }
      try {
        gis.initialize({
          client_id: id,
          callback: handleCredentialResponse,
          // Safari / ITP: lets GIS fall back to a first-party flow instead of
          // silently failing on blocked third-party cookies.
          itp_support: true,
          ux_mode: "popup",
          cancel_on_tap_outside: true,
        });
        if (btnRef.current) {
          gis.renderButton(btnRef.current, {
            type: "standard",
            theme: "outline",
            size: "large",
            text: "signin_with",
            shape: "rectangular",
            logo_alignment: "left",
            width: btnRef.current.offsetWidth,
            click_listener: () => {
              trackEvent("login_google_clicked", {});
              trackEvent("login_google_start", { flow: "gis" });
            },
          });
          setGsiReady(true);
        }
        // Not on phones (G42): there One Tap is a sheet over the form, and the
        // Google button above does the same thing.
        if (window.matchMedia?.("(max-width: 639px)").matches) return;
        // One Tap. Its notification is the only place GIS reports WHY nothing
        // happened (unregistered origin, no Google session, cooldown…). Under
        // FedCM most getters return undefined — then nothing is logged.
        try {
          gis.prompt?.((n) => {
            let reason: string | undefined;
            if (n.isNotDisplayed?.()) reason = n.getNotDisplayedReason?.();
            else if (n.isSkippedMoment?.()) reason = n.getSkippedReason?.();
            if (!reason) return;
            if (ONE_TAP_HARD_REASONS.has(reason)) {
              console.error(`[auth:google] client one_tap ${reason}`);
              trackEvent("login_google_error", { flow: "gis", reason: `one_tap_${reason}` });
            } else {
              console.info(`[auth:google] one_tap ${reason}`);
            }
          });
        } catch (err) {
          console.info("[auth:google] one_tap prompt unavailable", err instanceof Error ? err.message : err);
        }
      } catch (err) {
        console.error("[auth:google] client gis_init_failed", err instanceof Error ? err.message : err);
        trackEvent("login_google_error", { flow: "gis", reason: "gis_init_failed" });
        setGsiError(true);
      }
    }

    if (!document.getElementById(scriptId)) {
      const script = document.createElement("script");
      script.id = scriptId;
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => initGoogle(clientId);
      script.onerror = () => {
        console.error("[auth:google] client gis_script_blocked");
        trackEvent("login_google_error", { flow: "gis", reason: "gis_script_blocked" });
        setGsiError(true);
      };
      document.head.appendChild(script);
    } else if (window.google?.accounts) {
      initGoogle(clientId);
    } else {
      // Script tag exists but GSI not ready — wait and retry
      const timer = setTimeout(() => {
        if (window.google?.accounts) initGoogle(clientId);
        else setGsiError(true);
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [handleCredentialResponse]);

  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (!clientId) return null;

  const copy = describeGoogleSignInError(errorCode);
  // Emphasise the redirect button once the pop-up path has failed (or never loaded).
  const redirectPrimary = gsiError || (errorCode !== null && errorFlow === "gis");

  return (
    <div className="space-y-2" data-testid="google-sign-in">
      {loading && (
        <p className="text-xs text-ink-500 text-center">Signing in...</p>
      )}
      {/* GIS pop-up button (Google's script renders into this div). */}
      <div
        ref={btnRef}
        className={`w-full min-h-[44px] ${!gsiReady && !gsiError ? "animate-pulse bg-surface-100 rounded-lg" : ""} ${gsiError ? "hidden" : ""}`}
      />
      {/* Server-side redirect flow — no pop-up, no third-party cookies. G37 UI
          review: ONE Google button on screen — it appears only when the
          pop-up button failed or never loaded (gsiError after the 3 s
          timeout, or a GIS error), so there are never two at once. */}
      {showGoogleRedirect({ gsiError, errorCode }) && <a
        href={redirectHref}
        data-testid="google-redirect-button"
        onClick={(e) => {
          trackEvent("login_google_start", { flow: "redirect" });
          // G37 F2-2 — ticked box: get the HttpOnly nonce first, then go.
          if (!followUp.consent) return;
          e.preventDefault();
          void fetchGoogleFollowUpNonce().then((nonce) => {
            window.location.href = googleRedirectHref(nextUrl, followUp, nonce);
          });
        }}
        className={`w-full flex items-center justify-center gap-2 h-11 rounded-lg border text-sm font-medium cursor-pointer transition-colors ${
          redirectPrimary
            ? "border-brand-500 bg-brand-50 text-brand-700 hover:bg-brand-100"
            : "border-surface-300 bg-white text-ink-700 hover:bg-surface-50"
        }`}
      >
        {GOOGLE_LOGO}
        Continue with Google
      </a>}
      {gsiError && !copy && (
        <p className="text-xs text-ink-500 text-center">
          Google&rsquo;s sign-in pop-up didn&rsquo;t load here &mdash; the redirect option above works without it.
        </p>
      )}
      {copy && (
        <div
          role="alert"
          data-testid="google-error"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
        >
          <p className="font-medium">{copy.title}</p>
          <p className="mt-1 text-rose-600 break-words">{copy.hint}</p>
          {copy.configuration && (
            <p className="mt-1 text-[11px] text-rose-500">
              Error code: <code>{errorCode}</code> &mdash; see docs/ops/google-sign-in.md.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ========================================================================== */
/*  Divider                                                                   */
/* ========================================================================== */

function Divider() {
  return (
    <div className="flex items-center gap-3 my-5">
      <span className="flex-1 h-px bg-surface-300" />
      <span className="text-[11px] uppercase tracking-[0.15em] text-ink-500">
        or continue with email
      </span>
      <span className="flex-1 h-px bg-surface-300" />
    </div>
  );
}

/* ========================================================================== */
/*  Magic-link email form                                                     */
/* ========================================================================== */

function MagicLinkForm({
  nextUrl,
  initialEmail = "",
  followUp,
}: {
  nextUrl: string | null;
  /** `?email=` — carried from a prompt that already collected an address. */
  initialEmail?: string;
  /** G37 D36 — the shared "Keep me posted" box. */
  followUp: FollowUpState;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [state, setState] = useState<EmailState>("idle");

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.includes("@")) {
      setState("error");
      return;
    }
    setState("sending");
    try {
      // Include referral code from localStorage if present.
      const refCode =
        typeof window !== "undefined"
          ? localStorage.getItem("blockid_ref")
          : null;
      // Reseller attribution code — mirrors ?ref= flow (§ C.2 / U.6).
      const viaCode =
        typeof window !== "undefined"
          ? localStorage.getItem("blockid_via")
          : null;

      const pendingPayload: Record<string, string> = {};
      if (refCode) pendingPayload.referralCode = refCode;
      if (viaCode) pendingPayload.resellerCode = viaCode;
      const res = await fetch("/api/auth/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          intent: "login",
          // Pass post-login redirect so the verify route can honour it.
          ...(nextUrl ? { next: nextUrl } : {}),
          // Pass referral + reseller codes in pendingPayload for processing on verify.
          ...(Object.keys(pendingPayload).length > 0 ? { pendingPayload } : {}),
          // G37 D36 — recorded by /auth/verify after sign-in, in this browser only.
          ...followUpBody(followUp),
        }),
      });
      if (!res.ok) throw new Error("request failed");
      setState("sent");
      trackEvent("login_email_requested", {});
    } catch {
      setState("error");
    }
  }

  if (state === "sent") {
    return (
      <div className="text-ink-600 text-sm leading-relaxed">
        <p className="mb-2">
          Check{" "}
          <span className="text-ink-800 font-medium">{email}</span>{" "}
          for your sign-in link.
        </p>
        <p className="text-ink-500 text-xs">
          The link expires in 15 minutes. Didn&rsquo;t arrive? Check spam or{" "}
          <button
            type="button"
            onClick={() => setState("idle")}
            className="text-brand-500 underline"
          >
            try a different email
          </button>
          .
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <label className="block">
        <span className="block text-xs uppercase tracking-[0.12em] text-ink-500 mb-1">
          Email
        </span>
        <input
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="founder@startup.au"
          className="w-full bg-white border border-surface-300 rounded-lg px-3 py-2.5 text-ink-800 placeholder:text-surface-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
        />
      </label>
      <button
        type="submit"
        disabled={state === "sending"}
        className="w-full bg-brand-500 hover:bg-brand-600 text-white font-semibold px-5 py-2.5 rounded-lg text-sm transition-colors disabled:opacity-60"
      >
        {state === "sending" ? "Sending..." : "Send sign-in link"}
      </button>
      {state === "error" && (
        <p className="text-rose-500 text-xs">
          Something went wrong. Check your email and try again.
        </p>
      )}
    </form>
  );
}

/* ========================================================================== */
/*  Coupon code input                                                         */
/* ========================================================================== */

function CouponInput() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [state, setState] = useState<CouponState>("idle");
  const [result, setResult] = useState<CouponResult | null>(null);

  async function validate(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) return;
    setState("validating");
    try {
      const res = await fetch("/api/coupon/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: trimmed }),
      });
      if (!res.ok) {
        setState("invalid");
        setResult(null);
        return;
      }
      const data: CouponResult = await res.json();
      setState("valid");
      setResult(data);
      sessionStorage.setItem("blockid_coupon", JSON.stringify(data));
      trackEvent("partner_code_applied", { valid: true });
    } catch {
      setState("invalid");
      setResult(null);
      trackEvent("partner_code_applied", { valid: false });
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs text-ink-500 hover:text-brand-600 transition-colors mt-1"
      >
        Have a partner code?
      </button>
    );
  }

  return (
    <div className="mt-4 pt-4 border-t border-surface-300">
      <p className="text-xs uppercase tracking-[0.12em] text-gold-400 font-medium mb-2">
        Partner code
      </p>
      <form onSubmit={validate} className="flex gap-2">
        <input
          type="text"
          value={code}
          onChange={(e) => {
            setCode(e.target.value.toUpperCase());
            if (state === "invalid") setState("idle");
          }}
          placeholder="e.g. WSTI"
          className="flex-1 bg-white border border-surface-300 rounded-lg px-3 py-2 text-sm text-ink-800 placeholder:text-surface-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
        />
        <button
          type="submit"
          disabled={state === "validating" || !code.trim()}
          className="px-4 py-2 bg-brand-50 text-brand-600 rounded-lg text-sm font-medium hover:bg-brand-100 transition-colors disabled:opacity-50"
        >
          {state === "validating" ? "..." : "Apply"}
        </button>
      </form>
      {state === "valid" && result && (
        <p className="mt-2 text-xs text-emerald-600">
          {result.label ?? `${result.discount_pct}%`} --{" "}
          discount will be applied at checkout.
        </p>
      )}
      {state === "invalid" && (
        <p className="mt-2 text-xs text-rose-500">
          Code not recognised. Check the spelling and try again.
        </p>
      )}
    </div>
  );
}

/* ========================================================================== */
/*  Composed LoginForm                                                        */
/* ========================================================================== */

/* ========================================================================== */
/*  Forgot Password                                                            */
/* ========================================================================== */

function ForgotPasswordLink() {
  const [show, setShow] = useState(false);
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");

  if (!show) {
    return (
      <button
        type="button"
        onClick={() => setShow(true)}
        className="block w-full text-center text-xs text-ink-500 hover:text-brand-600 mt-2 cursor-pointer transition-colors"
      >
        Forgot your password?
      </button>
    );
  }

  const handleReset = async () => {
    if (!email.includes("@")) return;
    setState("sending");
    await fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    }).catch(() => {});
    setState("sent");
  };

  if (state === "sent") {
    return (
      <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-center">
        <p className="text-xs text-emerald-700 font-medium">Reset link sent!</p>
        <p className="text-[11px] text-emerald-600 mt-1">If an account exists for that email, a single-use link (valid 30 minutes) is on its way. Your current password keeps working until you use it.</p>
      </div>
    );
  }

  return (
    <div className="mt-3 flex gap-2">
      <input
        type="email"
        placeholder="Your email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="flex-1 rounded-lg border border-surface-300 px-3 py-1.5 text-xs text-ink-800 outline-none focus:border-brand-400"
      />
      <button
        type="button"
        disabled={state === "sending" || !email.includes("@")}
        onClick={() => void handleReset()}
        className="rounded-lg bg-surface-100 px-3 py-1.5 text-xs font-medium text-ink-700 hover:bg-surface-200 disabled:opacity-50 cursor-pointer transition-colors"
      >
        {state === "sending" ? "Sending..." : "Send Reset Link"}
      </button>
    </div>
  );
}

/* ========================================================================== */
/*  Email + Password Form (Login / Register)                                   */
/* ========================================================================== */

function EmailPasswordForm({
  nextUrl,
  initialMode = "login",
  initialEmail = "",
}: {
  nextUrl: string | null;
  initialMode?: "login" | "register";
  /** `?email=` — carried from a prompt that already collected an address. */
  initialEmail?: string;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  /** G34-BT2 EM05 (D24-e): the marketing opt-in starts unticked. */
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const hydrated = useHydrated();
  const emailRef = useEarlyInput<HTMLInputElement>(email, setEmail);
  const passwordRef = useEarlyInput<HTMLInputElement>(password, setPassword);
  const nameRef = useEarlyInput<HTMLInputElement>(displayName, setDisplayName);
  const marketingRef = useEarlyInput<HTMLInputElement, boolean>(marketingConsent, setMarketingConsent);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("loading");
    setError(null);
    setNotice(null);

    const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login-password";
    const body = mode === "register"
      ? { email, password, displayName: displayName || undefined, marketingConsent }
      : { email, password };

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(data.error ?? "Authentication failed");
        setState("error");
        return;
      }

      // Register could not be completed inline (e.g. the email is already on
      // file — the server never says which, P2-a): show the generic
      // "check your email" note instead of redirecting.
      if (data.pending) {
        setNotice(data.message ?? "Check your email to continue.");
        setState("idle");
        return;
      }

      trackEvent(mode === "register" ? "register_password_success" : "login_password_success", {});
      broadcastAuthEvent("SIGNED_IN", data.user?.id);
      // Both auth endpoints now report what they rescued from the pre-signup
      // browser session. Carry the real number through so the destination can
      // say what actually happened instead of inventing a reassurance.
      const claimedCount = Number(data.claimed?.analyses ?? 0);
      // New registrations go to the dashboard (which runs the welcome wizard
      // for a fresh account) — unless work was just claimed, in which case
      // the honest landing is the list of analyses that were claimed.
      // S31-B: this used to land on /workspace/evidence?onboarding=true — a
      // page the free rung's sidebar hides (minTier starter) and a param
      // nothing read.
      // S-IA4: the server resolves the landing through PERSONAS
      // (`data.redirect` — wizard until the persona's flow is done, else the
      // persona hub); an explicit ?next= still wins, "/" stays the last resort.
      const serverRedirect = typeof data.redirect === "string" && data.redirect.startsWith("/") && !data.redirect.startsWith("//") ? data.redirect : null;
      const target = mode === "register" && !nextUrl
        ? (claimedCount > 0
            ? "/workspace/score/history"
            : serverRedirect ?? "/dashboard")
        : nextUrl ?? serverRedirect ?? "/";
      const withLogged = mode === "register" && !nextUrl
        ? target
        : withRedirectQueryParam(target, "logged_in", "true");
      window.location.href = withClaimedParam(withLogged, claimedCount);
    } catch {
      setError("Network error. Please try again.");
      setState("error");
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {/* Mode toggle */}
      <div className="flex rounded-lg border border-surface-200 p-0.5 bg-surface-50">
        <button
          type="button"
          disabled={!hydrated}
          onClick={() => setMode("login")}
          className={`flex-1 min-h-11 text-xs font-medium py-1.5 rounded-md transition-all cursor-pointer disabled:opacity-60 ${
            mode === "login" ? "bg-white text-ink-800 shadow-sm" : "text-ink-500 hover:text-ink-700"
          }`}
        >
          Sign In
        </button>
        <button
          type="button"
          disabled={!hydrated}
          onClick={() => setMode("register")}
          className={`flex-1 min-h-11 text-xs font-medium py-1.5 rounded-md transition-all cursor-pointer disabled:opacity-60 ${
            mode === "register" ? "bg-white text-ink-800 shadow-sm" : "text-ink-500 hover:text-ink-700"
          }`}
        >
          Create Account
        </button>
      </div>

      {/* Visible labels (release QA-1 #6): placeholder-only inputs have no
          accessible name (pa11y H91.InputEmail.Name / F68) and the label
          vanishes the moment the field is typed into. */}
      {mode === "register" && (
        <label className="block">
          <span className="block text-xs uppercase tracking-[0.12em] text-ink-500 mb-1">Display name (optional)</span>
          <input
            type="text"
            name="displayName"
            ref={nameRef}
            autoComplete="name"
            placeholder="e.g. Sam Founder"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full rounded-xl border border-surface-300 bg-white px-4 py-2.5 text-sm text-ink-800 placeholder:text-ink-400 focus:border-brand-500 focus:ring-1 focus:ring-brand-200 outline-none transition-all"
          />
        </label>
      )}

      <label className="block">
        <span className="block text-xs uppercase tracking-[0.12em] text-ink-500 mb-1">Email address</span>
        <input
          type="email"
          name="email"
          ref={emailRef}
          autoComplete="email"
          required
          placeholder="founder@startup.au"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-xl border border-surface-300 bg-white px-4 py-2.5 text-sm text-ink-800 placeholder:text-ink-400 focus:border-brand-500 focus:ring-1 focus:ring-brand-200 outline-none transition-all"
        />
      </label>

      <label className="block">
        <span className="block text-xs uppercase tracking-[0.12em] text-ink-500 mb-1">
          {mode === "register" ? "Password (min 8 characters)" : "Password"}
        </span>
        <input
          type="password"
          name="password"
          ref={passwordRef}
          autoComplete={mode === "register" ? "new-password" : "current-password"}
          required
          minLength={mode === "register" ? 8 : 1}
          placeholder={mode === "register" ? "At least 8 characters" : "Your password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-xl border border-surface-300 bg-white px-4 py-2.5 text-sm text-ink-800 placeholder:text-ink-400 focus:border-brand-500 focus:ring-1 focus:ring-brand-200 outline-none transition-all"
        />
      </label>

      {mode === "register" && (
        <label className="flex items-start gap-2 text-xs text-ink-500">
          <input
            type="checkbox"
            name="marketingConsent"
            ref={marketingRef}
            checked={marketingConsent}
            onChange={(e) => setMarketingConsent(e.target.checked)}
            className="mt-0.5 shrink-0"
            data-testid="register-marketing-consent"
          />
          <span>{MARKETING_CONSENT_LABEL}</span>
        </label>
      )}

      {error && (
        <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
      )}
      {notice && (
        <p role="status" className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{notice}</p>
      )}

      <button
        type="submit"
        // Not before hydration: a native submit would put the password in the URL.
        disabled={!hydrated || state === "loading"}
        className="w-full rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
      >
        {state === "loading" ? (
          <span className="flex items-center justify-center gap-2">
            <span className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
            {mode === "register" ? "Creating account..." : "Signing in..."}
          </span>
        ) : (
          mode === "register" ? "Create Account" : "Sign In"
        )}
      </button>

      {mode === "login" && (
        <ForgotPasswordLink />
      )}
    </form>
  );
}

export function LoginForm() {
  const searchParams = useSearchParams();
  const plan = searchParams.get("plan");
  // S8-C: `?next=` is only ever a same-origin path — an absolute URL or a
  // protocol-relative "//evil.com" would otherwise become window.location
  // after login (open redirect). Empty → null so the callers' defaults apply.
  const nextUrl = safeNextPath(searchParams.get("next"), "") || null;
  // `?mode=register` — arrived from a "create an account to keep this" prompt,
  // so open on the register tab rather than making them find it.
  const initialMode =
    searchParams.get("mode") === "register" ? "register" : "login";
  // `?email=` — arrived from a prompt that already has an address (the free
  // summary the analyse page just emailed them). Asking for it a second time
  // is how a single ask starts reading like two.
  const initialEmail = (searchParams.get("email") ?? "").trim().toLowerCase();
  // `?google_error=` — the server-side Google redirect flow sends the browser
  // back here with a short code when Google (or our callback) refused.
  const googleError = sanitizeGoogleErrorCode(searchParams.get("google_error"));
  const hydrated = useHydrated();
  const [authMethod, setAuthMethod] = useState<"password" | "magic">("password");
  // G37 D36 — unticked by default; `?interest=` only pre-selects the
  // interest (default "demo"), never the box.
  const [followUp, setFollowUp] = useState<FollowUpState>(() => ({
    consent: false,
    interest: normaliseInterest(searchParams.get("interest")) ?? "demo",
  }));

  // Client-side auth guard — redirects if already signed in.
  // The server page already handles this via getCurrentUser(), but this
  // catches edge cases where the cookie is fresh but wasn't available
  // during SSR (e.g. after a same-tab login without a full navigation).
  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((data) => {
        if (data.ok && data.user) {
          // Already signed in: ?next= wins, else the persona landing the
          // session endpoint resolves (S-IA4), else /dashboard.
          const serverRedirect = typeof data.redirect === "string" && data.redirect.startsWith("/") && !data.redirect.startsWith("//") ? data.redirect : null;
          window.location.href = nextUrl ?? serverRedirect ?? "/dashboard";
        }
      })
      .catch(() => {/* ignore — show login form */});
  }, [nextUrl]);

  // Track login page view
  useEffect(() => { trackEvent("login_page_viewed", {}); }, []);

  return (
    <div className="space-y-0">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-lg font-semibold">{initialMode === "register" ? "Create your BlockID account" : "Sign in to BlockID"}</h1>
      </div>
      <p className="text-ink-600 text-sm leading-relaxed mb-4">
        {/* G37 UI review: the current positioning — the homepage hero line. */}
        {HOMEPAGE_HERO.en.title}
      </p>
      {plan && (
        <p className="text-xs text-ink-600 mb-4">
          Sign in to continue with the{" "}
          <span className="text-brand-600 font-medium capitalize">{plan}</span>{" "}
          plan.
        </p>
      )}
      {/* G42-E: the sign-in button first, the optional box right under it. */}
      <GoogleSignIn nextUrl={nextUrl} initialError={googleError} followUp={followUp} />
      <div className="mt-3">
        <FollowUpBox value={followUp} onChange={setFollowUp} />
      </div>
      <Divider />

      {/* Auth method tabs */}
      <div className="flex rounded-lg border border-surface-200 p-0.5 bg-surface-50 mb-4">
        <button
          type="button"
          disabled={!hydrated}
          onClick={() => setAuthMethod("password")}
          className={`flex-1 min-h-11 text-xs font-medium py-1.5 rounded-md transition-all cursor-pointer disabled:opacity-60 ${
            authMethod === "password" ? "bg-white text-ink-800 shadow-sm" : "text-ink-500 hover:text-ink-700"
          }`}
        >
          Email & Password
        </button>
        <button
          type="button"
          disabled={!hydrated}
          onClick={() => setAuthMethod("magic")}
          className={`flex-1 min-h-11 text-xs font-medium py-1.5 rounded-md transition-all cursor-pointer disabled:opacity-60 ${
            authMethod === "magic" ? "bg-white text-ink-800 shadow-sm" : "text-ink-500 hover:text-ink-700"
          }`}
        >
          Magic Link
        </button>
      </div>

      {authMethod === "password" ? (
        <EmailPasswordForm
          nextUrl={nextUrl}
          initialMode={initialMode}
          initialEmail={initialEmail}
        />
      ) : (
        <MagicLinkForm nextUrl={nextUrl} initialEmail={initialEmail} followUp={followUp} />
      )}

      <CouponInput />
    </div>
  );
}

/* ---------- Google GSI type augmentation ---------- */
/** One Tap prompt notification (google.accounts.id.prompt). Getters are absent under FedCM. */
interface GsiPromptNotification {
  isNotDisplayed?: () => boolean;
  isSkippedMoment?: () => boolean;
  isDismissedMoment?: () => boolean;
  getNotDisplayedReason?: () => string | undefined;
  getSkippedReason?: () => string | undefined;
  getDismissedReason?: () => string | undefined;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential?: string; select_by?: string }) => void;
            itp_support?: boolean;
            ux_mode?: "popup" | "redirect";
            cancel_on_tap_outside?: boolean;
            use_fedcm_for_prompt?: boolean;
            auto_select?: boolean;
          }) => void;
          renderButton: (
            element: HTMLElement,
            config: Record<string, unknown>,
          ) => void;
          prompt?: (listener?: (notification: GsiPromptNotification) => void) => void;
        };
      };
    };
  }
}
