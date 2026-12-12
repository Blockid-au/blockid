// G37-B — valuation "as at", KPI targets and the competitor table: schema,
// builder defaults, truth rules and the tier projections (no leak).
import { describe, expect, it } from "vitest";
import { sampleMarketResearch } from "@/lib/research/market-research-fixtures";
import type { MarketResearchResult } from "@/lib/research/market-research-contract";
import { buildCompetitorComparison, COMPETITOR_ROWS_MAX } from "./competitor-comparison";
import { demoReportV2, freeFixtureReportV2, preRevenueFixtureReportV2 } from "./fixtures";
import { buildKpiTargets, formatKpiValue, KPI_TARGETS_MAX } from "./kpi-targets";
import { estimatePages } from "./page-estimate";
import { withReportExtras } from "./report-extras";
import { competitorComparisonSchema, isReportV2, isValuationAvailable, kpiTargetSchema, unavailableValuation, type ReportV2 } from "./schema";
import { lockedBodyLeaks, projectReportForTier } from "./tier-projection";
import { reportValuedAsAtLine, sydneyIsoDate, sydneyZoneLabel, valuedAsAtLine } from "./valuation-as-of";

const knowledgeResearch = (): MarketResearchResult => ({
  ...sampleMarketResearch({ status: "found", retrieval: "deepinfra_knowledge", sources: [], facts: { marketSize: [], competitors: [], comparables: [] } }),
  knowledge: {
    competitors: [
      { name: "Afterpay", homepage: "https://afterpay.com/", verified: true, matchedOn: "title", positioning: "Buy-now-pay-later for shoppers", strengths: ["Strong brand"], weaknesses: ["BNPL only"] },
      { name: "Square (Block)", homepage: null, verified: false, matchedOn: null, positioning: "POS and payments", strengths: [], weaknesses: [] },
    ],
    marketSize: [{ value: 30, unit: "billion", currency: "AUD", year: 2023, geography: "Australia", basis: "model_knowledge_unverified" }],
  },
});

const competitiveResearch = {
  competitors: [
    { name: "BetaPay", note: "Merchant payments for SMEs", strengths: ["Large merchant base"], weaknesses: ["Charges 2.9% per sale"] },
    { name: "Zeller", note: "Business banking + terminals", strengths: ["Free terminal"], weaknesses: ["Newer brand"] },
    { name: "Acme Pay", note: "self" },
    { name: "LocalCo", note: "Pays 3x faster" },
  ],
};

describe("valuation as at (Australia/Sydney)", () => {
  it("dates the instant in Sydney and labels AEST / AEDT by the date", () => {
    expect(sydneyIsoDate("2026-12-11T14:30:00Z")).toBe("2026-12-12");
    expect(sydneyZoneLabel("2026-12-12")).toBe("AEDT");
    expect(sydneyZoneLabel("2026-06-12")).toBe("AEST");
    expect(valuedAsAtLine("2026-12-12")).toBe("Valued as at 12 Dec 2026 (AEDT)");
    expect(valuedAsAtLine("2026-06-03", "vi")).toBe("Định giá tại ngày 3/6/2026 (AEST)");
    expect(sydneyIsoDate("nope")).toBeNull();
  });

  it("stored asOf wins; a pre-G37 document falls back to its generation date; unavailable → null", () => {
    const r = demoReportV2();
    expect(reportValuedAsAtLine(r)).toBe(valuedAsAtLine(sydneyIsoDate(r.generatedAt)!));
    const stamped = withReportExtras({ ...r, generatedAt: "2026-12-12T01:00:00.000Z" });
    expect(isValuationAvailable(stamped.valuation) && stamped.valuation.asOf).toBe("2026-12-12");
    const un: ReportV2 = { ...r, valuation: unavailableValuation("valuation_failed", r.generatedAt) };
    expect(reportValuedAsAtLine(un)).toBeNull();
    expect(withReportExtras(un).valuation).toEqual(un.valuation);
  });
});

