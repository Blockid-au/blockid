// G42-B — the daily numbers e-mail (/api/cron/traffic-report) and the one-line
// headline the operations e-mail (/api/cron/daily-admin-report) opens with.
// Both take TrafficReports from loadTrafficReport, the loader of
// /admin/traffic. Totals and masked addresses only: nothing a customer typed,
// uploaded or named (titles, websites, summaries) is ever put in an e-mail.

import type { GA4Report } from "@/lib/google-analytics";
import { STATUS_LABELS, KIND_LABELS } from "@/lib/admin/submissions-report";
import { escapeHtml, fmtAud, fmtWhen } from "@/lib/admin/submissions-report-render";
import { delivered, type TrafficReport } from "./load";
import { n, secs, show, sydneyWhen, trackingNote } from "./format";
import { trafficHref } from "./period";

const INK = "#0f172a";
const MUTED = "#475569";
const LINE = "#e2e8f0";
const CELL = `padding:7px 10px;border-bottom:1px solid ${LINE};font-size:14px;color:${INK};`;
const EMAIL_LIST_MAX = 15;

export interface DailyNumbers {
  day: TrafficReport;
  week: TrafficReport;
}

const reports = (r: TrafficReport) =>
  show(r.submissions, (s) => n(delivered(s)));

/** [label, 24 h, 7 days] — also the JSON the cron answers with. */
export function numbersRows({ day, week }: DailyNumbers): [string, string, string][] {
  const row = (label: string, f: (r: TrafficReport) => string): [string, string, string] => [label, f(day), f(week)];
  return [
    row("Visitor-days (people, not bots)", (r) => show(r.web, (w) => n(w.visitorDays))),
    row("Page views", (r) => show(r.web, (w) => n(w.views))),
    row("Median time on a page", (r) => show(r.web, (w) => secs(w.engaged.medianSeconds))),
    row("Recognised people who came back on another day", (r) => show(r.web, (w) => `${n(w.known.cameBack)} of ${n(w.known.people)}`)),
    row("New customer accounts", (r) => show(r.accounts, (a) => n(a.created))),
    row("Analyses and reports submitted", (r) => show(r.submissions, (s) => n(s.totals.submissions))),
    row("Reports delivered", reports),
    row("Checkouts opened", (r) => show(r.checkouts, n)),
    row("Payments received", (r) => show(r.payments, (p) => n(p.window.paid))),
    row("Revenue", (r) => show(r.payments, (p) => fmtAud(p.window.revenueCents))),
    row("Refunded payments", (r) => show(r.payments, (p) => n(p.window.refunded))),
  ];
}

