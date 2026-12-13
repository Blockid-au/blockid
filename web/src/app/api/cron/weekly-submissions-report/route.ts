// POST|GET /api/cron/weekly-submissions-report — G39-C (founder 13/12/2026).
//
// Every Monday morning (Sydney) the founder / ops mailbox gets the
// submissions report for the Sydney week that just ended (Mon 00:00 → Mon
// 00:00): how many valuations / business reports were submitted, status,
// revenue, AI cost (total + per report), duration p50 / p90, and one row per
// submission (title, website, stored summary, valuation if any, masked
// customer). HTML summary in the body; attachments = CSV of every row + the
// full report as PDF (standalone HTML when the PDF cannot render).
//
// INTERNAL ops mail — not a customer / lifecycle send: it goes to the ops
// address the alert path already uses (ALERT_EMAIL → ADMIN_EMAIL →
// admin@blockid.au, the same chain as lib/verified-review/sla-alerts.ts),
// T-class through the shared transport, and is unaffected by the 25/09
// customer e-mail pause (LIFECYCLE_EMAIL is not read here).
//
// Idempotent per week: a send is skipped when `email_sends` already holds a
// `sent` row for flow "ops-weekly-submissions" + template
// "weekly_submissions:<monday>", or the runtime marker
// content/reports/weekly-submissions-report.json records that week.
//
// Query: ?dry=1 renders everything and returns the summary without sending
// or writing the marker · ?week=YYYY-MM-DD picks another Sydney week ·
// ?force=1 re-sends a week already sent. Kill switch:
// WEEKLY_SUBMISSIONS_REPORT=off. Auth: CRON_SECRET bearer (cron-runner.sh).

import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getSupabaseAdmin } from "@/lib/supabase";
import { sendEmail } from "@/lib/email-core";
import { isCronAuthorised } from "@/lib/security/cron-auth";
import { runtimeReportsPath } from "@/lib/runtime-paths";
import { loadSubmissionsReport, maskEmail, resolvePeriod, type SubmissionsClient } from "@/lib/admin/submissions-report";
import {
  headlineText,
  submissionsCsv,
  submissionsCsvFilename,
  submissionsDocumentHtml,
  submissionsEmailHtml,
  submissionsEmailText,
} from "@/lib/admin/submissions-report-render";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const WEEKLY_SUBMISSIONS_FLOW = "ops-weekly-submissions";
const MARKER_FILE = "weekly-submissions-report.json";

function weeklyTemplateKey(weekStart: string): string {
  return `weekly_submissions:${weekStart}`;
}

/** The ops mailbox (same chain as the SLA / Telegram-fallback alerts). */
function opsRecipient(): string {
  return process.env.ALERT_EMAIL || process.env.ADMIN_EMAIL || "admin@blockid.au";
}

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://blockid.au").replace(/\/+$/, "");
}

type Marker = { sent?: Record<string, { at: string; id?: string | null }> };

