// /admin/traffic view. Server-rendered, no client state: ranges are links, the
// chart's tooltips are CSS (hover + keyboard focus), every chart has its table.
// Paths, referrers and UTM values are visitor-controlled: rendered as text only.

import * as React from "react";
import Link from "next/link";
import { AdminLayout } from "@/components/admin/admin-layout";
import type { GA4Report } from "@/lib/google-analytics";
import { KIND_LABELS, STATUS_LABELS, SUBMISSION_KINDS, SUBMISSION_STATUSES } from "@/lib/admin/submissions-report";
import { fmtAud } from "@/lib/admin/submissions-report-render";
import { ATTEMPT_OUTCOMES, IDENTITY_LEVELS, type IdentityLevel, type Share, type TrendPoint, type WebTraffic } from "@/lib/admin/traffic/aggregate";
import { n, NOT_ENABLED, pct, secs, show, sydneyWhen, trackingNote, UNAVAILABLE } from "@/lib/admin/traffic/format";
import type { TrafficReport } from "@/lib/admin/traffic/load";
import { TRAFFIC_RANGES, trafficHref } from "@/lib/admin/traffic/period";
import type { Read } from "@/lib/admin/traffic/query";

const CARD = "rounded-xl border border-surface-300 bg-white p-4";
const RANGE_LABEL = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" } as const;
const LEVEL_LABEL: Record<IdentityLevel, string> = {
  account: "Signed in",
  visitor: "Accepted the analytics cookie",
  day: "Not recognisable on another day",
};