function table(head: string[], rows: string[][]): string {
  const th = head.map((h, i) => `<th style="padding:7px 10px;border-bottom:1px solid ${LINE};font-size:12px;color:${MUTED};text-align:${i ? "right" : "left"};">${escapeHtml(h)}</th>`).join("");
  const body = rows
    .map((r) => `<tr>${r.map((c, i) => `<td style="${CELL}text-align:${i ? "right" : "left"};${i ? "white-space:nowrap;font-weight:600;" : ""}">${escapeHtml(c)}</td>`).join("")}</tr>`)
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${head.length ? `<tr>${th}</tr>` : ""}${body}</table>`;
}
const h2 = (t: string) => `<h2 style="margin:26px 0 6px;font-size:16px;color:${INK};">${escapeHtml(t)}</h2>`;
const p = (t: string) => `<p style="margin:6px 0;font-size:13px;line-height:1.5;color:${MUTED};">${escapeHtml(t)}</p>`;

export function headline(day: TrafficReport): string {
  return [
    show(day.web, (w) => `${n(w.visitorDays)} visitors`).replace(/^(Not enabled yet|Unavailable)$/, "visits: $1"),
    show(day.submissions, (s) => `${n(s.totals.submissions)} submissions`).replace(/^(Not enabled yet|Unavailable)$/, "submissions: $1"),
    show(day.payments, (x) => `${n(x.window.paid)} payments`).replace(/^(Not enabled yet|Unavailable)$/, "payments: $1"),
  ].join(", ").toLowerCase();
}

export function numbersSubject(day: TrafficReport): string {
  return `BlockID numbers, ${sydneyWhen(day.period.until)}: ${headline(day)}`;
}

/** Internal / test counts, kept off every line above. */
export function internalLine(r: TrafficReport): string {
  const parts = [
    show(r.other, (o) => `${n(o.internalViews)} internal page views, ${n(o.botViews)} bot page views${o.unclassifiedViews ? `, ${n(o.unclassifiedViews)} unclassified` : ""}`),
    show(r.accounts, (a) => `${n(a.internalCreated)} test or team accounts created (${n(a.internalTotal)} in total)`),
    show(r.submissions, (s) => `${n(s.excluded.qa + s.excluded.internal)} test or team submissions`),
    show(r.payments, (x) => `${n(x.window.testPayments)} test payments`),
  ];
  const label = ["Page views", "Accounts", "Submissions", "Payments"];
  return parts.map((x, i) => (/^(Not enabled yet|Unavailable)$/.test(x) ? `${label[i]}: ${x.toLowerCase()}` : x)).join(" · ");
}

export function numbersEmailHtml(d: DailyNumbers, opts: { siteUrl: string; ga: { configured: boolean; report: GA4Report | null } }): string {
  const { day, week } = d;
  const note = trackingNote(week.trackingSince, week.period.from);
  const link = (href: string, text: string) => `<a href="${escapeHtml(`${opts.siteUrl}${href}`)}" style="color:#1d4ed8;">${escapeHtml(text)}</a>`;

  const pages =
    week.web.state === "ok" && week.web.value.pages.length
      ? table(["Page (7 days)", "Views", "Median time"], week.web.value.pages.slice(0, 8).map((x) => [x.path, n(x.views), secs(x.medianSeconds)]))
      : p(show(week.web, () => "No page views by people in the last 7 days."));
  const sources =
    week.web.state === "ok" && week.web.value.sources.length
      ? table(["Where they came from (7 days)", "Visitor-days"], week.web.value.sources.slice(0, 6).map((x) => [x.key, n(x.visitorDays)]))
      : "";
  const rejects =
    week.web.state === "ok" && week.web.value.reasons.length
      ? table(["Attempts that did not go through (7 days)", "Times"], week.web.value.reasons.slice(0, 6).map((x) => [`${x.surface}: ${x.outcome}, ${x.reason}`, n(x.count)]))
      : "";
  const subs =
    week.submissions.state === "ok"
      ? week.submissions.value.rows.length
        ? table(
            ["Submissions (7 days)", "Status", "When (Sydney)"],
            week.submissions.value.rows.slice(0, EMAIL_LIST_MAX).map((r) => [`${r.emailMasked ?? "no e-mail given"} · ${KIND_LABELS[r.kind]}`, STATUS_LABELS[r.status], fmtWhen(r.createdAt)]),
          ) + (week.submissions.value.rows.length > EMAIL_LIST_MAX ? p(`${week.submissions.value.rows.length - EMAIL_LIST_MAX} more on the submissions page.`) : "")
        : p("No customer submissions in the last 7 days.")
      : p("Submissions could not be read.");
  const ga = opts.ga.report
    ? p(`Google Analytics, yesterday, consented visitors only: ${n(opts.ga.report.activeUsers)} users, ${n(opts.ga.report.sessions)} sessions, ${n(opts.ga.report.pageViews)} page views.`)
    : p(opts.ga.configured ? "Google Analytics: unavailable." : "Google Analytics: not connected.");

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#ffffff;"><div style="font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;max-width:640px;margin:0 auto;padding:20px;">
<h1 style="margin:0;font-size:20px;color:${INK};">BlockID daily numbers</h1>
${p(`Up to ${sydneyWhen(day.period.until)} Sydney. Real customers only. ${week.period.label}.`)}
${note ? `<p style="margin:10px 0;padding:10px 12px;border:1px solid ${LINE};border-radius:8px;font-size:13px;color:${INK};">${escapeHtml(note)}</p>` : ""}
${table(["", "24 hours", "7 days"], numbersRows(d))}
${p(`Since launch: ${show(day.payments, (x) => `${n(x.allTime.paid)} payments from ${n(x.allTime.payingCustomers)} customers, ${fmtAud(x.allTime.revenueCents)}`)} · ${show(day.accounts, (a) => `${n(a.total)} customer accounts`)}.`)}
${p(`Not counted above (24 hours): ${internalLine(day)}.`)}
${h2("What people looked at")}${pages}${sources}
${h2("What they submitted")}${rejects}${subs}
${p("A visitor-day is one visitor on one day; the same person on two days counts twice. Only people who signed in or accepted the analytics cookie can be recognised coming back.")}
${ga}
<p style="margin:18px 0 0;font-size:13px;">${link(trafficHref("24h", day.period.until), "24 hours on the dashboard")} · ${link(trafficHref("7d", week.period.until), "7 days")} · ${link("/admin/customers", "Customers")} · ${link("/admin/submissions", "Submissions")}</p>
</div></body></html>`;
}

export function numbersEmailText(d: DailyNumbers, siteUrl: string): string {
  const note = trackingNote(d.week.trackingSince, d.week.period.from);
  return [
    `BlockID daily numbers, up to ${sydneyWhen(d.day.period.until)} Sydney`,
    ...(note ? [note] : []),
    "",
    ...numbersRows(d).map(([l, a, b]) => `${l}: ${a} (24 hours), ${b} (7 days)`),
    "",
    `Not counted above (24 hours): ${internalLine(d.day)}`,
    `${siteUrl}${trafficHref("24h", d.day.period.until)}`,
  ].join("\n");
}