describe("KPI targets", () => {
  it("revenue measured → MRR stepped from the current value; every row schema-valid; current only from this document", () => {
    const r = demoReportV2();
    const kpis = buildKpiTargets(r);
    expect(kpis.length).toBeGreaterThanOrEqual(5);
    expect(kpis.length).toBeLessThanOrEqual(KPI_TARGETS_MAX);
    for (const k of kpis) expect(kpiTargetSchema.safeParse(k).success, k.id).toBe(true);
    const mrr = kpis.find((k) => k.id === "mrr");
    if (isValuationAvailable(r.valuation) && r.valuation.inputs && r.valuation.inputs.revenueSource !== "none" && r.valuation.inputs.mrrAud > 0) {
      expect(mrr).toBeDefined();
      expect(mrr!.current!.value).toBe(Math.round(r.valuation.inputs.mrrAud));
      expect(mrr!.basis).toBe("from_current");
      expect(mrr!.target30).toBeLessThan(mrr!.target60);
      expect(mrr!.target60).toBeLessThan(mrr!.target90);
    }
    // Every suggested row has no measured value and says how to collect one.
    for (const k of kpis.filter((x) => x.basis === "suggested")) {
      expect(k.current).toBeNull();
      expect(k.collectVia).toBeTruthy();
    }
  });

  it("pre-revenue → paying customers (suggested), never an invented MRR", () => {
    const r = preRevenueFixtureReportV2();
    const kpis = buildKpiTargets(r);
    expect(kpis.some((k) => k.id === "mrr")).toBe(false);
    expect(kpis.find((k) => k.id === "paying_customers")).toMatchObject({ current: null, basis: "suggested" });
  });

  it("the plan-lift row adds the plan's lift to the measured chapter score, capped at 100", () => {
    const r = demoReportV2();
    const lift = buildKpiTargets(r).find((k) => k.basis === "plan_lift");
    if (lift) {
      const ch = r.dimensions.find((d) => d.dim === lift.dimension)!;
      expect(lift.current!.value).toBe(Math.round(ch.score));
      expect(lift.target90).toBeGreaterThanOrEqual(lift.target30);
      expect(lift.target90).toBeLessThanOrEqual(100);
    }
  });

  it("formats values by unit", () => {
    expect(formatKpiValue(12400, "aud")).toBe("A$12,400");
    expect(formatKpiValue(2.5, "percent")).toBe("2.5%");
    expect(formatKpiValue(12, "months")).toBe("12 months");
    expect(formatKpiValue(62, "points")).toBe("62 pts");
  });
});

describe("competitor comparison", () => {
  it("Brave facts → verified public_source rows with the source URL and quoted figures only", () => {
    const t = buildCompetitorComparison({ marketResearch: sampleMarketResearch(), startupName: "Acme Pay" });
    expect(t.rows[0]).toMatchObject({ name: "BetaPay", verified: true, origin: "public_source", sourceUrl: "https://www.startupdaily.net/acme-pay-series-a", funding: "A$30 million", pricing: null });
    expect(t.nextAction).toBeNull();
    expect(competitorComparisonSchema.safeParse(t).success).toBe(true);
  });

  it("knowledge path → homepage-verified rows (official_site), unread names unverified with NO url, model market size labelled", () => {
    const t = buildCompetitorComparison({ marketResearch: knowledgeResearch(), competitiveResearch, startupName: "Acme Pay", submittedText: "We compete with Zeller on fees." });
    const by = Object.fromEntries(t.rows.map((r) => [r.name, r]));
    expect(by.Afterpay).toMatchObject({ verified: true, origin: "official_site", sourceUrl: "https://afterpay.com/" });
    expect(by["Square (Block)"]).toMatchObject({ verified: false, origin: "ai_identified", sourceUrl: null, pricing: null });
    expect(by.Zeller).toMatchObject({ verified: false, origin: "founder_input", sourceUrl: null });
    expect(by.BetaPay).toMatchObject({ verified: false, origin: "ai_identified" });
    // A line carrying a figure is dropped (no invented metric), the business never lists itself.
    expect(by.BetaPay.weaknesses).toEqual([]);
    expect(by.LocalCo.positioning).toBeNull();
    expect(by["Acme Pay"]).toBeUndefined();
    expect(t.rows.length).toBeLessThanOrEqual(COMPETITOR_ROWS_MAX);
    expect(t.rows.map((r) => r.origin)).toEqual([...t.rows.map((r) => r.origin)].sort((a, b) => ["public_source", "official_site", "founder_input", "ai_identified"].indexOf(a) - ["public_source", "official_site", "founder_input", "ai_identified"].indexOf(b)));
    expect(t.marketEstimates).toEqual([{ value: 30, unit: "billion", currency: "AUD", year: 2023, geography: "Australia" }]);
    expect(competitorComparisonSchema.safeParse(t).success).toBe(true);
  });

  it("nothing found → empty rows + an honest next action", () => {
    const t = buildCompetitorComparison({ marketResearch: null, competitiveResearch: null });
    expect(t).toMatchObject({ rows: [], researchStatus: "not_run" });
    expect(t.nextAction).toMatch(/add your 3 main competitors with a public link each/);
    expect(competitorComparisonSchema.safeParse(t).success).toBe(true);
  });

  it("the schema refuses a verified row without a fetched URL and a price on an unverified row", () => {
    const row = { name: "X Co", positioning: null, pricing: null, strengths: [], weaknesses: [], sourceUrl: null, verified: true, origin: "official_site" };
    expect(competitorComparisonSchema.safeParse({ rows: [row], researchStatus: "found", nextAction: null }).success).toBe(false);
    expect(competitorComparisonSchema.safeParse({ rows: [{ ...row, verified: false, origin: "ai_identified", pricing: "A$9/mo" }], researchStatus: "found", nextAction: null }).success).toBe(false);
  });
});

