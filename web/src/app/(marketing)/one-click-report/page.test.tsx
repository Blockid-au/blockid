// Colocated test for /one-click-report + /success (G17 P2-A): one h1, the
// form mounted twice, the section ids, the FAQPage JSON-LD, the cancel
// banner on `?canceled=true`, no emoji icons, pageMetadata (success is
// noindex). The marketing shell is mocked; the client form renders to
// static HTML. Pricing v5 P5 (D26): both payg_enabled states are pinned —
// OFF is today's A$3 page, ON is the guest Full Business Report entry (G37).

import { describe, expect, it, vi } from "vitest";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";

vi.mock("@/components/marketing/marketing-shell", () => ({
  MarketingShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/analytics/page-tracker", () => ({ PageTracker: () => null }));
const paygState = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/lib/pricing/payg-view.server", async () => {
  const copy = await vi.importActual<typeof import("@/lib/pricing/payg-copy")>("@/lib/pricing/payg-copy");
  return {
    getPaygView: async () => (paygState.enabled ? copy.PAYG_ON_VIEW : copy.PAYG_OFF_VIEW),
    isPaygEnabled: async () => paygState.enabled,
  };
});

import { extractJsonLd } from "@/lib/seo/structured-data";
import { renderedTitle } from "@/lib/seo/page-meta";
import { PAYG_OFF_VIEW, PAYG_ON_VIEW } from "@/lib/pricing/payg-copy";
import { ONE_CLICK_FAQ, ONE_CLICK_STEPS, oneClickSteps } from "./one-click-report-content";
import { OneClickForm, guestOrderBody, oneClickSubmitLabel } from "./one-click-form";
import OneClickReportPage, { generateMetadata } from "./page";
import OneClickSuccessPage, { metadata as successMetadata } from "./success/page";
import { successPageState } from "./success/success-state";

async function html(el: React.ReactElement): Promise<string> {
  const stream = await renderToReadableStream(el);
  await stream.allReady;
  return new Response(stream).text();
}

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/<!-- -->/g, "");

async function withPayg<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  paygState.enabled = on;
  try {
    return await fn();
  } finally {
    paygState.enabled = false;
  }
}

describe("/one-click-report — template (G17 P2-A)", () => {
  it("one h1, the form twice, #how / #deliverables / #faq / #cta, one FAQPage, no emoji", async () => {
    const out = await html(await OneClickReportPage({ searchParams: Promise.resolve({}) }));
    expect((out.match(/<h1\b/g) ?? []).length).toBe(1);
    for (const id of ["how", "deliverables", "faq", "cta"]) expect(out).toMatch(new RegExp(`<section[^>]*id="${id}"`));
    expect((out.match(/<form\b/g) ?? []).length).toBe(2);
    for (const s of ONE_CLICK_STEPS) expect(out).toContain(s.title);
    expect(extractJsonLd(out).filter((b) => b["@type"] === "FAQPage")).toHaveLength(1);
    expect(out).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(out).not.toContain("Checkout canceled.");
  });

  it("shows the cancel banner on ?canceled=true", async () => {
    const out = await html(await OneClickReportPage({ searchParams: Promise.resolve({ canceled: "true" }) }));
    expect(out).toContain("Checkout canceled.");
    expect(out).toContain('role="status"');
  });

  it("pageMetadata on both routes; success is noindex", async () => {
    const metadata = await generateMetadata();
    expect(metadata.alternates?.canonical).toBe("https://blockid.au/one-click-report");
    expect(renderedTitle(metadata.title).length).toBeLessThanOrEqual(65);
    expect(String(metadata.description).length).toBeLessThanOrEqual(165);
    expect(successMetadata.robots).toEqual({ index: false, follow: false });
  });

  it("/success renders one h1 and the signup CTA", async () => {
    const out = await html(await OneClickSuccessPage({ searchParams: Promise.resolve({ session_id: "cs_test_a1B2c3D4e5F6g7H8" }) }));
    expect((out.match(/<h1\b/g) ?? []).length).toBe(1);
    expect(out).toContain('href="/signup"');
    expect(out).toContain("1 to 3 minutes");
  });
});

