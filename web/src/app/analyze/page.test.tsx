// Colocated test for /analyze (QA audit 2026-09-14 F4): the main conversion
// page must ship inside the marketing shell — header/nav (NavV2), the
// `<main id="main-content">` landmark and the footer — while keeping its
// hero, the SmartIntake mount and the `pageMetadata` contract. NavV2 mounts
// `useRouter()` and the footer imports the version JSON, so both are mocked
// to landmark-only stand-ins; the assertion is on the page composition, not
// the nav internals (those have their own tests).

import { describe, expect, it, vi } from "vitest";
import { renderToReadableStream } from "react-dom/server";

vi.mock("@/components/landing/nav-v2", () => ({
  NavV2: () => (
    <header data-testid="nav-v2">
      <nav aria-label="Primary">
        <a href="/pricing">Pricing</a>
        <a href="/auth/login">Sign in</a>
      </nav>
    </header>
  ),
}));
vi.mock("@/components/marketing/footer", () => ({
  Footer: () => (
    <footer data-testid="marketing-footer">
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- test stub */}
      <a href="/legal/privacy">Privacy</a>
    </footer>
  ),
}));
vi.mock("@/components/analyze/analyze-root", () => ({
  AnalyzeRoot: (props: Record<string, unknown>) => <div data-testid="analyze-root" data-props={JSON.stringify(props)} />,
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(async () => null),
}));
// G35 P5: the Pricing v5 switch (OFF = today's copy).
const paygState = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/lib/pricing/payg-view.server", async () => {
  const { PAYG_OFF_VIEW, PAYG_ON_VIEW } = await import("@/lib/pricing/payg-copy");
  return { getPaygView: async () => (paygState.enabled ? PAYG_ON_VIEW : PAYG_OFF_VIEW) };
});
// G25-C: the page resolves the locale from the cookie jar (no request scope here).
vi.mock("@/lib/i18n", () => ({ getLocale: vi.fn(async () => "en") }));

import AnalyzePage, { metadata } from "./page";
import { getCurrentUser } from "@/lib/auth";

async function html(el: React.ReactElement): Promise<string> {
  const stream = await renderToReadableStream(el);
  await stream.allReady;
  return new Response(stream).text();
}

describe("/analyze — marketing shell (F4)", () => {
  it("renders header, primary nav, main landmark and footer around the hero", async () => {
    const out = await html(await AnalyzePage({ searchParams: Promise.resolve({}) }));
    // Shell landmarks, in document order: skip link → header → main → footer.
    const skip = out.indexOf('href="#main-content"');
    const header = out.indexOf("<header");
    const main = out.indexOf('<main id="main-content"');
    const footer = out.indexOf("<footer");
    expect(skip).toBeGreaterThan(-1);
    expect(header).toBeGreaterThan(skip);
    expect(main).toBeGreaterThan(header);
    expect(footer).toBeGreaterThan(main);
    expect(out).toContain('<nav aria-label="Primary"');
    // Exactly one <main> — the page no longer renders its own.
    expect(out.match(/<main\b/g)?.length).toBe(1);
    // Hero + intake are inside the main landmark.
    const hero = out.indexOf('id="analyze-hero-heading"');
    const root = out.indexOf('data-testid="analyze-root"');
    expect(hero).toBeGreaterThan(main);
    expect(root).toBeGreaterThan(hero);
    expect(root).toBeLessThan(footer);
    // Paths a trial user needs are now reachable from the server HTML.
    for (const href of ["/pricing", "/auth/login", "/legal/privacy", "/tbr/demo"]) {
      expect(out).toContain(`href="${href}"`);
    }
  });

  it("passes search params and auth state through to AnalyzeRoot unchanged", async () => {
    vi.mocked(getCurrentUser).mockResolvedValueOnce({ id: "u1" } as never);
    const out = await html(
      await AnalyzePage({
        searchParams: Promise.resolve({ tier: "paid", q: "https://example.com", kind: "url", resume: "signup", claimed: "2" }),
      }),
    );
    const m = /data-props="([^"]+)"/.exec(out);
    expect(m).not.toBeNull();
    const props = JSON.parse(m![1].replace(/&quot;/g, '"'));
    expect(props).toMatchObject({
      tier: "paid",
      authenticated: true,
      initialQuery: "https://example.com",
      initialKind: "url",
      resumedFromSignup: true,
      claimed: 2,
    });
    // G25-C: the free-allowance copy rides in, resolved server-side, with the
    // approved data-principle sentence verbatim and the price from the SKU.
    expect(props.freeReportCopy.email.principle).toBe(
      "Your data belongs to your startup. We store it so every report builds on your own evidence and the AI reasons on your case. Founder-consented access tiers control who sees what.",
    );
    expect(props.freeReportCopy.email.consent).toMatch(/unsubscribe any time/i);
    expect(props.freeReportCopy.email.consent).toMatch(/Auschain/);
    expect(props.freeReportCopy.pay.body).toContain("A$3 inc. GST");
    // G37 D31: free reports are off by default (FREE_REPORTS_DAILY_CAP unset)
    // — no line promises a free report.
    expect(props.freeReportCopy.freeAvailable).toBe(false);
    expect(props.freeReportCopy.email.body).not.toMatch(/free/i);
    expect(props.freeReportCopy.intakeBanner).not.toMatch(/free/i);
    // G35 P5 — flag OFF: the view rides along disabled, tier defaults to Full.
    expect(props.payg.enabled).toBe(false);
    expect(props.paygTier).toBe("full");
  });

  it("G37: FREE_REPORTS_DAILY_CAP > 0 brings the free-allowance copy back", async () => {
    vi.stubEnv("FREE_REPORTS_DAILY_CAP", "50");
    try {
      const out = await html(await AnalyzePage({ searchParams: Promise.resolve({}) }));
      const props = JSON.parse(/data-props="([^"]+)"/.exec(out)![1].replace(/&quot;/g, '"'));
      expect(props.freeReportCopy.freeAvailable).toBe(true);
      expect(props.freeReportCopy.email.body).toContain("first 2 business reports");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("G35 P5: payg_enabled ON passes the v5 view + the ?payg tier, and the pay copy quotes the Full price", async () => {
    paygState.enabled = true;
    try {
      const out = await html(await AnalyzePage({ searchParams: Promise.resolve({ tier: "paid", payg: "snapshot" }) }));
      const props = JSON.parse(/data-props="([^"]+)"/.exec(out)![1].replace(/&quot;/g, '"'));
      expect(props.payg.enabled).toBe(true);
      expect(props.paygTier).toBe("snapshot");
      expect(props.freeReportCopy.pay.body).toContain("Full Business Report — A$9.99 inc. GST");
      expect(props.freeReportCopy.pay.body).not.toContain("A$3 inc. GST");
    } finally {
      paygState.enabled = false;
    }
  });

  it("keeps the pageMetadata contract", () => {
    expect(metadata.title).toBe("Analyze your startup — SVI score and valuation");
    expect(String((metadata.alternates as { canonical?: unknown })?.canonical ?? "")).toMatch(/\/analyze$/);
  });
});
