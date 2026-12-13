// <PaygBlock /> — Pricing v5 P5 "Pay as you go" on /pricing + /vi/pricing.
// Flag OFF renders nothing; flag ON renders the Full Business Report card
// (G37 D33), plus Verified only while payg_verified_max_open > 0.

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/components/site/page-view-tracker", () => ({
  PageViewTracker: ({ event, params }: { event: string; params: { surface: string } }) => (
    <i data-event={event} data-surface={params.surface} />
  ),
}));

import { PAYG_OFF_VIEW, PAYG_ON_VIEW, paygView } from "@/lib/pricing/payg-copy";
import { fullReportContents } from "@/lib/pricing/full-report-offer";
import { PaygBlock, PaygOneOffLink, paygCardBullets, paygTierHref } from "./payg-block";

describe("<PaygBlock />", () => {
  it("flag OFF renders nothing (today's /pricing)", () => {
    expect(renderToStaticMarkup(<PaygBlock view={PAYG_OFF_VIEW} />)).toBe("");
    expect(renderToStaticMarkup(<PaygBlock view={PAYG_OFF_VIEW} locale="vi" />)).toBe("");
  });

  it("flag ON (G37 D33): one card — the Full Business Report A$9.99 one-off, the break-even line and the analytics beacon", () => {
    const out = renderToStaticMarkup(<PaygBlock view={PAYG_ON_VIEW} />);
    expect(out).toContain('data-testid="payg-card-full"');
    for (const tier of ["snapshot", "verified"]) expect(out).not.toContain(`data-testid="payg-card-${tier}"`);
    expect(out).toContain("Full Business Report");
    expect(out).toContain("A$9.99");
    expect(out).not.toMatch(/A\$19|A\$49|A\$149/);
    expect((out.match(/one-off · inc\. GST/g) ?? []).length).toBe(1);
    expect(out).toContain("Scout (10 Full reports a month included) pays for itself after eight Full reports.");
    expect(out).toContain('data-event="payg_tier_viewed"');
    expect(out).toContain('data-surface="pricing"');
    expect(out).not.toMatch(/limited|hurry|only \d+ left|% off/i);
  });

  it("the Full price comes from platform_config display cents; Verified shows only while its queue is open, with its SLA", () => {
    const view = paygView({ payg_enabled: true, payg_full_cents: 1299, payg_verified_cents: 15900, verified_sla_business_days: 3, payg_verified_max_open: 4 });
    const out = renderToStaticMarkup(<PaygBlock view={view} />);
    expect(out).toContain("A$12.99");
    expect(out).toContain('data-testid="payg-card-verified"');
    expect(out).toContain("A$159");
    expect(out).toContain("Delivered within 3 business days");
    expect(out).toContain('data-testid="payg-verified-signin"');
  });

  it("CTAs go to the review-before-pay entry; Verified signs in first; never Stripe", () => {
    expect(paygTierHref("full")).toBe("/analyze?tier=paid&payg=full");
    expect(paygTierHref("verified")).toBe(`/auth/login?next=${encodeURIComponent("/analyze?tier=paid&payg=verified")}`);
    const out = renderToStaticMarkup(<PaygBlock view={PAYG_ON_VIEW} />);
    expect(out).toContain('href="/analyze?tier=paid&amp;payg=full"');
    expect(out).not.toMatch(/stripe\.com|\/api\/.*checkout/);
  });

  it("the Full card lists what is inside (same list as the review step); Verified lists what it adds over Full", () => {
    expect(paygCardBullets(PAYG_ON_VIEW, "full")).toEqual([...fullReportContents("en")]);
    const verified = paygCardBullets(PAYG_ON_VIEW, "verified");
    expect(verified).toContain("Evidence reviewed by the BlockID team");
    expect(verified).not.toContain("Full PDF");
    expect(verified[verified.length - 1]).toBe("Delivered within 2 business days");
  });

  it("VI locale: Vietnamese labels, VI break-even line, every bullet translated", () => {
    const out = renderToStaticMarkup(<PaygBlock view={PAYG_ON_VIEW} locale="vi" />);
    expect(out).toContain("Trả theo lần dùng");
    expect(out).toContain("tự hoàn vốn sau 8 báo cáo Full.");
    expect(out).toContain("một lần · đã gồm GST");
    expect(out).toContain('data-surface="pricing_vi"');
    for (const tier of ["full", "verified"] as const) {
      const en = paygCardBullets(PAYG_ON_VIEW, tier, "en");
      const vi = paygCardBullets(PAYG_ON_VIEW, tier, "vi");
      en.forEach((line, i) => expect(vi[i], line).not.toBe(line));
    }
  });
});

describe("G37 UI review — the one-off option on /pricing", () => {
  it("PaygOneOffLink: 'Just need one report? Full Business Report A$9.99, one-off →' anchored to the PAYG Full card; nothing while payg is off", () => {
    const out = renderToStaticMarkup(<PaygOneOffLink view={PAYG_ON_VIEW} />);
    expect(out).toContain('href="#payg-full"');
    expect(out).toContain(`Just need one report? Full Business Report ${PAYG_ON_VIEW.full}, one-off`);
    expect(out).toContain("min-h-11");
    expect(renderToStaticMarkup(<PaygOneOffLink view={PAYG_ON_VIEW} locale="vi" />)).toContain("Chỉ cần một báo cáo?");
    expect(renderToStaticMarkup(<PaygOneOffLink view={PAYG_OFF_VIEW} />)).toBe("");
  });

  it("the Full card's button is the primary (navy action) style; the card id is the anchor target", () => {
    const out = renderToStaticMarkup(<PaygBlock view={PAYG_ON_VIEW} />);
    expect(out).toContain('id="payg-full"');
    const cta = out.slice(out.lastIndexOf("<a", out.indexOf('data-cta-id="pricing_payg_full"')), out.indexOf(">", out.indexOf('data-cta-id="pricing_payg_full"')));
    expect(cta).toContain("bg-action");
    expect(cta).toContain("text-on-action");
  });
});