describe("withReportExtras + projections", () => {
  const extras = () => withReportExtras({ ...demoReportV2(), generatedAt: "2026-12-12T01:00:00.000Z" }, { marketResearch: knowledgeResearch(), competitiveResearch });

  it("attaches all three blocks; the document stays schema-valid; idempotent", () => {
    const r = extras();
    expect(isReportV2(r)).toBe(true);
    expect(r.actionPlan.kpiTargets?.length).toBeGreaterThanOrEqual(5);
    expect(r.dimensions.find((d) => d.dim === "mpc")!.competitorComparison!.rows.length).toBeGreaterThan(0);
    expect(r.dimensions.filter((d) => d.competitorComparison)).toHaveLength(1);
    expect(withReportExtras(r)).toEqual(r);
  });

  it("full / verified keep the blocks; free and snapshot carry none of them (no leak)", () => {
    const r = extras();
    expect(projectReportForTier(r, "full").actionPlan.kpiTargets).toBeDefined();
    for (const tier of ["free", "snapshot"] as const) {
      const p = projectReportForTier(r, tier);
      expect(p.actionPlan.kpiTargets, tier).toBeUndefined();
      expect(p.dimensions.some((d) => d.competitorComparison), tier).toBe(false);
      expect(lockedBodyLeaks(p), tier).toEqual([]);
      expect(isReportV2(p), tier).toBe(true);
    }
    expect(projectReportForTier(r, "snapshot").valuation.status).toBe("unavailable");
  });

  it("lockedBodyLeaks flags a KPI table / competitor table left on a free payload", () => {
    const p = projectReportForTier(extras(), "free");
    const leaked: ReportV2 = { ...p, actionPlan: { ...p.actionPlan, kpiTargets: extras().actionPlan.kpiTargets }, dimensions: extras().dimensions };
    expect(lockedBodyLeaks(leaked)).toEqual(expect.arrayContaining(["actionPlan.kpiTargets", "dimensions.mpc.competitorComparison"]));
  });

  it("the page estimate counts the new tables on the Full report only", () => {
    const base = { ...demoReportV2(), generatedAt: "2026-12-12T01:00:00.000Z" };
    expect(estimatePages(extras()).pages).toBeGreaterThan(estimatePages(base).pages);
    const free = withReportExtras(freeFixtureReportV2(), { marketResearch: knowledgeResearch() });
    const freeBase = freeFixtureReportV2();
    expect(estimatePages(free).pages).toBe(estimatePages(freeBase).pages);
  });
});
