// G39-C — renderings of a SubmissionsReport: CSV (admin export + e-mail
// attachment) and HTML (the weekly e-mail body, and a standalone document).
// Pure string builders; light template (white surface, dark ink, navy / cyan
// accents) — the founder's 21/09 rule for every surface. Only masked e-mails
// ever reach these functions (SubmissionRow carries no raw address).

import {
  BILLING_LABELS,
  KIND_LABELS,
  STATUS_LABELS,
  SUBMISSION_KINDS,
  SUBMISSION_STATUSES,
  type SubmissionRow,
  type SubmissionsReport,
} from "./submissions-report";

export function fmtAud(cents: number): string {
  return `A$${(cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A$ for whole-dollar valuation figures: A$1.2M / A$850k. */
export function fmtAudCompact(aud: number): string {
  if (Math.abs(aud) >= 1_000_000) return `A$${(aud / 1_000_000).toFixed(aud >= 10_000_000 ? 0 : 1)}M`;
  if (Math.abs(aud) >= 1_000) return `A$${Math.round(aud / 1_000)}k`;
  return `A$${Math.round(aud)}`;
}

export function fmtUsd(v: number | null): string {
  if (v === null) return "unknown";
  return `US$${v.toFixed(v < 1 ? 4 : 2)}`;
}

export function fmtDuration(sec: number | null): string {
  if (sec === null) return "—";
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function fmtWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function valuationText(r: SubmissionRow): string {
  if (r.valuation) return `${fmtAudCompact(r.valuation.lowAud)}–${fmtAudCompact(r.valuation.highAud)} (mid ${fmtAudCompact(r.valuation.midAud)})`;
  return r.valuationNote ?? "—";
}

export function aiCostText(r: SubmissionRow): string {
  if (r.aiCostUsd === null) return "unknown";
  const tag = r.aiCostBasis === "ai_runs" ? " (est.)" : r.aiCostBasis === "ai_runs_shared" ? " (est., shared)" : "";
  return `${fmtUsd(r.aiCostUsd)}${tag}`;
}

// ─── CSV ────────────────────────────────────────────────────────────────────

const CSV_HEADER = [
  "created_at",
  "kind",
  "product",
  "billing",
  "status",
  "title",
  "website",
  "input",
  "summary",
  "valuation_low_aud",
  "valuation_mid_aud",
  "valuation_high_aud",
  "valuation_note",
  "ai_cost_usd",
  "ai_cost_basis",
  "duration_sec",
  "paid_aud",
  "customer",
  "flag",
  "source",
  "id",
];

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // Spreadsheet formula injection: a leading = + - @ is neutralised.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function submissionsCsv(report: SubmissionsReport): string {
  const lines = [CSV_HEADER.join(",")];
  for (const r of report.rows) {
    lines.push(
      [
        r.createdAt,
        r.kind,
        r.product,
        r.billing,
        r.status,
        r.title,
        r.websiteHost,
        r.inputType,
        r.summary,
        r.valuation?.lowAud,
        r.valuation?.midAud,
        r.valuation?.highAud,
        r.valuationNote,
        r.aiCostUsd,
        r.aiCostBasis,
        r.durationSec,
        r.paidAudCents !== null ? (r.paidAudCents / 100).toFixed(2) : null,
        r.emailMasked,
        r.flag,
        r.source,
        r.id,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function submissionsCsvFilename(report: SubmissionsReport): string {
  const tag = report.period.weekStart ? `week-${report.period.weekStart}` : `${report.period.range}-${report.generatedAt.slice(0, 10)}`;
  return `blockid-submissions-${tag}.csv`;
}

// ─── HTML ───────────────────────────────────────────────────────────────────

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

const INK = "#0f172a";
const MUTED = "#475569";
const LINE = "#e2e8f0";
const NAVY = "#1e3a8a";
const CYAN = "#0891b2";

function tile(label: string, value: string, sub?: string): string {
  return `<td style="padding:10px 12px;border:1px solid ${LINE};border-radius:8px;vertical-align:top;background:#ffffff;">
    <div style="font-size:11px;color:${MUTED};text-transform:uppercase;letter-spacing:.04em;">${escapeHtml(label)}</div>
    <div style="font-size:20px;font-weight:700;color:${INK};margin-top:2px;">${escapeHtml(value)}</div>
    ${sub ? `<div style="font-size:12px;color:${MUTED};margin-top:2px;">${escapeHtml(sub)}</div>` : ""}
  </td>`;
}

/** One-line totals sentence (e-mail subject / page lede). */
export function headlineText(report: SubmissionsReport): string {
  const t = report.totals;
  const parts = [
    `${t.submissions} submission${t.submissions === 1 ? "" : "s"}`,
    `${t.byStatus.done + t.byStatus.partial} delivered`,
    `${t.failures} failed`,
    `revenue ${fmtAud(t.revenueAudCents)}`,
    `AI ${fmtUsd(t.ai.totalUsd)}`,
  ];
  return parts.join(" · ");
}

function tilesHtml(report: SubmissionsReport): string {
  const t = report.totals;
  const kinds = SUBMISSION_KINDS.filter((k) => t.byKind[k] > 0)
    .map((k) => `${t.byKind[k]} ${KIND_LABELS[k].toLowerCase()}`)
    .join(" · ");
  return `<table role="presentation" cellpadding="0" cellspacing="6" style="width:100%;border-collapse:separate;">
    <tr>
      ${tile("Submissions", String(t.submissions), kinds || "none")}
      ${tile("People", String(t.people.identified + t.people.anonymous), `${t.people.identified} with e-mail · ${t.people.anonymous} anonymous`)}
      ${tile("Revenue", fmtAud(t.revenueAudCents), t.refundedAudCents ? `${fmtAud(t.refundedAudCents)} refunded` : `${t.byBilling.paid} paid`)}
    </tr>
    <tr>
      ${tile("AI cost", fmtUsd(t.ai.totalUsd), `avg ${fmtUsd(t.ai.avgPerReportUsd)} / report · ${t.ai.unknownCount} unknown${t.ai.ledgerUsd !== null ? ` · ledger ${fmtUsd(t.ai.ledgerUsd)}` : ""}`)}
      ${tile("Duration", `p50 ${fmtDuration(t.duration.p50Sec)}`, `p90 ${fmtDuration(t.duration.p90Sec)} · n=${t.duration.n}`)}
      ${tile("Failures", String(t.failures), `${t.valuations} with a valuation`)}
    </tr>
  </table>`;
}

function statusLine(report: SubmissionsReport): string {
  const t = report.totals;
  return SUBMISSION_STATUSES.filter((s) => t.byStatus[s] > 0)
    .map((s) => `${STATUS_LABELS[s]} ${t.byStatus[s]}`)
    .join(" · ");
}

function rowHtml(r: SubmissionRow): string {
  const td = `style="padding:8px;border-bottom:1px solid ${LINE};font-size:12px;color:${INK};vertical-align:top;"`;
  const tdm = `style="padding:8px;border-bottom:1px solid ${LINE};font-size:12px;color:${MUTED};vertical-align:top;white-space:nowrap;"`;
  return `<tr>
    <td ${tdm}>${escapeHtml(fmtWhen(r.createdAt))}</td>
    <td ${td}><strong>${escapeHtml(r.title)}</strong>${r.websiteHost ? `<br><span style="color:${CYAN};">${escapeHtml(r.websiteHost)}</span>` : ""}${r.summary ? `<br><span style="color:${MUTED};">${escapeHtml(r.summary)}</span>` : ""}</td>
    <td ${td}>${escapeHtml(KIND_LABELS[r.kind])}<br><span style="color:${MUTED};">${escapeHtml(r.product)} · ${escapeHtml(BILLING_LABELS[r.billing])}</span></td>
    <td ${td}>${escapeHtml(STATUS_LABELS[r.status])}${r.flag ? ` <span style="color:#b45309;">[${r.flag}]</span>` : ""}</td>
    <td ${td}>${escapeHtml(valuationText(r))}</td>
    <td ${tdm}>${escapeHtml(aiCostText(r))}</td>
    <td ${tdm}>${escapeHtml(fmtDuration(r.durationSec))}</td>
    <td ${tdm}>${r.paidAudCents !== null ? escapeHtml(fmtAud(r.paidAudCents)) : "—"}</td>
    <td ${tdm}>${escapeHtml(r.emailMasked ?? "anonymous")}</td>
  </tr>`;
}

function tableHtml(rows: readonly SubmissionRow[]): string {
  const th = `style="padding:8px;text-align:left;font-size:11px;color:${MUTED};text-transform:uppercase;border-bottom:2px solid ${LINE};background:#f8fafc;"`;
  const body = rows.length
    ? rows.map(rowHtml).join("")
    : `<tr><td colspan="9" style="padding:12px;font-size:13px;color:${MUTED};">No submissions in this period.</td></tr>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">
    <tr><th ${th}>When (Sydney)</th><th ${th}>Business</th><th ${th}>Kind</th><th ${th}>Status</th><th ${th}>Valuation</th><th ${th}>AI cost</th><th ${th}>Took</th><th ${th}>Paid</th><th ${th}>Customer</th></tr>
    ${body}
  </table>`;
}

/** Shared document body (e-mail + attachment). `maxRows` trims the e-mail body; the attachment carries all rows. */
function documentHtml(report: SubmissionsReport, opts: { maxRows?: number; adminUrl?: string; attachmentsNote?: boolean }): string {
  const shown = opts.maxRows !== undefined ? report.rows.slice(0, opts.maxRows) : report.rows;
  const more = report.rows.length - shown.length;
  const excluded = report.excluded.qa + report.excluded.internal;
  return `<div style="max-width:1100px;margin:0 auto;background:#ffffff;color:${INK};font-family:-apple-system,Segoe UI,Roboto,sans-serif;">
  <div style="padding:20px 24px;border-bottom:3px solid ${NAVY};">
    <div style="font-size:12px;color:${CYAN};font-weight:600;text-transform:uppercase;letter-spacing:.05em;">BlockID.au · founder ops report</div>
    <h1 style="margin:4px 0 0;font-size:22px;color:${INK};">Submissions report</h1>
    <p style="margin:6px 0 0;font-size:13px;color:${MUTED};">${escapeHtml(report.period.label)} · generated ${escapeHtml(fmtWhen(report.generatedAt))} Sydney</p>
  </div>
  <div style="padding:16px 18px;">${tilesHtml(report)}
    <p style="margin:8px 6px 0;font-size:12px;color:${MUTED};">${escapeHtml(statusLine(report) || "No submissions")}${excluded ? ` · ${excluded} QA / internal row${excluded === 1 ? "" : "s"} excluded` : ""}</p>
  </div>
  <div style="padding:0 24px 16px;">${tableHtml(shown)}
    ${more > 0 ? `<p style="font-size:12px;color:${MUTED};">+ ${more} more row${more === 1 ? "" : "s"} in the attached CSV / report.</p>` : ""}
  </div>
  <div style="padding:12px 24px 20px;border-top:1px solid ${LINE};font-size:11px;color:${MUTED};">
    AI cost: "pipeline" = the run's own telemetry; "est." = ai_runs ledger rows in the run's time window (same user); "unknown" = not recorded.
    Valuation = the stored CFO consensus only (SVI-based ranges are never shown). Summaries are the stored report text, not regenerated.
    Customer e-mails are masked — founder-only ops data, do not forward.
    ${report.warnings.length ? `<br><strong style="color:#b45309;">Data warnings:</strong> ${escapeHtml(report.warnings.join(" | "))}` : ""}
    ${opts.attachmentsNote ? "<br>Attached: CSV of every row + the full weekly report." : ""}
    ${opts.adminUrl ? `<br><a href="${escapeHtml(opts.adminUrl)}" style="color:${NAVY};">Open /admin/submissions</a>` : ""}
  </div>
</div>`;
}

export const EMAIL_MAX_ROWS = 40;

export function submissionsEmailHtml(report: SubmissionsReport, opts: { adminUrl?: string } = {}): string {
  return `<!DOCTYPE html><html><body style="margin:0;padding:16px;background:#f8fafc;">${documentHtml(report, { maxRows: EMAIL_MAX_ROWS, adminUrl: opts.adminUrl, attachmentsNote: true })}</body></html>`;
}

/** Standalone document (all rows) — the fallback attachment when the PDF cannot render. */
export function submissionsDocumentHtml(report: SubmissionsReport): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>BlockID submissions — ${escapeHtml(report.period.label)}</title></head><body style="margin:0;padding:16px;background:#ffffff;">${documentHtml(report, {})}</body></html>`;
}

export function submissionsEmailText(report: SubmissionsReport, opts: { adminUrl?: string } = {}): string {
  const lines = [`BlockID submissions report — ${report.period.label}`, headlineText(report), ""];
  for (const r of report.rows.slice(0, EMAIL_MAX_ROWS)) {
    lines.push(`- ${fmtWhen(r.createdAt)} · ${r.title}${r.websiteHost ? ` (${r.websiteHost})` : ""} · ${KIND_LABELS[r.kind]} · ${STATUS_LABELS[r.status]} · ${valuationText(r)} · AI ${aiCostText(r)} · ${fmtDuration(r.durationSec)} · ${r.emailMasked ?? "anonymous"}`);
  }
  if (report.rows.length > EMAIL_MAX_ROWS) lines.push(`+ ${report.rows.length - EMAIL_MAX_ROWS} more in the attachments.`);
  if (opts.adminUrl) lines.push("", opts.adminUrl);
  return lines.join("\n");
}
