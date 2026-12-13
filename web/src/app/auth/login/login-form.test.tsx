// Colocated render test for the Google block on /auth/login.
//
// Founder report 2026-09-15 ("login Google bị lỗi"): the GIS pop-up path
// can fail after the account pick without the server ever hearing about it.
// The form must therefore ALWAYS offer the server-side redirect flow, and a
// `?google_error=` code coming back from that flow must render as plain
// words (with the exact URI to register on redirect_uri_mismatch).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const nav = vi.hoisted(() => ({ qs: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.qs),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => "/auth/login",
}));
vi.mock("@/lib/analytics", () => ({ trackEvent: () => {} }));

import { LoginForm, followUpBody, googleRedirectHref, showGoogleRedirect } from "./login-form";
import { HOMEPAGE_HERO } from "@/lib/marketing/homepage-hero";
import { FOLLOW_UP_CONSENT_LABEL } from "@/lib/email/marketing-consent-copy";

const savedClient = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
const savedSite = process.env.NEXT_PUBLIC_SITE_URL;

beforeEach(() => {
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "cid-123";
  process.env.NEXT_PUBLIC_SITE_URL = "https://blockid.au";
  nav.qs = "";
});
afterEach(() => {
  if (savedClient === undefined) delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  else process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = savedClient;
  if (savedSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = savedSite;
});

function html(): string {
  return renderToStaticMarkup(<LoginForm />);
}

describe("LoginForm — Google redirect fallback", () => {
  it("G37 UI review: ONE Google button at rest — the redirect button is not rendered next to the pop-up button", () => {
    nav.qs = "next=%2Fworkspace%2Fanalyses";
    const out = html();
    expect(out).toContain('data-testid="google-sign-in"');
    expect(out).not.toContain('data-testid="google-redirect-button"');
    expect(out).not.toContain("(redirect)");
    expect(out).not.toContain('data-testid="google-error"');
  });

  it("after a Google error the redirect button replaces it → /api/auth/google/start, carrying ?next=", () => {
    nav.qs = "next=%2Fworkspace%2Fanalyses&google_error=access_denied";
    const out = html();
    expect(out).toContain('data-testid="google-redirect-button"');
    expect(out).toContain("Continue with Google");
    expect(out).toContain('href="/api/auth/google/start?next=%2Fworkspace%2Fanalyses"');
  });

  it("showGoogleRedirect: only when the pop-up failed / never loaded or an error came back", () => {
    expect(showGoogleRedirect({ gsiError: false, errorCode: null })).toBe(false);
    expect(showGoogleRedirect({ gsiError: true, errorCode: null })).toBe(true);
    expect(showGoogleRedirect({ gsiError: false, errorCode: "access_denied" })).toBe(true);
  });

  it("drops an off-origin ?next from the redirect link (open-redirect guard)", () => {
    nav.qs = "next=https%3A%2F%2Fevil.com&google_error=access_denied";
    expect(html()).toContain('href="/api/auth/google/start"');
    expect(googleRedirectHref(null)).toBe("/api/auth/google/start");
    expect(googleRedirectHref("/a b")).toBe("/api/auth/google/start?next=%2Fa%20b");
  });

  it("G37 UI review: the tagline is the homepage hero line, and the interest picker the consent wording names is always on screen", () => {
    const out = html();
    expect(out).toContain(HOMEPAGE_HERO.en.title);
    expect(out).not.toContain("Own your cap table");
    expect(out).toContain('id="signin-follow-up-interest"');
  });

  it("renders nothing for Google when NEXT_PUBLIC_GOOGLE_CLIENT_ID is unset", () => {
    delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    const out = html();
    expect(out).not.toContain("Continue with Google");
    expect(out).toContain("Sign in to BlockID");
  });

  it("?google_error=access_denied → plain-language copy in a role=alert", () => {
    nav.qs = "google_error=access_denied";
    const out = html();
    expect(out).toContain('role="alert"');
    expect(out).toContain("Google sign-in was cancelled.");
    // User-side error: no 'Error code' footer.
    expect(out).not.toContain("Error code:");
  });

  it("?google_error=redirect_uri_mismatch shows the exact URI the founder must register", () => {
    nav.qs = "google_error=redirect_uri_mismatch";
    const out = html();
    expect(out).toContain("redirect_uri_mismatch");
    expect(out).toContain("https://blockid.au/api/auth/google/callback");
    expect(out).toContain("Error code:");
    expect(out).toContain("docs/ops/google-sign-in.md");
  });

  it("?google_error=org_internal / access_blocked → consent-screen 'Testing' explanation", () => {
    nav.qs = "google_error=org_internal";
    const out = html();
    expect(out).toContain("Access blocked");
    expect(out).toContain("Testing");
  });

  it("?google_error=rate_limited (proxy ceiling on the Google start/callback navigations) → wait-and-retry copy", () => {
    nav.qs = "google_error=rate_limited";
    const out = html();
    expect(out).toContain('role="alert"');
    expect(out).toContain("Too many sign-in attempts from your network.");
    expect(out).not.toContain("Error code:");
  });

  it("an arbitrary ?google_error value is sanitised, never reflected", () => {
    nav.qs = "google_error=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E";
    const out = html();
    expect(out).not.toContain("onerror");
    expect(out).toContain("Google sign-in failed (unknown).");
  });
});

// G34-BT2 EM05 (D24-e): the register tab carries an optional, unticked
// marketing opt-in; the sign-in tab does not.
describe("LoginForm — marketing consent on register", () => {
  it("?mode=register renders the unticked, optional checkbox", () => {
    nav.qs = "mode=register";
    const out = html();
    const input = /<input[^>]*data-testid="register-marketing-consent"[^>]*>/.exec(out)?.[0] ?? "";
    expect(input).not.toBe("");
    expect(input).not.toMatch(/checked/);
    expect(input).not.toMatch(/required/);
  });

  it("the sign-in tab has no marketing checkbox", () => {
    expect(html()).not.toContain("register-marketing-consent");
  });
});

describe("G37 D36 — sign-in follow-up box", () => {
  it("googleRedirectHref adds follow_up=<nonce> + interest only when ticked AND a nonce was minted (F2-2)", () => {
    expect(googleRedirectHref(null, { consent: false, interest: "demo" }, "n1")).toBe("/api/auth/google/start");
    expect(googleRedirectHref("/x", { consent: true, interest: "report" })).toBe("/api/auth/google/start?next=%2Fx");
    expect(googleRedirectHref("/x", { consent: true, interest: "report" }, "n-1_x")).toBe(
      "/api/auth/google/start?next=%2Fx&follow_up=n-1_x&interest=report",
    );
  });

  it("followUpBody carries the nonce only when given", () => {
    expect(followUpBody({ consent: false, interest: "demo" }, "n")).toEqual({});
    expect(followUpBody({ consent: true, interest: "demo" })).toEqual({ followUp: { consent: true, interest: "demo" } });
    expect(followUpBody({ consent: true, interest: "demo" }, "n")).toEqual({ followUp: { consent: true, interest: "demo", nonce: "n" } });
  });

  it("the box renders UNTICKED with the v2 wording, and the redirect link carries no consent by default", () => {
    nav.qs = "";
    const out = renderToStaticMarkup(<LoginForm />);
    const box = /<input[^>]*id="signin-follow-up"[^>]*>/.exec(out)?.[0] ?? "";
    expect(box).toContain('type="checkbox"');
    expect(box).not.toContain("checked");
    expect(out).toContain(FOLLOW_UP_CONSENT_LABEL);
    expect(out).not.toContain("follow_up=1");
  });
});