describe("/one-click-report — Pricing v5 P5 payg_enabled", () => {
  it("flag OFF: today's A$3 page — metadata, hero, steps, refund line, button, request body", async () => {
    const meta = await withPayg(false, () => generateMetadata());
    expect(meta.title).toBe("Trusted Business Report — A$3, no signup");
    expect(String(meta.description)).toBe(
      "How investors see your startup: upload a pitch or paste a URL and get the full Trusted Business Report — SVI score and AUD valuation range — by e-mail in minutes.",
    );
    const out = decode(await withPayg(false, async () => html(await OneClickReportPage({ searchParams: Promise.resolve({}) }))));
    expect(out).toContain("No signup. A$3 inc. GST");
    expect(out).toContain("Pay A$3");
    expect(out).toContain("Pay A$3 & get my report");
    expect(out).toContain("and we'll refund the A$3 in full — no questions.");
    expect(out).toContain("A$3 GST-inclusive, with an ATO tax invoice. Emailed in ~2 minutes. No signup.");
    expect(out).not.toContain('data-testid="one-click-tier-hero"');
    // Flag OFF: no typed-description tab (create-order sells it only with payg on).
    expect(out).not.toContain("Describe your business");
    expect(out).not.toContain("Snapshot");
    expect(ONE_CLICK_FAQ.refundText).toBe(
      "If your report doesn't arrive or the analysis clearly failed, email admin@blockid.au and we'll refund the A$3 in full — no questions. It's a low-stakes trial for both of us.",
    );
    expect(oneClickSteps(PAYG_OFF_VIEW)).toEqual(ONE_CLICK_STEPS);
    // The request body is exactly the pre-v5 shape — no `tier` key.
    expect(JSON.stringify(guestOrderBody({ email: "a@b.au", inputType: "website_url", inputValue: "https://x.au", tier: null }))).toBe(
      JSON.stringify({ email: "a@b.au", inputType: "website_url", inputValue: "https://x.au", inputFilename: undefined }),
    );
    expect(oneClickSubmitLabel(PAYG_OFF_VIEW, "full")).toBeNull();
  });

  it("flag ON (G37): the Full Business Report only, review-your-order label, Terms v2.3 refund line, v5 metadata", async () => {
    const meta = await withPayg(true, () => generateMetadata());
    expect(meta.title).toBe("Full Business Report — A$9.99, no signup");
    expect(renderedTitle(meta.title).length).toBeLessThanOrEqual(65);
    expect(String(meta.description).length).toBeLessThanOrEqual(165);
    const raw = await withPayg(true, async () => html(await OneClickReportPage({ searchParams: Promise.resolve({}) })));
    const out = decode(raw);
    // One tier line per form instance, each with its own test id (live-QA strict mode).
    expect((raw.match(/data-testid="one-click-tier-hero"/g) ?? []).length).toBe(1);
    expect((raw.match(/data-testid="one-click-tier-final"/g) ?? []).length).toBe(1);
    // G37 UI review: the typed-description option, a Terms line instead of a consent box, navy CTA.
    expect(out).toContain("Describe your business");
    expect(raw).toContain('data-testid="one-click-mode-describe-hero"');
    expect(out).toContain("By paying you agree to the");
    expect(raw).toContain('href="/legal/terms#refunds"');
    expect(out).not.toContain("I agree to receive my report");
    expect(raw).toContain("bg-action text-on-action");
    expect(out).toContain("Full Business Report · A$9.99");
    expect(out).toContain("Review your order — Full Business Report A$9.99");
    expect(out).not.toMatch(/Snapshot|Verified A\$/);
    expect(out).toContain("you are refunded automatically");
    expect(out).not.toMatch(/A\$3(?![\d,.])/);
    const faq = extractJsonLd(raw).find((b) => b["@type"] === "FAQPage") as { mainEntity: { acceptedAnswer: { text: string } }[] };
    expect(faq.mainEntity.map((q) => q.acceptedAnswer.text).join(" ")).toContain("non-refundable, except where the Australian Consumer Law requires");
    for (const s of oneClickSteps(PAYG_ON_VIEW)) expect(out).toContain(s.title);
    // The real wait, never the legacy "~2 min" promise.
    expect(out).toContain("Usually ready in about 5 min");
    expect(out).toContain("Usually ready in about 5 minutes (at most 10) after payment");
    expect(out).not.toMatch(/~2 min/);
  });

  it("flag ON: the request body only ADDS the Full tier; the form opens the review dialog instead of a radio choice", () => {
    expect(guestOrderBody({ email: "a@b.au", inputType: "pitch_file", inputValue: "p/x.pdf", inputFilename: "x.pdf", tier: "full" })).toEqual({
      email: "a@b.au",
      inputType: "pitch_file",
      inputValue: "p/x.pdf",
      inputFilename: "x.pdf",
      tier: "full",
    });
    expect(oneClickSubmitLabel(PAYG_ON_VIEW, "full")).toBe("Review your order — Full Business Report A$9.99");
    const form = renderToStaticMarkup(<OneClickForm payg={PAYG_ON_VIEW} />);
    expect(form).not.toContain('type="radio"');
    expect(form).not.toContain('value="snapshot"');
    expect(form).toContain("Full Business Report");
  });

  it("/success: flag ON tells the guest how to keep the report and the 5-minute ETA; OFF is unchanged", async () => {
    const off = await withPayg(false, async () => html(await OneClickSuccessPage({ searchParams: Promise.resolve({ session_id: "cs_test_a1B2c3D4e5F6g7H8" }) })));
    expect(off).toContain("Save your report, track your SVI over time, and unlock deeper analysis.");
    const on = await withPayg(true, async () => html(await OneClickSuccessPage({ searchParams: Promise.resolve({ session_id: "cs_test_a1B2c3D4e5F6g7H8" }) })));
    expect(on).toContain("Sign up with the email you paid with to keep this report in your account");
    expect(decode(on)).toContain("all 16 sections");
    expect(decode(on)).toContain("about 5 minutes, at most 10");
    expect(on).not.toContain('data-testid="guest-order-progress"');
    expect(decode(off)).toContain("Your report is being generated and will arrive in your inbox in");
    expect(decode(off)).not.toContain("16 sections");
  });

  it("/success: with ?order + ?session_id (flag ON) the live progress island mounts", async () => {
    const sp = Promise.resolve({ order: "11111111-2222-4333-8444-555555555555", session_id: "cs_test_a1B2c3D4e5F6g7H8" });
    const on = await withPayg(true, async () => html(await OneClickSuccessPage({ searchParams: sp })));
    expect(on).toContain('data-testid="guest-order-progress"');
    const bad = await withPayg(true, async () => html(await OneClickSuccessPage({ searchParams: Promise.resolve({ order: "x", session_id: "nope" }) })));
    expect(bad).not.toContain('data-testid="guest-order-progress"');
  });

  it("G37 UI review: /success with NO params is a neutral 'Looking for your order?' state — never 'Payment received'; support is admin@", async () => {
    expect(successPageState({ order: null, session: null })).toBe("neutral");
    expect(successPageState({ order: null, session: "cs_test_x" })).toBe("receipt");
    expect(successPageState({ order: "o", session: "cs_test_x" })).toBe("receipt");
    for (const on of [false, true]) {
      const out = decode(await withPayg(on, async () => html(await OneClickSuccessPage({}))));
      expect(out).toContain("Looking for your order?");
      expect(out).not.toContain("Payment received");
      expect(out).toMatch(/admin(&#64;|@|%40)blockid\.au/);
      expect(out).not.toMatch(/support(&#64;|@|%40)blockid\.au/);
    }
  });
});