async function readMarker(): Promise<Marker> {
  try {
    const parsed = JSON.parse(await fs.readFile(runtimeReportsPath(MARKER_FILE), "utf8")) as Marker;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function writeMarker(weekStart: string, id: string | null): Promise<void> {
  try {
    const file = runtimeReportsPath(MARKER_FILE);
    const marker = await readMarker();
    const sent = { ...(marker.sent ?? {}), [weekStart]: { at: new Date().toISOString(), id } };
    // Keep the last 60 weeks.
    const trimmed = Object.fromEntries(Object.entries(sent).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 60));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify({ sent: trimmed }, null, 2)}\n`, "utf8");
  } catch (err) {
    console.warn("[cron:weekly-submissions-report] marker write failed", err instanceof Error ? err.message : err);
  }
}

interface SendLogClient {
  from(table: string): {
    select(cols: string): {
      eq(c: string, v: string): { eq(c: string, v: string): { eq(c: string, v: string): { limit(n: number): PromiseLike<{ data: unknown[] | null; error: unknown }> } } };
    };
  };
}

/** true = a `sent` row exists for this week; null = the log could not be read. */
async function sentInLog(db: unknown, template: string): Promise<boolean | null> {
  if (!db) return null;
  try {
    const { data, error } = await (db as SendLogClient)
      .from("email_sends")
      .select("id")
      .eq("flow", WEEKLY_SUBMISSIONS_FLOW)
      .eq("template", template)
      .eq("status", "sent")
      .limit(1);
    if (error) return null;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return null;
  }
}

async function renderPdf(report: Parameters<typeof submissionsDocumentHtml>[0]): Promise<Buffer | null> {
  try {
    const { renderSubmissionsReportPdf } = await import("@/lib/pdf/submissions-report-pdf");
    return await renderSubmissionsReportPdf(report);
  } catch (err) {
    console.warn("[cron:weekly-submissions-report] PDF render failed — attaching HTML", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function GET(req: Request): Promise<NextResponse> {
  if (process.env.WEEKLY_SUBMISSIONS_REPORT === "off") return NextResponse.json({ ok: true, disabled: true });
  if (!isCronAuthorised(req)) return NextResponse.json({ ok: false, reason: "unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") === "1";
  const force = url.searchParams.get("force") === "1";
  const period = resolvePeriod({ range: "week", week: url.searchParams.get("week") });
  const weekStart = period.weekStart as string;
  const template = weeklyTemplateKey(weekStart);

  const db = getSupabaseAdmin();
  const [logSent, marker] = await Promise.all([sentInLog(db, template), readMarker()]);
  const alreadySent = logSent === true || Boolean(marker.sent?.[weekStart]);
  if (alreadySent && !force && !dry) {
    return NextResponse.json({ ok: true, skipped: "already_sent", week: weekStart });
  }

  const report = await loadSubmissionsReport(db as unknown as SubmissionsClient | null, {
    period,
    adminEmail: process.env.ADMIN_EMAIL ?? null,
  });
  const adminUrl = `${siteUrl()}/admin/submissions?range=week&week=${weekStart}`;
  const subject = `[BlockID ops] Weekly submissions ${period.label} — ${headlineText(report)}`.slice(0, 180);
  const html = submissionsEmailHtml(report, { adminUrl });
  const text = submissionsEmailText(report, { adminUrl });
  const csv = Buffer.from(submissionsCsv(report), "utf8");
  const pdf = await renderPdf(report);
  const attachments = [
    { filename: submissionsCsvFilename(report), content: csv, contentType: "text/csv; charset=utf-8" },
    pdf
      ? { filename: `blockid-submissions-week-${weekStart}.pdf`, content: pdf, contentType: "application/pdf" }
      : { filename: `blockid-submissions-week-${weekStart}.html`, content: Buffer.from(submissionsDocumentHtml(report), "utf8"), contentType: "text/html; charset=utf-8" },
  ];
  const to = opsRecipient();
  const summary = {
    week: weekStart,
    period: { from: period.from, to: period.to, label: period.label },
    recipient: maskEmail(to),
    subject,
    rows: report.rows.length,
    totals: report.totals,
    excluded: report.excluded,
    warnings: report.warnings,
    attachments: attachments.map((a) => ({ filename: a.filename, bytes: a.content.length, contentType: a.contentType })),
  };

  if (dry) return NextResponse.json({ ok: true, dry: true, already_sent: alreadySent, html_bytes: html.length, ...summary });

  const res = await sendEmail({
    to,
    subject,
    html,
    text,
    fromName: "BlockID ops",
    attachments,
    emailClass: "T",
    flow: WEEKLY_SUBMISSIONS_FLOW,
    template,
  });
  if (!res.ok) {
    return NextResponse.json({ ok: false, sent: false, reason: res.reason, ...summary }, { status: 502 });
  }
  await writeMarker(weekStart, res.id || null);
  return NextResponse.json({ ok: true, sent: true, forced: alreadySent && force, ...summary });
}

// cron-runner.sh sends POST (see cron-post-handlers.test.ts).
export { GET as POST };
