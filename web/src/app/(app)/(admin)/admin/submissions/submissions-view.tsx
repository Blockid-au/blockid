// /admin/submissions view (G39-C). Server-rendered, no client state: the
// period picker is a plain GET form (works without JS, CSP-safe), the CSV
// link carries the same query. Light template, dark ink; e-mails arrive
// masked from the builder.

import { ClipboardList, Download } from "lucide-react";
import { AdminLayout } from "@/components/admin/admin-layout";
import {
  BILLING_LABELS,
  KIND_LABELS,
  STATUS_LABELS,
  SUBMISSION_KINDS,
  SUBMISSION_STATUSES,
  type SubmissionsReport,
} from "@/lib/admin/submissions-report";
import { aiCostText, fmtAud, fmtDuration, fmtUsd, fmtWhen, valuationText } from "@/lib/admin/submissions-report-render";

const FIELD =
  "h-10 rounded-lg border border-surface-300 bg-white px-2 text-sm text-ink-800 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-navy/30";
const BTN =
  "inline-flex h-10 items-center gap-1.5 rounded-lg border border-surface-300 bg-white px-3 text-sm font-medium text-ink-700 hover:bg-surface-100 focus:outline-none focus:ring-2 focus:ring-brand-navy/40";

const STATUS_CLASS: Record<string, string> = {
  done: "bg-green-100 text-green-800",
  partial: "bg-amber-100 text-amber-800",
  failed: "bg-red-100 text-red-800",
  refunded: "bg-red-100 text-red-800",
  abandoned: "bg-surface-100 text-ink-600",
  in_progress: "bg-sky-100 text-sky-800",
  preview: "bg-surface-100 text-ink-600",
};

export interface SubmissionsViewProps {
  user: { email: string; displayName: string | null };
  report: SubmissionsReport;
  /** The query the page was rendered with (re-used by the CSV link). */
  query: { range: string; week: string | null; internal: boolean };
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-surface-300 bg-white p-4" data-testid="submissions-tile">
      <p className="text-xs font-medium uppercase tracking-wide text-ink-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-ink-800">{value}</p>
      <p className="mt-1 text-xs text-ink-600">{sub}</p>
    </div>
  );
}

export function exportHref(query: SubmissionsViewProps["query"]): string {
  const p = new URLSearchParams({ range: query.range });
  if (query.range === "week" && query.week) p.set("week", query.week);
  if (query.internal) p.set("internal", "1");
  return `/api/admin/submissions/export?${p.toString()}`;
}

