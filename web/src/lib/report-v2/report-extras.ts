// G37-B — the three blocks the founder requires on every Full report, attached
// once at generation (orchestrator) to the finished ReportV2:
//   valuation.asOf               "Valued as at <date> (AEST/AEDT)"
//   actionPlan.kpiTargets        KPI & 30/60/90-day targets (90-day plan)
//   chapter:mpc competitorComparison   competitor / alternative table
// Each block is schema-checked on its own and skipped when invalid, so an
// extra can never turn a valid report into one the validator rejects.
// Never throws; existing values are kept (idempotent).

import type { MarketResearchResult } from "@/lib/research/market-research-contract";
import { buildCompetitorComparison } from "./competitor-comparison";
import { buildKpiTargets } from "./kpi-targets";
import { competitorComparisonSchema, isValuationAvailable, kpiTargetSchema, type ReportV2 } from "./schema";
import { sydneyIsoDate } from "./valuation-as-of";

export interface ReportExtrasContext {
  marketResearch?: MarketResearchResult | null;
  competitiveResearch?: Record<string, unknown> | null;
  submittedText?: string | null;
}

export function withReportExtras(report: ReportV2, ctx: ReportExtrasContext = {}): ReportV2 {
  try {
    let out = report;
    const v = out.valuation;
    if (isValuationAvailable(v) && !v.asOf) {
      const asOf = sydneyIsoDate(out.generatedAt);
      if (asOf) out = { ...out, valuation: { ...v, asOf } };
    }
    if (!out.actionPlan.kpiTargets) {
      const kpis = buildKpiTargets(out).filter((k) => kpiTargetSchema.safeParse(k).success);
      if (kpis.length) out = { ...out, actionPlan: { ...out.actionPlan, kpiTargets: kpis } };
    }
    const mpcIdx = out.dimensions.findIndex((d) => d.dim === "mpc");
    if (mpcIdx >= 0 && !out.dimensions[mpcIdx].competitorComparison) {
      const table = buildCompetitorComparison({
        marketResearch: ctx.marketResearch ?? out.appendix.marketResearch ?? null,
        competitiveResearch: ctx.competitiveResearch ?? null,
        startupName: out.cover.startupName,
        submittedText: ctx.submittedText ?? null,
        locale: out.locale,
      });
      if (competitorComparisonSchema.safeParse(table).success) {
        const dimensions = out.dimensions.map((d, i) => (i === mpcIdx ? { ...d, competitorComparison: table } : d));
        out = { ...out, dimensions };
      }
    }
    return out;
  } catch (err) {
    console.warn("[report-v2] report extras skipped:", err instanceof Error ? err.message : String(err));
    return report;
  }
}
