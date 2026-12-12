// G37-B — web render: KPI table (90-day plan), competitor table (MPC),
// "Valued as at" (valuation section + page-1 tile); free / snapshot cuts
// render none of the new tables.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sampleMarketResearch } from "@/lib/research/market-research-fixtures";
import { demoReportV2 } from "@/lib/report-v2/fixtures";
import { withReportExtras } from "@/lib/report-v2/report-extras";
import { projectReportForTier } from "@/lib/report-v2/tier-projection";
import { TbrReportV2 } from "./report";

const research = {
  ...sampleMarketResearch(),
  knowledge: {
    competitors: [{ name: "Afterpay", homepage: "https://afterpay.com/", verified: true, matchedOn: "title" as const, positioning: "Buy-now-pay-later", strengths: ["Strong brand"], weaknesses: ["BNPL only"] }],
    marketSize: [{ value: 30, unit: "billion", currency: "AUD", year: 2023, geography: "Australia", basis: "model_knowledge_unverified" as const }],
  },
};
const report = () => withReportExtras({ ...demoReportV2(), generatedAt: "2026-12-12T01:00:00.000Z" }, {
  marketResearch: research,
  competitiveResearch: { competitors: [{ name: "Zeller", note: "Terminals and business banking", strengths: ["Free terminal"], weaknesses: ["Newer brand"] }] },
});

describe("TbrReportV2 — G37-B blocks", () => {
  it("Full: KPI table + competitor table (accessible) + valued-as-at on the section and the tile", () => {
    const html = renderToStaticMarkup(<TbrReportV2 report={report()} />);
    expect(html).toContain("data-tbr-kpi-targets");
    expect(html).toMatch(/<caption[^>]*>KPIs that track the 90-day plan/);
    expect(html).toMatch(/<th scope="col"[^>]*>Current<\/th>/);
    expect(html).toMatch(/<th scope="row"/);
    expect(html).toContain("data-tbr-kpi-no-data");
    expect(html).toContain('data-tbr-competitors="rows"');
    expect(html).toContain('data-tbr-competitor="public_source"');
    expect(html).toContain('data-tbr-competitor="official_site"');
    expect(html).toContain('data-tbr-competitor="ai_identified"');
    expect(html).toContain("AI-identified, unverified");
    expect(html).toContain('href="https://afterpay.com/"');
    expect(html).toContain("Market size — AI model estimate, unverified, not used in the valuation");
    expect(html).toContain("data-tbr-valued-as-at");
    expect(html).toContain("data-tbr-valued-as-at-tile");
    expect(html).toContain("Valued as at 12 Dec 2026 (AEDT)");
  });

  it("free and snapshot cuts render no KPI / competitor table", () => {
    for (const tier of ["free", "snapshot"] as const) {
      const html = renderToStaticMarkup(<TbrReportV2 report={projectReportForTier(report(), tier)} />);
      expect(html, tier).not.toContain("data-tbr-kpi-targets");
      expect(html, tier).not.toContain("data-tbr-competitors");
    }
  });

  it("an empty table prints the honest state with its next action", () => {
    const r = withReportExtras({ ...demoReportV2(), generatedAt: "2026-12-12T01:00:00.000Z" }, { marketResearch: null, competitiveResearch: null });
    const html = renderToStaticMarkup(<TbrReportV2 report={r} />);
    expect(html).toContain('data-tbr-competitors="empty"');
    expect(html).toContain("No verified competitors found.");
    expect(html).toContain("data-tbr-competitors-next");
  });
});