export function SubmissionsView({ user, report, query }: SubmissionsViewProps) {
  const t = report.totals;
  const excluded = report.excluded.qa + report.excluded.internal;
  const kinds = SUBMISSION_KINDS.filter((k) => t.byKind[k] > 0).map((k) => `${t.byKind[k]} ${KIND_LABELS[k].toLowerCase()}`).join(" · ");
  const statuses = SUBMISSION_STATUSES.filter((s) => t.byStatus[s] > 0).map((s) => `${STATUS_LABELS[s]} ${t.byStatus[s]}`).join(" · ");

  return (
    <AdminLayout user={user}>
      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">Admin</p>
            <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold text-ink-800">
              <ClipboardList strokeWidth={1.75} className="h-6 w-6 text-brand-600" aria-hidden="true" /> Submissions
            </h1>
            <p className="mt-1 text-sm text-ink-600">
              Every valuation and business-report submission: status, revenue, AI cost, run time and what was submitted.
              The same report is e-mailed to the ops mailbox every Monday morning (Sydney).
            </p>
          </div>
          <a href={exportHref(query)} className={BTN} download data-testid="submissions-export">
            <Download className="h-4 w-4" aria-hidden="true" /> Download CSV
          </a>
        </header>

        <form method="get" action="/admin/submissions" className="flex flex-wrap items-end gap-3" aria-label="Choose period">
          <div>
            <label htmlFor="submissions-range" className="block text-xs font-medium text-ink-700">Period</label>
            <select id="submissions-range" name="range" defaultValue={query.range} className={FIELD}>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="week">Sydney week (Mon–Sun)</option>
            </select>
          </div>
          <div>
            <label htmlFor="submissions-week" className="block text-xs font-medium text-ink-700">Week of (for “Sydney week”)</label>
            <input id="submissions-week" name="week" type="date" defaultValue={report.period.weekStart ?? query.week ?? ""} className={FIELD} />
          </div>
          <label className="flex h-10 items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" name="internal" value="1" defaultChecked={query.internal} className="h-4 w-4" />
            Include QA / internal{excluded ? ` (${excluded})` : ""}
          </label>
          <button type="submit" className={BTN}>Show</button>
        </form>

        <p className="text-sm text-ink-600" data-testid="submissions-period">
          {report.period.label} · {fmtWhen(report.period.from)} → {fmtWhen(report.period.to)} Sydney
          {excluded && !report.includeInternal ? ` · ${excluded} QA / internal row${excluded === 1 ? "" : "s"} hidden` : ""}
        </p>

        {report.warnings.length > 0 && (
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Some data could not be read: {report.warnings.join(" · ")}
          </p>
        )}

        <section aria-label="Totals" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Tile label="Submissions" value={String(t.submissions)} sub={kinds || "none"} />
          <Tile label="People" value={String(t.people.identified + t.people.anonymous)} sub={`${t.people.identified} with e-mail · ${t.people.anonymous} anonymous`} />
          <Tile
            label="Revenue"
            value={fmtAud(t.revenueAudCents)}
            sub={`${t.byBilling.paid} paid · ${t.byBilling.free} free · ${t.byBilling.account} account${t.refundedAudCents ? ` · ${fmtAud(t.refundedAudCents)} refunded` : ""}`}
          />
          <Tile
            label="AI cost"
            value={fmtUsd(t.ai.totalUsd)}
            sub={`avg ${fmtUsd(t.ai.avgPerReportUsd)} / report (${t.ai.costedReports}) · ${t.ai.unknownCount} unknown${t.ai.ledgerUsd !== null ? ` · ledger ${fmtUsd(t.ai.ledgerUsd)}` : ""}`}
          />
          <Tile label="Run time" value={`p50 ${fmtDuration(t.duration.p50Sec)}`} sub={`p90 ${fmtDuration(t.duration.p90Sec)} · ${t.duration.n} delivered runs`} />
          <Tile label="Failures" value={String(t.failures)} sub={statuses || "no submissions"} />
        </section>

        <div className="overflow-x-auto rounded-xl border border-surface-300 bg-white">
          <table className="min-w-full text-left text-sm">
            <caption className="sr-only">Submissions in {report.period.label}</caption>
            <thead className="bg-surface-100 text-xs uppercase tracking-wide text-ink-600">
              <tr>
                <th scope="col" className="px-3 py-2">When (Sydney)</th>
                <th scope="col" className="px-3 py-2">Business</th>
                <th scope="col" className="px-3 py-2">Kind</th>
                <th scope="col" className="px-3 py-2">Status</th>
                <th scope="col" className="px-3 py-2">Valuation</th>
                <th scope="col" className="px-3 py-2">AI cost</th>
                <th scope="col" className="px-3 py-2">Took</th>
                <th scope="col" className="px-3 py-2">Paid</th>
                <th scope="col" className="px-3 py-2">Customer</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-200">
              {report.rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-6 text-center text-ink-600">No submissions in this period.</td>
                </tr>
              )}
              {report.rows.map((r) => (
                <tr key={`${r.source}:${r.id}`} className="align-top" data-testid="submission-row">
                  <td className="whitespace-nowrap px-3 py-2 text-ink-600">{fmtWhen(r.createdAt)}</td>
                  <td className="max-w-md px-3 py-2">
                    <p className="font-medium text-ink-800">{r.title}</p>
                    {r.websiteHost && <p className="text-xs text-brand-600">{r.websiteHost}</p>}
                    {r.summary && <p className="mt-1 text-xs text-ink-600">{r.summary}</p>}
                    {r.inputType && <p className="mt-1 text-xs text-ink-500">Input: {r.inputType}</p>}
                  </td>
                  <td className="px-3 py-2 text-ink-700">
                    {KIND_LABELS[r.kind]}
                    <p className="text-xs text-ink-500">{r.product} · {BILLING_LABELS[r.billing]}</p>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[r.status] ?? ""}`}>{STATUS_LABELS[r.status]}</span>
                    {r.flag && <span className="ml-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">{r.flag}</span>}
                  </td>
                  <td className="px-3 py-2 text-ink-700">{valuationText(r)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-ink-700">{aiCostText(r)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-ink-700">{fmtDuration(r.durationSec)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-ink-700">{r.paidAudCents !== null ? fmtAud(r.paidAudCents) : "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-ink-600">{r.emailMasked ?? "anonymous"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="text-xs text-ink-500">
          AI cost “pipeline” = the run’s own telemetry; “est.” = ai_runs ledger rows inside the run’s time window (same user);
          “unknown” = not recorded. The ledger figure is every AI call in the period, whoever made it. Valuation shows the stored
          CFO consensus only — SVI-based ranges are never shown. Summaries are the stored report text, not regenerated.
        </p>
      </div>
    </AdminLayout>
  );
}