export interface TrafficViewProps {
  user: { email: string; displayName: string | null };
  report: TrafficReport;
  ga: { configured: boolean; report: GA4Report | null };
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className={CARD}>
      <h2 className="text-base font-semibold text-ink-800">{title}</h2>
      {note && <p className="mt-1 text-sm text-ink-600">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  const missing = value === NOT_ENABLED || value === UNAVAILABLE;
  return (
    <div className={CARD} data-testid="traffic-tile">
      <p className="text-sm text-ink-600">{label}</p>
      <p className={missing ? "mt-1 text-lg font-medium text-ink-600" : "mt-1 text-2xl font-semibold text-ink-800"}>{value}</p>
      <p className="mt-1 text-xs text-ink-600">{sub}</p>
    </div>
  );
}

function Table({ caption, head, rows, empty }: { caption: string; head: string[]; rows: (string | number)[][]; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-ink-600">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-xs text-ink-600">
          <tr>{head.map((h, i) => <th key={h} scope="col" className={`whitespace-nowrap px-2 py-1.5 font-medium ${i ? "text-right" : ""}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-surface-200">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={j ? "whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-ink-700" : "max-w-xs break-words px-2 py-1.5 text-ink-800"}>
                  {typeof c === "number" ? n(c) : c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One series, one axis: views and visitor-days are two charts, not two scales. */
function Columns({ title, points, pick, unit }: { title: string; points: TrendPoint[]; pick: (p: TrendPoint) => number; unit: string }) {
  const max = Math.max(1, ...points.map(pick));
  const every = Math.ceil(points.length / 6);
  return (
    <figure>
      <figcaption className="flex justify-between text-sm text-ink-700">
        <span>{title}</span>
        <span className="text-xs text-ink-600">highest {n(Math.max(0, ...points.map(pick)))}</span>
      </figcaption>
      <div className="mt-2 flex h-32 items-end gap-0.5 border-b border-surface-300">
        {points.map((p, i) => {
          const v = pick(p);
          const text = `${p.label}: ${n(v)} ${unit}`;
          const side = i < points.length / 3 ? "left-0" : i > (points.length * 2) / 3 ? "right-0" : "left-1/2 -translate-x-1/2";
          return (
            <div key={p.key} role="img" aria-label={text} tabIndex={0} className="group relative flex h-full flex-1 items-end justify-center rounded-t focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy/40">
              <div className="w-full max-w-6 rounded-t bg-brand-600 group-hover:bg-brand-800 group-focus:bg-brand-800" style={{ height: v ? `${Math.max(2, (v / max) * 100)}%` : 0 }} />
              <span aria-hidden="true" className={`pointer-events-none absolute top-0 z-10 hidden whitespace-nowrap rounded-md border border-surface-300 bg-white px-2 py-1 text-xs text-ink-800 shadow-sm group-hover:block group-focus:block ${side}`}>
                {text}
              </span>
            </div>
          );
        })}
      </div>
      <div aria-hidden="true" className="mt-1 flex gap-0.5 text-[11px] text-ink-600">
        {points.map((p, i) => <span key={p.key} className="relative h-4 flex-1">{i % every === 0 && <span className="absolute left-0 whitespace-nowrap">{p.label}</span>}</span>)}
      </div>
    </figure>
  );
}

function Missing({ read, what }: { read: Read<unknown>; what: string }) {
  if (read.state === "ok") return null;
  return (
    <p className="text-sm text-ink-600">
      {read.state === "not_enabled" ? `${NOT_ENABLED}: ${what} appears here once visit tracking records its first page.` : `${UNAVAILABLE}: ${read.error}`}
    </p>
  );
}

function Funnel({ report }: { report: TrafficReport }) {
  const known = report.funnel.map((s) => s.count ?? 0);
  const max = Math.max(1, ...known);
  return (
    <ol className="space-y-2">
      {report.funnel.map((s) => (
        <li key={s.key} className="grid grid-cols-[9rem_1fr] items-center gap-x-3 sm:grid-cols-[13rem_1fr_9rem]" data-testid={`funnel-${s.key}`}>
          <span className="text-sm text-ink-800">{s.label}</span>
          <span className="hidden h-4 sm:block">{s.count ? <span className="block h-4 rounded-r bg-brand-600" style={{ width: `${Math.max(1, (s.count / max) * 100)}%` }} /> : null}</span>
          <span className="text-right text-sm tabular-nums text-ink-700">{s.count === null ? "no data" : `${n(s.count)} ${s.unit}`}</span>
        </li>
      ))}
    </ol>
  );
}

const shareRows = (list: Share[], total: number, limit: number) => list.slice(0, limit).map((s) => [s.key, s.visitorDays, pct(s.visitorDays, total), s.views]);

function WebSections({ w }: { w: WebTraffic }) {
  return (
    <>
      <Section title="Visits over time" note="Sydney time. The current day or hour is still filling.">
        <div className="grid gap-6 lg:grid-cols-2">
          <Columns title="Page views" points={w.trend} pick={(p) => p.views} unit="page views" />
          <Columns title="Visitor-days" points={w.trend} pick={(p) => p.visitorDays} unit="visitor-days" />
        </div>
        <details className="mt-3 text-sm text-ink-700">
          <summary className="cursor-pointer">Show as a table</summary>
          <Table caption="Visits over time" head={["When", "Page views", "Visitor-days"]} rows={w.trend.map((p) => [p.label, p.views, p.visitorDays])} empty="No visits." />
        </details>
      </Section>

      <Section title="How well we recognise visitors" note="Only the first two groups can be seen coming back. The third is counted per day: the same person on two days is two visitor-days.">
        <Table
          caption="Traffic by identity level"
          head={["Visitor", "Visitor-days", "Share", "Page views", "Share"]}
          rows={IDENTITY_LEVELS.map((l) => [LEVEL_LABEL[l], w.identity[l].visitorDays, pct(w.identity[l].visitorDays, w.visitorDays), w.identity[l].views, pct(w.identity[l].views, w.views)])}
          empty=""
        />
        <p className="mt-2 text-sm text-ink-700">
          {n(w.known.people)} recognised {w.known.people === 1 ? "person" : "people"}, {n(w.known.cameBack)} of them on more than one day in this period. <Link href="/admin/customers" className="text-brand-700 underline">See customers</Link>
        </p>
      </Section>

      <Section title="Pages" note="Time and scroll are per visitor-day on the page, while it was in view. Exits: share of views where the visit ended.">
        <Table
          caption="Pages by views"
          head={["Page", "Views", "Visitor-days", "Median time", "Median scroll", "Exits"]}
          rows={w.pages.slice(0, 25).map((p) => [p.path, p.views, p.visitorDays, secs(p.medianSeconds), p.medianScroll === null ? "—" : `${Math.round(p.medianScroll)}%`, p.exitShare === null ? "—" : pct(p.exitShare, 1)])}
          empty="No page views by people in this period."
        />
        {w.pages.length > 25 && <p className="mt-2 text-xs text-ink-600">{n(w.pages.length - 25)} more pages not listed.</p>}
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="First page of the visit">
          <Table caption="Entry pages" head={["Page", "Visitor-days", "Share"]} rows={shareRows(w.entries, w.visitorDays, 10).map((r) => r.slice(0, 3))} empty="No visits." />
        </Section>
        <Section title="Where visits came from" note="Campaign tags (source / medium / campaign) when present, otherwise the referring site.">
          <Table caption="Sources" head={["Source", "Visitor-days", "Share"]} rows={shareRows(w.sources, w.visitorDays, 10).map((r) => r.slice(0, 3))} empty="No visits." />
        </Section>
        <Section title="Device">
          <Table caption="Devices" head={["Device", "Visitor-days", "Share", "Views"]} rows={shareRows(w.devices, w.visitorDays, 5)} empty="No visits." />
        </Section>
        <Section title="Country">
          <Table caption="Countries" head={["Country", "Visitor-days", "Share", "Views"]} rows={shareRows(w.countries, w.visitorDays, 10)} empty="No visits." />
        </Section>
      </div>

      <Section title="Where people go next" note={w.unorderedPairs ? `${n(w.unorderedPairs)} page changes were saved at the same instant, so their order is unknown and they are left out.` : undefined}>
        <Table caption="Page to page" head={["From", "To", "Times"]} rows={w.paths.slice(0, 12).map((p) => [p.from, p.to, p.count])} empty="No visit opened two pages." />
      </Section>

      <Section title="Attempts to submit something" note={w.unlinkedAttempts ? `Includes ${n(w.unlinkedAttempts)} from visitors who opted out of being linked; the funnel leaves those out.` : undefined}>
        <Table
          caption="Attempts by form and outcome"
          head={["Form and input", ...ATTEMPT_OUTCOMES]}
          rows={w.attempts.map((a) => [`${a.surface}, ${a.inputKind.replace(/_/g, " ")}`, ...ATTEMPT_OUTCOMES.map((o) => a.outcomes[o])])}
          empty="Nobody started a submission in this period."
        />
        {w.reasons.length > 0 && (
          <div className="mt-4">
            <h3 className="text-sm font-medium text-ink-800">Why attempts did not go through</h3>
            <Table caption="Rejection and failure reasons" head={["Reason", "Form", "Outcome", "Times"]} rows={w.reasons.slice(0, 15).map((r) => [r.reason, r.surface, r.outcome, r.count])} empty="" />
          </div>
        )}
      </Section>
    </>
  );
}

export function TrafficView({ user, report, ga }: TrafficViewProps) {
  const { period, web, other, accounts, submissions, payments } = report;
  const note = trackingNote(report.trackingSince, period.from);
  return (
    <AdminLayout user={user}>
      <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-ink-800">Traffic</h1>
            <p className="mt-1 text-sm text-ink-600" data-testid="traffic-period">
              {sydneyWhen(period.from)} to {sydneyWhen(period.until)}, Sydney. People only; bots and our own team are counted apart, below.
            </p>
          </div>
          <nav aria-label="Period" className="flex gap-1">
            {TRAFFIC_RANGES.map((r) => (
              <Link
                key={r}
                href={trafficHref(r, period.fixed ? period.until : null)}
                aria-current={r === period.range ? "page" : undefined}
                className={`inline-flex h-10 items-center rounded-lg border px-3 text-sm font-medium ${r === period.range ? "border-brand-600 bg-brand-50 text-brand-700" : "border-surface-300 bg-white text-ink-700 hover:bg-surface-100"}`}
              >
                {RANGE_LABEL[r]}
              </Link>
            ))}
          </nav>
        </header>

        {period.fixed && (
          <p className="text-sm text-ink-600">
            This is the exact window of the daily e-mail. <Link href={trafficHref(period.range)} className="text-brand-700 underline">Show up to now</Link>
          </p>
        )}
        {note && <p role="status" className="rounded-lg border border-surface-300 bg-white px-3 py-2 text-sm text-ink-800" data-testid="tracking-note">{note}</p>}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Tile label="Visitor-days" value={show(web, (w) => n(w.visitorDays))} sub="One visitor on one day" />
          <Tile label="Page views" value={show(web, (w) => n(w.views))} sub={web.state === "ok" && web.value.unlinkedViews ? `${n(web.value.unlinkedViews)} from visitors who opted out of being linked` : "By people"} />
          <Tile label="Median time on a page" value={show(web, (w) => secs(w.engaged.medianSeconds))} sub={web.state === "ok" ? `${secs(web.value.engaged.totalSeconds)} in total over ${n(web.value.engaged.samples)} page visits` : "Time with the page in view"} />
          <Tile label="New customer accounts" value={show(accounts, (a) => n(a.created))} sub={show(accounts, (a) => `${n(a.total)} customer accounts in total`)} />
          <Tile
            label="Submissions"
            value={show(submissions, (s) => n(s.totals.submissions))}
            sub={show(submissions, (s) => SUBMISSION_STATUSES.filter((x) => s.totals.byStatus[x]).map((x) => `${s.totals.byStatus[x]} ${STATUS_LABELS[x].toLowerCase()}`).join(", ") || "None in this period")}
          />
          <Tile label="Revenue" value={show(payments, (p) => fmtAud(p.window.revenueCents))} sub={show(payments, (p) => `${n(p.window.paid)} payments. Since launch: ${n(p.allTime.paid)} payments, ${fmtAud(p.allTime.revenueCents)}`)} />
        </div>

        <Section title="From visit to payment" note="Visits and attempts are counted in visitor-days; checkouts and payments are counted one by one, so the steps are not strict percentages of each other.">
          <Funnel report={report} />
        </Section>

        {web.state === "ok" ? <WebSections w={web.value} /> : <Section title="Visits"><Missing read={web} what="visits, pages, sources and attempts" /></Section>}

        <Section title="What customers submitted">
          {submissions.state === "ok" ? (
            <>
              <Table caption="Submissions by kind" head={["Kind", "Submissions"]} rows={SUBMISSION_KINDS.filter((k) => submissions.value.totals.byKind[k]).map((k) => [KIND_LABELS[k], submissions.value.totals.byKind[k]])} empty="No customer submissions in this period." />
              <p className="mt-2 text-sm"><Link href="/admin/submissions" className="text-brand-700 underline">Open the submissions list</Link></p>
            </>
          ) : <Missing read={submissions} what="submissions" />}
        </Section>

        <Section title="Not counted above" note="Bots, BlockID’s own tools, team accounts and test payments.">
          <Table
            caption="Bot, internal and test activity"
            head={["What", "Count"]}
            rows={[
              ["Bot page views", show(other, (o) => n(o.botViews))],
              ["Team and own-tool page views", show(other, (o) => n(o.internalViews))],
              ["Page views with no traffic label", show(other, (o) => n(o.unclassifiedViews))],
              ["Team and own-tool submission attempts", show(other, (o) => n(o.internalAttempts))],
              ["Team and test accounts created", show(accounts, (a) => `${n(a.internalCreated)} (${n(a.internalTotal)} in total)`)],
              ["Team and test submissions", show(submissions, (s) => n(s.excluded.qa + s.excluded.internal))],
              ["Test payments", show(payments, (p) => n(p.window.testPayments))],
              ["Refunded payments", show(payments, (p) => `${n(p.window.refunded)} (${fmtAud(p.window.refundedCents)})`)],
            ]}
            empty=""
          />
          {other.state === "ok" && (other.value.botReasons === null
            ? <p className="mt-2 text-sm text-ink-600">Bot types: too many rows to list, or unavailable.</p>
            : other.value.botReasons.length > 0 && <p className="mt-2 text-sm text-ink-700">Bot types: {other.value.botReasons.slice(0, 8).map((b) => `${b.reason} ${n(b.count)}`).join(", ")}</p>)}
        </Section>

        <Section title="Google Analytics, consented visitors only" note={`Last ${period.days === 1 ? "full day" : `${period.days} full days`}, up to yesterday. It will be lower than the numbers above: most visitors do not accept analytics.`}>
          {ga.report ? (
            <Table
              caption="Google Analytics"
              head={["Measure", "Consented visitors only"]}
              rows={[["Users", ga.report.activeUsers], ["New users", ga.report.newUsers], ["Sessions", ga.report.sessions], ["Page views", ga.report.pageViews], ...ga.report.topPages.map((p) => [`Page: ${p.page}`, p.views])]}
              empty=""
            />
          ) : <p className="text-sm text-ink-600">{ga.configured ? "Unavailable: Google Analytics did not answer." : "Not connected."}</p>}
        </Section>

        <p className="text-xs text-ink-600">
          A payment counts when Stripe confirmed it on a live session; credit grants, simulated webhooks and team purchases do not. A subscription refunded directly in Stripe may not reach this database, so check Stripe for those.
        </p>
      </div>
    </AdminLayout>
  );
}
