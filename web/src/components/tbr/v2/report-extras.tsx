// G37-B — web render of the KPI targets table (90-day plan), the competitor
// comparison table (MPC chapter) and the "Valued as at" line. Light
// template, accessible tables (caption + th scope), status in words — never
// colour alone. Hook-free (server + client).

import { competitorOriginLabel, competitorStrings, marketEstimateText } from "@/lib/report-v2/competitor-comparison";
import { formatKpiValue, kpiStrings } from "@/lib/report-v2/kpi-targets";
import type { CompetitorComparison, KpiTarget } from "@/lib/report-v2/schema";
import { cn } from "@/lib/utils";
import { DimChip, zebraRow, type TbrUiLocale } from "./shared";
import { FIGURE_CLASS, STICKY_COL_CLASS, TABLE_MIN_CLASS, TABLE_SCROLL_CLASS, TD_CLASS, TH_CLASS } from "./shared-v3";

/** "Valued as at 12 Dec 2026 (AEDT)" — rendered under the valuation headline. */
export function TbrValuedAsAt({ line, className }: { line: string | null; className?: string }) {
  if (!line) return null;
  return (
    <p data-tbr-valued-as-at className={cn("text-xs font-medium text-secondary", className)}>
      {line}
    </p>
  );
}

export function TbrKpiTargets({ kpis, locale = "en" }: { kpis: KpiTarget[]; locale?: TbrUiLocale }) {
  if (!kpis.length) return null;
  const t = kpiStrings(locale);
  return (
    <div className="space-y-2" data-tbr-kpi-targets>
      <h3 className="text-sm font-semibold text-primary">{t.title}</h3>
      <div className={TABLE_SCROLL_CLASS}>
        <table className={TABLE_MIN_CLASS}>
          <caption className="px-3 py-2 text-left text-xs text-muted">{t.caption}</caption>
          <thead>
            <tr className="bg-surface">
              <th scope="col" className={cn(TH_CLASS, STICKY_COL_CLASS, "min-w-[200px]")}>{t.thKpi}</th>
              <th scope="col" className={cn(TH_CLASS, "min-w-[160px]")}>{t.thCurrent}</th>
              <th scope="col" className={cn(TH_CLASS, "text-right")}>{t.th30}</th>
              <th scope="col" className={cn(TH_CLASS, "text-right")}>{t.th60}</th>
              <th scope="col" className={cn(TH_CLASS, "text-right")}>{t.th90}</th>
              <th scope="col" className={cn(TH_CLASS, "min-w-[220px]")}>{t.thHow}</th>
            </tr>
          </thead>
          <tbody>
            {kpis.map((k, i) => (
              <tr key={k.id} data-tbr-kpi={k.id} data-tbr-kpi-basis={k.basis} className={zebraRow(i)}>
                <th scope="row" className={cn(TD_CLASS, STICKY_COL_CLASS, "text-left font-medium", i % 2 === 1 && "bg-surface-sunken")}>
                  <span className="block">{k.kpi}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5">
                    <DimChip dim={k.dimension} locale={locale} />
                    <span className="text-xs font-normal text-muted">{t.basis[k.basis]}</span>
                  </span>
                </th>
                <td className={TD_CLASS}>
                  {k.current ? (
                    <>
                      <span className={cn("font-semibold", FIGURE_CLASS)}>{formatKpiValue(k.current.value, k.current.unit, locale)}</span>
                      <span className="block text-xs text-muted">{k.current.source}</span>
                    </>
                  ) : (
                    <span data-tbr-kpi-no-data className="text-xs text-secondary">{t.noData(k.collectVia)}</span>
                  )}
                </td>
                <td className={cn(TD_CLASS, FIGURE_CLASS, "text-right")}>{formatKpiValue(k.target30, k.unit, locale)}</td>
                <td className={cn(TD_CLASS, FIGURE_CLASS, "text-right")}>{formatKpiValue(k.target60, k.unit, locale)}</td>
                <td className={cn(TD_CLASS, FIGURE_CLASS, "text-right")}>{formatKpiValue(k.target90, k.unit, locale)}</td>
                <td className={cn(TD_CLASS, "text-xs text-secondary")}>
                  {k.howToMeasure}
                  <span className="mt-1 block text-muted">{k.rationale}</span>
                  {k.linkedStep ? <span className="mt-1 block text-muted">{t.tracks(k.linkedStep)}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TbrCompetitorTable({ table, locale = "en" }: { table: CompetitorComparison; locale?: TbrUiLocale }) {
  const t = competitorStrings(locale);
  return (
    <div className="space-y-2" data-tbr-competitors={table.rows.length ? "rows" : "empty"}>
      <h3 className="text-sm font-semibold text-primary">{t.title}</h3>
      {table.rows.length > 0 ? (
        <div className={TABLE_SCROLL_CLASS}>
          <table className={cn(TABLE_MIN_CLASS, "min-w-[760px]")}>
            <caption className="px-3 py-2 text-left text-xs text-muted">{t.caption}</caption>
            <thead>
              <tr className="bg-surface">
                <th scope="col" className={cn(TH_CLASS, STICKY_COL_CLASS, "min-w-[160px]")}>{t.thName}</th>
                <th scope="col" className={cn(TH_CLASS, "min-w-[180px]")}>{t.thPositioning}</th>
                <th scope="col" className={TH_CLASS}>{t.thPricing}</th>
                <th scope="col" className={cn(TH_CLASS, "min-w-[140px]")}>{t.thStrengths}</th>
                <th scope="col" className={cn(TH_CLASS, "min-w-[140px]")}>{t.thWeaknesses}</th>
                <th scope="col" className={TH_CLASS}>{t.thSource}</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => (
                <tr key={r.name} data-tbr-competitor={r.origin} className={zebraRow(i)}>
                  <th scope="row" className={cn(TD_CLASS, STICKY_COL_CLASS, "text-left font-medium", i % 2 === 1 && "bg-surface-sunken")}>
                    <span className="block">{r.name}</span>
                    <span className={cn("mt-1 inline-block rounded-md border px-1.5 py-0.5 text-xs font-normal", r.verified ? "border-brand-navy/40 text-primary" : "border-line-subtle text-muted")}>
                      {r.verified ? "✓ " : ""}
                      {competitorOriginLabel(r.origin, locale)}
                    </span>
                  </th>
                  <td className={cn(TD_CLASS, "text-secondary")}>{r.positioning ?? t.none}</td>
                  <td className={cn(TD_CLASS, "text-secondary")}>
                    {r.pricing ? <span className={FIGURE_CLASS}>{r.pricing}</span> : <span className="text-xs text-muted">{t.notPublic}</span>}
                    {r.funding ? <span className="mt-1 block text-xs text-muted">{r.funding}</span> : null}
                  </td>
                  <td className={cn(TD_CLASS, "text-secondary")}>{r.strengths.length ? r.strengths.join("; ") : t.none}</td>
                  <td className={cn(TD_CLASS, "text-secondary")}>{r.weaknesses.length ? r.weaknesses.join("; ") : t.none}</td>
                  <td className={TD_CLASS}>
                    {r.sourceUrl ? (
                      <a href={r.sourceUrl} rel="noopener noreferrer nofollow" target="_blank" className="text-xs font-medium text-action underline-offset-2 hover:underline">
                        {t.sourceLink}
                        <span className="sr-only"> ({new URL(r.sourceUrl).hostname})</span>
                      </a>
                    ) : (
                      <span className="text-xs text-muted">{t.none}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p data-tbr-competitors-empty className="text-sm text-secondary">
          {t.empty}
        </p>
      )}
      {table.marketEstimates?.length ? (
        <p data-tbr-market-estimates className="text-xs text-secondary">
          <span className="font-semibold text-primary">{t.marketEstimateLabel}:</span> {table.marketEstimates.map(marketEstimateText).join("; ")}
        </p>
      ) : null}
      {table.nextAction ? (
        <p data-tbr-competitors-next className="text-xs text-secondary">
          <span className="font-semibold text-primary">{t.nextAction}:</span> {table.nextAction}
        </p>
      ) : null}
    </div>
  );
}
