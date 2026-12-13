// G39-C — the submissions report: every valuation / business-report
// submission in a period, for /admin/submissions and the weekly founder
// e-mail (/api/cron/weekly-submissions-report).
//
// Sources (read-only, no migration):
//   analyses           every /analyze run — the SVI score + valuation chapter
//                      + (when requested) the ReportV2 business report. One row
//                      per run; `full_report_status` null = quick score only.
//   guest_analyses     guest checkouts. A G37 A$9.99 Full order links to the
//                      analyses row it paid for (report_data.fullReport.
//                      analysisId) and is MERGED into it (paid + refund state);
//                      an unlinked order (abandoned checkout, legacy A$3 flow)
//                      is its own row.
//   report_orders      signed-in PAYG orders (Snapshot / Full / Verified …).
//   assembled_reports  multi-agent business reports not already counted via
//                      an analyses / report_orders row.
//   funding_reports    Money Finder reports.
//   ai_runs            the AI cost ledger (no job id: attributed by time
//                      window + user, see attributeAiRuns).
//
// Per row: created, kind, billing, status, title, website host, a ≤ 300-char
// summary taken from what is STORED (report thesis / executive summary /
// founder's description — never an AI call), valuation (ReportV2 CFO consensus
// only; pre-V04a SVI-based ranges are never printed, D22), AI cost (pipeline
// telemetry, else the ai_runs window, else "unknown"), duration, A$ paid, and
// the customer e-mail MASKED (a***@domain). QA / internal (@blockid.au)
// rows are dropped from rows and totals unless `includeInternal`.
//
// Pure builder (`buildSubmissionsReport`) + one loader (`loadSubmissionsReport`)
// that never throws: a table it cannot read becomes a warning.

import { isExcludedAccountEmail } from "@/lib/traction/snapshot";
import { sydneyDateKey } from "@/lib/time/au-business-days";
import { sydneyInstant } from "@/lib/verified-review/sla";
import { PAYG_SKUS, isPaygSkuId } from "@/lib/pricing/v5-payg";

// ─── Types ──────────────────────────────────────────────────────────────────

export type SubmissionKind = "valuation" | "business_report" | "funding_report";
export type SubmissionBilling = "free" | "paid" | "account" | "unpaid";
export type SubmissionStatus = "done" | "partial" | "failed" | "refunded" | "abandoned" | "in_progress" | "preview";
export type SubmissionSource = "analysis" | "guest_order" | "report_order" | "assembled_report" | "funding_report";
export type AiCostBasis = "pipeline" | "ai_runs" | "ai_runs_shared" | "unknown";
export type SubmissionFlag = "qa" | "internal" | null;

export const SUBMISSION_KINDS: readonly SubmissionKind[] = ["valuation", "business_report", "funding_report"];
export const SUBMISSION_STATUSES: readonly SubmissionStatus[] = ["done", "partial", "failed", "refunded", "abandoned", "in_progress", "preview"];
export const SUBMISSION_BILLINGS: readonly SubmissionBilling[] = ["paid", "free", "account", "unpaid"];

export const KIND_LABELS: Record<SubmissionKind, string> = {
  valuation: "Valuation (SVI + report)",
  business_report: "Business report",
  funding_report: "Funding report",
};
export const STATUS_LABELS: Record<SubmissionStatus, string> = {
  done: "Done",
  partial: "Partial",
  failed: "Failed",
  refunded: "Refunded",
  abandoned: "Abandoned",
  in_progress: "In progress",
  preview: "Score only",
};
export const BILLING_LABELS: Record<SubmissionBilling, string> = {
  paid: "Paid",
  free: "Free",
  account: "Account / credits",
  unpaid: "Unpaid",
};

export interface SubmissionValuation {
  lowAud: number;
  midAud: number;
  highAud: number;
  currency: "AUD";
  /** 0–1 when the consensus carries one. */
  confidence: number | null;
}

export interface SubmissionRow {
  id: string;
  source: SubmissionSource;
  createdAt: string;
  kind: SubmissionKind;
  /** e.g. "Full report (guest A$9.99)", "Snapshot report". */
  product: string;
  billing: SubmissionBilling;
  status: SubmissionStatus;
  title: string;
  websiteHost: string | null;
  inputType: string | null;
  summary: string | null;
  valuation: SubmissionValuation | null;
  /** Why there is no figure ("Not estimable — …"), when known. */
  valuationNote: string | null;
  aiCostUsd: number | null;
  aiCostBasis: AiCostBasis;
  durationSec: number | null;
  paidAudCents: number | null;
  emailMasked: string | null;
  flag: SubmissionFlag;
}

export interface SubmissionTotals {
  submissions: number;
  byKind: Record<SubmissionKind, number>;
  byStatus: Record<SubmissionStatus, number>;
  byBilling: Record<SubmissionBilling, number>;
  /** Distinct customer e-mails + rows with no e-mail at all. */
  people: { identified: number; anonymous: number };
  revenueAudCents: number;
  refundedAudCents: number;
  failures: number;
  ai: {
    /** Sum over rows with a known cost. */
    totalUsd: number;
    /** totalUsd / costedReports (null when none). */
    avgPerReportUsd: number | null;
    costedReports: number;
    /** Rows that ran a report but have no recorded cost. */
    unknownCount: number;
    /** Every ai_runs row in the period (the ledger, whoever it belongs to). */
    ledgerUsd: number | null;
  };
  duration: { p50Sec: number | null; p90Sec: number | null; n: number };
  valuations: number;
}

export interface ReportPeriod {
  range: PeriodRange;
  from: string;
  to: string;
  label: string;
  /** Sydney Monday (YYYY-MM-DD) for range "week". */
  weekStart: string | null;
}

export interface SubmissionsReport {
  period: ReportPeriod;
  generatedAt: string;
  rows: SubmissionRow[];
  totals: SubmissionTotals;
  excluded: { qa: number; internal: number };
  includeInternal: boolean;
  warnings: string[];
}

// ─── Small pure helpers ─────────────────────────────────────────────────────

export const SUMMARY_MAX_CHARS = 300;

/** "alice@acme.io" → "a***@acme.io"; null for anything that is not an address. */
export function maskEmail(email: string | null | undefined): string | null {
  if (typeof email !== "string") return null;
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1 || at === e.length - 1) return null;
  return `${e[0]}***@${e.slice(at + 1)}`;
}

/** Host of a URL-ish string without "www." (null when it is not one). */
export function websiteHost(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const s = raw.trim();
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (!u.hostname.includes(".")) return null;
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return null;
  }
}

/** Collapse whitespace, drop evidence tags, cut at ≤ max chars on a word. */
export function clipSummary(raw: string | null | undefined, max = SUMMARY_MAX_CHARS): string | null {
  if (typeof raw !== "string") return null;
  const s = decodeEntities(raw)
    .replace(/\[ev:[^\]]*\]/gi, "")
    .replace(/[#*_`>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.–-]+$/, "")}…`;
}

/**
 * The ReportV2 thesis opens with a "Company: headline" paragraph; keep the
 * headline (without the repeated company name) and run on into the body.
 */
export function thesisSummary(raw: string | null | undefined, company?: string | null): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const paras = raw.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paras.length > 1 && paras[0].length <= 160) {
    let head = paras[0];
    const c = company?.trim();
    if (c && head.toLowerCase().startsWith(`${c.toLowerCase()}:`)) head = head.slice(c.length + 1).trim();
    return clipSummary(`${head.replace(/[.:;\s]+$/, "")} — ${paras.slice(1).join(" ")}`);
  }
  return clipSummary(raw);
}

/** Decode the few HTML entities scraped titles carry. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** A stored company name fit for a title: entities decoded, "[Source: …]" tags dropped, placeholders rejected. */
export function cleanTitle(raw: string | null | undefined, max = 90): string | null {
  if (typeof raw !== "string") return null;
  const s = decodeEntities(raw)
    .replace(/\[source:[^\]]*\]/gi, " ")
    .replace(/^\[source\b[^\]]*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length < 2 || /^(source|untitled|unknown|n\/a)$/i.test(s)) return null;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** QA / erased accounts → "qa"; any @blockid.au (team, admin) → "internal". */
export function flagForEmail(email: string | null | undefined, adminEmail?: string | null): SubmissionFlag {
  if (typeof email !== "string" || !email.trim()) return null;
  const e = email.trim().toLowerCase();
  if (/^qa-/i.test(e) || isExcludedAccountEmail(e)) return "qa";
  if (/@blockid\.au$/i.test(e) || (adminEmail && e === adminEmail.trim().toLowerCase())) return "internal";
  return null;
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function ms(v: unknown): number | null {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

function secondsBetween(a: unknown, b: unknown): number | null {
  const x = ms(a);
  const y = ms(b);
  if (x === null || y === null || y < x) return null;
  return Math.round((y - x) / 1000);
}

/** Nearest-rank percentile (p in 0–100) of a non-empty list; null when empty. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}

// ─── Period ─────────────────────────────────────────────────────────────────

export type PeriodRange = "7d" | "30d" | "week";
const DAY_MS = 86_400_000;

function shiftKey(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return t.toISOString().slice(0, 10);
}

/** Monday (YYYY-MM-DD) of the week a calendar date falls in. */
export function mondayOf(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return shiftKey(dateKey, -((dow + 6) % 7));
}

/** Sydney Monday of the last COMPLETE Mon–Sun week before `now`. */
export function lastCompleteSydneyWeek(now: Date): string {
  return shiftKey(mondayOf(sydneyDateKey(now)), -7);
}

function fmtDay(key: string, withYear: boolean): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

/** Sydney week [Mon 00:00, next Mon 00:00) as a period. */
export function sydneyWeekPeriod(weekStart: string): ReportPeriod {
  const monday = mondayOf(weekStart);
  const next = shiftKey(monday, 7);
  return {
    range: "week",
    from: sydneyInstant(monday, 0).toISOString(),
    to: sydneyInstant(next, 0).toISOString(),
    label: `${fmtDay(monday, false)} – ${fmtDay(shiftKey(monday, 6), true)} (Sydney week)`,
    weekStart: monday,
  };
}

/** Resolve the page / cron query: 7d | 30d | week (+ week=YYYY-MM-DD, default last complete week). */
export function resolvePeriod(opts: { range?: string | null; week?: string | null; now?: Date } = {}): ReportPeriod {
  const now = opts.now ?? new Date();
  const range = opts.range === "30d" || opts.range === "week" ? opts.range : opts.range === "7d" ? "7d" : opts.week ? "week" : "7d";
  if (range === "week") {
    const wk = typeof opts.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(opts.week) && !Number.isNaN(Date.parse(opts.week)) ? opts.week : lastCompleteSydneyWeek(now);
    return sydneyWeekPeriod(wk);
  }
  const days = range === "30d" ? 30 : 7;
  return {
    range,
    from: new Date(now.getTime() - days * DAY_MS).toISOString(),
    to: now.toISOString(),
    label: `Last ${days} days`,
    weekStart: null,
  };
}

// ─── Raw records (what the loader reads) ────────────────────────────────────

type Obj = Record<string, unknown>;

export interface AnalysisRecord {
  id: string;
  created_at: string;
  user_id?: string | null;
  input_kind?: string | null;
  input_url?: string | null;
  input_filename?: string | null;
  input_text?: string | null;
  full_report_status?: string | null;
  full_report_started_at?: string | null;
  full_report_finished_at?: string | null;
  full_report_email?: string | null;
  summary_email?: string | null;
  svi_summary?: string | null;
  fr_version?: string | null;
  fr_company?: string | null;
  fr_pipeline?: unknown;
  fr_thesis?: string | null;
  fr_val_status?: string | null;
  fr_val_consensus?: unknown;
  fr_val_reason?: string | null;
  fr_report_id?: string | null;
}

export interface GuestOrderRecord {
  id: string;
  created_at: string;
  email?: string | null;
  input_type?: string | null;
  input_value?: string | null;
  input_filename?: string | null;
  status?: string | null;
  paid_amount_aud_cents?: number | null;
  delivered_at?: string | null;
  analysis_link?: string | null;
  sku?: string | null;
  legacy_summary?: string | null;
}

export interface ReportOrderRecord {
  id: string;
  created_at: string;
  user_id?: string | null;
  business_id?: string | null;
  product_sku?: string | null;
  amount_aud?: number | null;
  status?: string | null;
  paid_at?: string | null;
  generated_at?: string | null;
  delivered_at?: string | null;
  report_id?: string | null;
}

export interface AssembledReportRecord {
  id: string;
  created_at: string;
  user_id?: string | null;
  project_id?: string | null;
  title?: string | null;
  executive_summary?: string | null;
  status?: string | null;
  tier?: string | null;
}

export interface FundingReportRecord {
  id: string;
  created_at: string;
  updated_at?: string | null;
  user_id?: string | null;
  guest_email?: string | null;
  project_id?: string | null;
  status?: string | null;
  paid_via?: string | null;
}

export interface AiRunRecord {
  created_at: string;
  cost_usd: number | string | null;
  user_id?: string | null;
}

export interface SubmissionsInput {
  analyses: AnalysisRecord[];
  guestOrders: GuestOrderRecord[];
  reportOrders: ReportOrderRecord[];
  assembledReports: AssembledReportRecord[];
  fundingReports: FundingReportRecord[];
  aiRuns: AiRunRecord[];
  /** user id → e-mail */
  users: Map<string, string>;
  /** project id → name / description */
  projects: Map<string, { name: string | null; description: string | null }>;
  /** analysis id → e-mail on the free-report grant */
  grantEmails: Map<string, string>;
  /** Sum of every ai_runs cost in the period (null = ledger unreadable). */
  aiLedgerUsd: number | null;
}

// ─── AI cost attribution ────────────────────────────────────────────────────

/** Runs land a little after the job row's finish stamp (the last write). */
export const AI_RUN_WINDOW_SLACK_MS = 30_000;

export interface AiJobWindow {
  key: string;
  startMs: number;
  endMs: number;
  /** Signed-in job: only that user's runs. Anonymous job: only runs with no user. */
  userId: string | null;
}

/**
 * ai_runs carries no job id, so a run belongs to every job whose window
 * [start, end + slack] holds it and whose user matches (null ↔ null). A run
 * claimed by two overlapping jobs is split evenly and both are marked
 * `shared`. A job no run matched gets no entry (its cost stays unknown).
 */
export function attributeAiRuns(
  jobs: readonly AiJobWindow[],
  runs: readonly AiRunRecord[],
): Map<string, { costUsd: number; runs: number; shared: boolean }> {
  const out = new Map<string, { costUsd: number; runs: number; shared: boolean }>();
  for (const run of runs) {
    const t = ms(run.created_at);
    const cost = num(run.cost_usd);
    if (t === null || cost === null) continue;
    const uid = run.user_id ?? null;
    const owners = jobs.filter((j) => t >= j.startMs && t <= j.endMs + AI_RUN_WINDOW_SLACK_MS && (j.userId ?? null) === uid);
    if (owners.length === 0) continue;
    for (const j of owners) {
      const acc = out.get(j.key) ?? { costUsd: 0, runs: 0, shared: false };
      acc.costUsd += cost / owners.length;
      acc.runs += 1;
      if (owners.length > 1) acc.shared = true;
      out.set(j.key, acc);
    }
  }
  return out;
}

// ─── Row mapping ────────────────────────────────────────────────────────────

const INPUT_TYPE_LABELS: Record<string, string> = {
  website: "Website",
  website_url: "Website",
  pitch_deck: "Pitch deck",
  pitch_file: "Pitch deck",
  idea_text: "Idea description",
  existing_company_text: "Company description",
  description: "Description",
};

function analysisStatus(s: string | null | undefined): SubmissionStatus {
  switch (s) {
    case "done":
      return "done";
    case "done_partial":
    case "partial":
      return "partial";
    case "failed":
      return "failed";
    case "queued":
    case "running":
      return "in_progress";
    default:
      return s ? "in_progress" : "preview";
  }
}

function guestStatus(s: string | null | undefined): SubmissionStatus {
  switch (s) {
    case "delivered":
      return "done";
    case "failed":
      return "failed";
    case "refunded":
      return "refunded";
    case "abandoned":
    case "expired":
      return "abandoned";
    default:
      return "in_progress"; // pending / paid / analyzing
  }
}

function orderStatus(s: string | null | undefined): SubmissionStatus {
  switch ((s ?? "").toUpperCase()) {
    case "READY":
    case "SHARED":
      return "done";
    case "FAILED":
      return "failed";
    case "REFUNDED":
      return "refunded";
    case "PENDING":
    case "EXPIRED":
    case "CANCELLED":
    case "CANCELED":
      return "abandoned";
    default:
      return "in_progress"; // PAID / GENERATING / IN_REVIEW
  }
}

function genericStatus(s: string | null | undefined): SubmissionStatus {
  const v = (s ?? "").toLowerCase();
  if (v === "complete" || v === "completed" || v === "ready" || v === "done" || v === "delivered") return "done";
  if (v === "failed" || v === "error") return "failed";
  return "in_progress";
}

function consensusOf(raw: unknown): SubmissionValuation | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Obj;
  const low = num(c.lowAud);
  const mid = num(c.midAud);
  const high = num(c.highAud);
  if (low === null || mid === null || high === null || mid <= 0) return null;
  const conf = num(c.confidence);
  return { lowAud: low, midAud: mid, highAud: high, currency: "AUD", confidence: conf };
}

/** The first sentence that says WHY (skips "A reliable valuation is unavailable."). */
export function reasonSentence(s: string | null | undefined, max = 140): string | null {
  const c = clipSummary(s, 1000);
  if (!c) return null;
  const sentences = c.match(/[^.!?]+[.!?]?/g)?.map((x) => x.trim()).filter(Boolean) ?? [c];
  const why = sentences.find((x) => !/\b(unavailable|not estimable)\b/i.test(x)) ?? sentences[0];
  return clipSummary(why, max);
}

interface Draft extends Omit<SubmissionRow, "emailMasked" | "flag" | "aiCostUsd" | "aiCostBasis"> {
  email: string | null;
  aiCostUsd: number | null;
  aiCostBasis: AiCostBasis;
  /** For ai_runs attribution when no pipeline cost is stored. */
  window: { startMs: number; endMs: number; userId: string | null } | null;
  /** Rows where an unknown cost is a data gap (a report ran). */
  ranReport: boolean;
}

function fromAnalysis(a: AnalysisRecord, guest: GuestOrderRecord | undefined, ctx: SubmissionsInput): Draft {
  const pipeline = a.fr_pipeline && typeof a.fr_pipeline === "object" ? (a.fr_pipeline as Obj) : null;
  const pipelineCost = pipeline ? num(pipeline.costUsd) : null;
  const pipelineMs = pipeline ? num(pipeline.durationMs) : null;
  let status = analysisStatus(a.full_report_status);
  let billing: SubmissionBilling = a.user_id ? "account" : "free";
  let product = a.full_report_status ? "Score + business report (/analyze)" : "Score only (/analyze)";
  let paidAudCents: number | null = null;
  if (guest) {
    const paid = num(guest.paid_amount_aud_cents);
    billing = paid && paid > 0 ? "paid" : "unpaid";
    paidAudCents = paid && paid > 0 ? paid : null;
    product = `Full report (guest A$${paid ? (paid / 100).toFixed(2) : "?"})`;
    if (guest.status === "refunded") status = "refunded";
  } else if (ctx.grantEmails.has(a.id)) {
    billing = "free";
    product = "Free report (/analyze)";
  }

  const host = websiteHost(a.input_url);
  const company = cleanTitle(a.fr_company);
  const isText = a.input_kind === "idea_text" || a.input_kind === "existing_company_text";
  const title =
    company ??
    host ??
    str(a.input_filename) ??
    (isText ? clipSummary(a.input_text, 60) : null) ??
    "Untitled submission";
  const summary =
    thesisSummary(a.fr_thesis, company) ??
    (isText ? clipSummary(a.input_text) : null) ??
    clipSummary(guest?.legacy_summary) ??
    clipSummary(a.svi_summary);

  let valuation: SubmissionValuation | null = null;
  let valuationNote: string | null = null;
  if (a.fr_version === "tbr-v2") {
    if (a.fr_val_status === "unavailable") {
      valuationNote = `Not estimable — ${reasonSentence(a.fr_val_reason) ?? "no qualified revenue inputs"}`;
    } else {
      valuation = consensusOf(a.fr_val_consensus);
      if (!valuation && status === "done") valuationNote = "No valuation stored";
    }
  } else if (a.fr_version) {
    valuationNote = "First-analysis v1 report: no CFO valuation (SVI-based ranges are not shown, V04a)";
  } else {
    valuationNote = status === "preview" ? "Score only — no valuation run" : null;
  }

  const durationSec = pipelineMs !== null ? Math.round(pipelineMs / 1000) : secondsBetween(a.full_report_started_at, a.full_report_finished_at);
  const startMs = ms(a.full_report_started_at);
  const endMs = ms(a.full_report_finished_at);
  const email = str(a.full_report_email) ?? str(a.summary_email) ?? ctx.grantEmails.get(a.id) ?? str(guest?.email) ?? (a.user_id ? ctx.users.get(a.user_id) ?? null : null);

  return {
    id: a.id,
    source: "analysis",
    createdAt: a.created_at,
    kind: "valuation",
    product,
    billing,
    status,
    title,
    websiteHost: host,
    inputType: a.input_kind ? INPUT_TYPE_LABELS[a.input_kind] ?? a.input_kind : null,
    summary,
    valuation,
    valuationNote,
    aiCostUsd: pipelineCost,
    aiCostBasis: pipelineCost !== null ? "pipeline" : "unknown",
    durationSec,
    paidAudCents,
    email,
    window: pipelineCost === null && startMs !== null && endMs !== null ? { startMs, endMs, userId: a.user_id ?? null } : null,
    ranReport: Boolean(a.full_report_status),
  };
}

function fromGuestOrder(g: GuestOrderRecord): Draft {
  const paid = num(g.paid_amount_aud_cents);
  const isWeb = g.input_type === "website_url";
  const host = isWeb ? websiteHost(g.input_value) : null;
  const isText = g.input_type === "description";
  const status = guestStatus(g.status);
  const sku = str(g.sku);
  return {
    id: g.id,
    source: "guest_order",
    createdAt: g.created_at,
    kind: "valuation",
    product: sku === "report_full" ? "Full report (guest checkout)" : "Guest report (legacy flow)",
    billing: paid && paid > 0 ? "paid" : "unpaid",
    status,
    title: host ?? str(g.input_filename) ?? (isText ? clipSummary(g.input_value, 60) : null) ?? "Guest order",
    websiteHost: host,
    inputType: g.input_type ? INPUT_TYPE_LABELS[g.input_type] ?? g.input_type : null,
    summary: clipSummary(g.legacy_summary) ?? (isText ? clipSummary(g.input_value) : null),
    valuation: null,
    valuationNote: status === "done" ? "Legacy guest report: pre-V04a range not shown" : null,
    aiCostUsd: null,
    aiCostBasis: "unknown",
    durationSec: status === "done" ? secondsBetween(g.created_at, g.delivered_at) : null,
    paidAudCents: paid && paid > 0 ? paid : null,
    email: str(g.email),
    window: null,
    ranReport: status === "done" || status === "failed" || status === "refunded",
  };
}

function skuLabel(sku: string | null | undefined): string {
  if (sku && isPaygSkuId(sku)) return PAYG_SKUS[sku].label;
  return sku ? sku.replace(/_/g, " ") : "Report order";
}

function fromReportOrder(o: ReportOrderRecord, ctx: SubmissionsInput): Draft {
  const status = orderStatus(o.status);
  const amount = num(o.amount_aud);
  const project = o.business_id ? ctx.projects.get(o.business_id) : undefined;
  const start = o.paid_at ?? o.created_at;
  const end = o.generated_at ?? o.delivered_at ?? null;
  const startMs = ms(start);
  const endMs = ms(end);
  const isFunding = o.product_sku === "report_funding";
  return {
    id: o.id,
    source: "report_order",
    createdAt: o.created_at,
    kind: isFunding ? "funding_report" : "business_report",
    product: skuLabel(o.product_sku),
    billing: amount && amount > 0 && o.paid_at ? "paid" : o.paid_at ? "account" : "unpaid",
    status,
    title: cleanTitle(project?.name) ?? "Report order",
    websiteHost: null,
    inputType: null,
    summary: clipSummary(project?.description),
    valuation: null,
    valuationNote: null,
    aiCostUsd: null,
    aiCostBasis: "unknown",
    durationSec: secondsBetween(start, end),
    paidAudCents: amount && amount > 0 && o.paid_at ? amount : null,
    email: o.user_id ? ctx.users.get(o.user_id) ?? null : null,
    window: startMs !== null && endMs !== null ? { startMs, endMs, userId: o.user_id ?? null } : null,
    ranReport: status !== "abandoned",
  };
}

function fromAssembled(r: AssembledReportRecord, ctx: SubmissionsInput): Draft {
  const project = r.project_id ? ctx.projects.get(r.project_id) : undefined;
  const status = genericStatus(r.status);
  return {
    id: r.id,
    source: "assembled_report",
    createdAt: r.created_at,
    kind: "business_report",
    product: `Multi-agent report${r.tier ? ` (${r.tier})` : ""}`,
    billing: "account",
    status,
    title: cleanTitle(r.title) ?? cleanTitle(project?.name) ?? "Business report",
    websiteHost: null,
    inputType: null,
    summary: clipSummary(r.executive_summary) ?? clipSummary(project?.description),
    valuation: null,
    valuationNote: null,
    aiCostUsd: null,
    aiCostBasis: "unknown",
    durationSec: null,
    paidAudCents: null,
    email: r.user_id ? ctx.users.get(r.user_id) ?? null : null,
    window: null,
    ranReport: true,
  };
}

function fromFunding(f: FundingReportRecord, ctx: SubmissionsInput): Draft {
  const project = f.project_id ? ctx.projects.get(f.project_id) : undefined;
  const status = genericStatus(f.status);
  const startMs = ms(f.created_at);
  const endMs = ms(f.updated_at);
  return {
    id: f.id,
    source: "funding_report",
    createdAt: f.created_at,
    kind: "funding_report",
    product: `Money Finder report${f.paid_via ? ` (${f.paid_via})` : ""}`,
    billing: f.paid_via === "stripe" ? "paid" : f.user_id ? "account" : "free",
    status,
    title: cleanTitle(project?.name) ?? "Funding report",
    websiteHost: null,
    inputType: null,
    summary: clipSummary(project?.description),
    valuation: null,
    valuationNote: null,
    aiCostUsd: null,
    aiCostBasis: "unknown",
    durationSec: status === "done" ? secondsBetween(f.created_at, f.updated_at) : null,
    paidAudCents: null,
    email: str(f.guest_email) ?? (f.user_id ? ctx.users.get(f.user_id) ?? null : null),
    window: status === "done" && startMs !== null && endMs !== null ? { startMs, endMs, userId: f.user_id ?? null } : null,
    ranReport: true,
  };
}

// ─── Builder ────────────────────────────────────────────────────────────────

function emptyRecord<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
}

export function computeTotals(rows: readonly SubmissionRow[], emails: readonly (string | null)[], aiLedgerUsd: number | null): SubmissionTotals {
  const byKind = emptyRecord(SUBMISSION_KINDS);
  const byStatus = emptyRecord(SUBMISSION_STATUSES);
  const byBilling = emptyRecord(SUBMISSION_BILLINGS);
  let revenue = 0;
  let refunded = 0;
  let aiTotal = 0;
  let costed = 0;
  let unknown = 0;
  let valuations = 0;
  const durations: number[] = [];
  for (const r of rows) {
    byKind[r.kind] += 1;
    byStatus[r.status] += 1;
    byBilling[r.billing] += 1;
    if (r.paidAudCents) {
      if (r.status === "refunded") refunded += r.paidAudCents;
      else revenue += r.paidAudCents;
    }
    if (r.aiCostUsd !== null) {
      aiTotal += r.aiCostUsd;
      costed += 1;
    } else if (r.status !== "preview" && r.status !== "abandoned" && r.status !== "in_progress") {
      unknown += 1;
    }
    if (r.durationSec !== null && (r.status === "done" || r.status === "partial")) durations.push(r.durationSec);
    if (r.valuation) valuations += 1;
  }
  const identified = new Set(emails.filter((e): e is string => Boolean(e)).map((e) => e.trim().toLowerCase())).size;
  const anonymous = emails.filter((e) => !e).length;
  return {
    submissions: rows.length,
    byKind,
    byStatus,
    byBilling,
    people: { identified, anonymous },
    revenueAudCents: revenue,
    refundedAudCents: refunded,
    failures: byStatus.failed,
    ai: {
      totalUsd: Math.round(aiTotal * 10_000) / 10_000,
      avgPerReportUsd: costed > 0 ? Math.round((aiTotal / costed) * 10_000) / 10_000 : null,
      costedReports: costed,
      unknownCount: unknown,
      ledgerUsd: aiLedgerUsd === null ? null : Math.round(aiLedgerUsd * 10_000) / 10_000,
    },
    duration: { p50Sec: percentile(durations, 50), p90Sec: percentile(durations, 90), n: durations.length },
    valuations,
  };
}

export function buildSubmissionsReport(
  input: SubmissionsInput,
  opts: { period: ReportPeriod; includeInternal?: boolean; adminEmail?: string | null; now?: Date; warnings?: string[] },
): SubmissionsReport {
  const includeInternal = Boolean(opts.includeInternal);
  // Guest orders that paid for an analyses row merge into it.
  const analysisIds = new Set(input.analyses.map((a) => a.id));
  const guestByAnalysis = new Map<string, GuestOrderRecord>();
  const standaloneGuests: GuestOrderRecord[] = [];
  for (const g of input.guestOrders) {
    const link = str(g.analysis_link);
    if (link && analysisIds.has(link)) guestByAnalysis.set(link, g);
    else if (!link || !guestByAnalysis.has(link)) standaloneGuests.push(g);
  }
  // A report already counted via an analyses run / PAYG order is not counted twice.
  const countedReportIds = new Set<string>();
  for (const a of input.analyses) if (a.fr_report_id) countedReportIds.add(a.fr_report_id);
  for (const o of input.reportOrders) if (o.report_id) countedReportIds.add(o.report_id);

  const drafts: Draft[] = [
    ...input.analyses.map((a) => fromAnalysis(a, guestByAnalysis.get(a.id), input)),
    ...standaloneGuests.map((g) => fromGuestOrder(g)),
    ...input.reportOrders.map((o) => fromReportOrder(o, input)),
    ...input.assembledReports.filter((r) => !countedReportIds.has(r.id)).map((r) => fromAssembled(r, input)),
    ...input.fundingReports.map((f) => fromFunding(f, input)),
  ];

  // ai_runs attribution for rows with no pipeline telemetry.
  const jobs: AiJobWindow[] = drafts.flatMap((d) => (d.window ? [{ key: `${d.source}:${d.id}`, ...d.window }] : []));
  const attributed = attributeAiRuns(jobs, input.aiRuns);
  for (const d of drafts) {
    if (d.aiCostUsd !== null) continue;
    const a = attributed.get(`${d.source}:${d.id}`);
    if (a && a.runs > 0) {
      d.aiCostUsd = Math.round(a.costUsd * 10_000) / 10_000;
      d.aiCostBasis = a.shared ? "ai_runs_shared" : "ai_runs";
    }
  }

  const excluded = { qa: 0, internal: 0 };
  const kept: Array<{ row: SubmissionRow; email: string | null }> = [];
  for (const d of drafts) {
    const flag = flagForEmail(d.email, opts.adminEmail);
    if (flag && !includeInternal) {
      excluded[flag] += 1;
      continue;
    }
    const { email, window: _w, ranReport: _r, ...rest } = d;
    void _w;
    void _r;
    kept.push({ row: { ...rest, emailMasked: maskEmail(email), flag }, email });
  }
  kept.sort((x, y) => (x.row.createdAt < y.row.createdAt ? 1 : x.row.createdAt > y.row.createdAt ? -1 : 0));
  const rows = kept.map((k) => k.row);

  return {
    period: opts.period,
    generatedAt: (opts.now ?? new Date()).toISOString(),
    rows,
    totals: computeTotals(rows, kept.map((k) => k.email), input.aiLedgerUsd),
    excluded,
    includeInternal,
    warnings: opts.warnings ?? [],
  };
}

// ─── Loader ─────────────────────────────────────────────────────────────────

/** Loose query builder: the PostgREST chain the loader uses (service-role admin client). */
export interface SubmissionsQuery extends PromiseLike<{ data: unknown; error: unknown }> {
  select: (cols: string) => SubmissionsQuery;
  gte: (col: string, v: string) => SubmissionsQuery;
  lt: (col: string, v: string) => SubmissionsQuery;
  lte: (col: string, v: string) => SubmissionsQuery;
  in: (col: string, vals: string[]) => SubmissionsQuery;
  order: (col: string, opts: { ascending: boolean }) => SubmissionsQuery;
  limit: (n: number) => SubmissionsQuery;
}
export interface SubmissionsClient {
  from: (table: string) => SubmissionsQuery;
}

export const SOURCE_LIMIT = 2000;
export const AI_RUNS_LIMIT = 20_000;

export const ANALYSES_COLUMNS = [
  "id",
  "created_at",
  "user_id",
  "input_kind",
  "input_url",
  "input_filename",
  "input_text",
  "full_report_status",
  "full_report_started_at",
  "full_report_finished_at",
  "full_report_email",
  "summary_email",
  "svi_summary:svi->>summary",
  "fr_version:full_report_json->>version",
  "fr_company:full_report_json->>company",
  "fr_pipeline:full_report_json->pipeline",
  "fr_report_id:full_report_json->>reportId",
  "fr_thesis:full_report_json->report->executive->>thesis",
  "fr_val_status:full_report_json->report->valuation->>status",
  "fr_val_consensus:full_report_json->report->valuation->consensus",
  "fr_val_reason:full_report_json->report->valuation->>reason",
].join(", ");

export const GUEST_COLUMNS = [
  "id",
  "created_at",
  "email",
  "input_type",
  "input_value",
  "input_filename",
  "status",
  "paid_amount_aud_cents",
  "delivered_at",
  "analysis_link:report_data->fullReport->>analysisId",
  "sku:report_data->payg->>sku",
  "legacy_summary:report_data->analysis->>summary",
].join(", ");

export const REPORT_ORDER_COLUMNS = "id, created_at, user_id, business_id, product_sku, amount_aud, status, paid_at, generated_at, delivered_at, report_id";
export const ASSEMBLED_COLUMNS = "id, created_at, user_id, project_id, title, executive_summary, status, tier";
export const FUNDING_COLUMNS = "id, created_at, updated_at, user_id, guest_email, project_id, status, paid_via";

function errText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message?: unknown }).message ?? "error");
  return String(e ?? "error");
}

async function readRows<T>(q: SubmissionsQuery, label: string, warnings: string[]): Promise<T[]> {
  try {
    const { data, error } = await q;
    if (error) {
      warnings.push(`${label}: ${errText(error).slice(0, 160)}`);
      return [];
    }
    return Array.isArray(data) ? (data as T[]) : [];
  } catch (e) {
    warnings.push(`${label}: ${errText(e).slice(0, 160)}`);
    return [];
  }
}

function inPeriod(db: SubmissionsClient, table: string, cols: string, period: ReportPeriod): SubmissionsQuery {
  return db.from(table).select(cols).gte("created_at", period.from).lt("created_at", period.to).order("created_at", { ascending: false }).limit(SOURCE_LIMIT);
}

/**
 * Read every source for the period and build the report. Never throws;
 * `db === null` (Supabase not configured) → an empty report with a warning.
 */
export async function loadSubmissionsReport(
  db: SubmissionsClient | null,
  opts: { period: ReportPeriod; includeInternal?: boolean; adminEmail?: string | null; now?: Date },
): Promise<SubmissionsReport> {
  const warnings: string[] = [];
  const empty: SubmissionsInput = {
    analyses: [],
    guestOrders: [],
    reportOrders: [],
    assembledReports: [],
    fundingReports: [],
    aiRuns: [],
    users: new Map(),
    projects: new Map(),
    grantEmails: new Map(),
    aiLedgerUsd: null,
  };
  if (!db) return buildSubmissionsReport(empty, { ...opts, warnings: ["Supabase is not configured — no data."] });

  const { period } = opts;
  // Runs of a job that started in the period may land just after it ends.
  const runsTo = new Date(Date.parse(period.to) + 2 * 3_600_000).toISOString();
  const [analyses, guestOrders, reportOrders, assembledReports, fundingReports, aiRunsWide] = await Promise.all([
    readRows<AnalysisRecord>(inPeriod(db, "analyses", ANALYSES_COLUMNS, period), "analyses", warnings),
    readRows<GuestOrderRecord>(inPeriod(db, "guest_analyses", GUEST_COLUMNS, period), "guest_analyses", warnings),
    readRows<ReportOrderRecord>(inPeriod(db, "report_orders", REPORT_ORDER_COLUMNS, period), "report_orders", warnings),
    readRows<AssembledReportRecord>(inPeriod(db, "assembled_reports", ASSEMBLED_COLUMNS, period), "assembled_reports", warnings),
    readRows<FundingReportRecord>(inPeriod(db, "funding_reports", FUNDING_COLUMNS, period), "funding_reports", warnings),
    readRows<AiRunRecord>(
      db.from("ai_runs").select("created_at, cost_usd, user_id").gte("created_at", period.from).lt("created_at", runsTo).order("created_at", { ascending: true }).limit(AI_RUNS_LIMIT),
      "ai_runs",
      warnings,
    ),
  ]);
  const aiLedgerOk = !warnings.some((w) => w.startsWith("ai_runs"));
  const toMs = Date.parse(period.to);
  const aiLedgerUsd = aiLedgerOk
    ? aiRunsWide.reduce((s, r) => (Date.parse(r.created_at) < toMs ? s + (num(r.cost_usd) ?? 0) : s), 0)
    : null;
  if (aiRunsWide.length >= AI_RUNS_LIMIT) warnings.push(`ai_runs: read capped at ${AI_RUNS_LIMIT} rows — the ledger total is a floor.`);
  for (const [label, n] of [
    ["analyses", analyses.length],
    ["guest_analyses", guestOrders.length],
    ["report_orders", reportOrders.length],
  ] as const) {
    if (n >= SOURCE_LIMIT) warnings.push(`${label}: read capped at ${SOURCE_LIMIT} rows — narrow the period.`);
  }

  const userIds = new Set<string>();
  const projectIds = new Set<string>();
  for (const a of analyses) if (a.user_id) userIds.add(a.user_id);
  for (const o of reportOrders) {
    if (o.user_id) userIds.add(o.user_id);
    if (o.business_id) projectIds.add(o.business_id);
  }
  for (const r of assembledReports) {
    if (r.user_id) userIds.add(r.user_id);
    if (r.project_id) projectIds.add(r.project_id);
  }
  for (const f of fundingReports) {
    if (f.user_id) userIds.add(f.user_id);
    if (f.project_id) projectIds.add(f.project_id);
  }
  const analysisIds = analyses.map((a) => a.id);

  const [users, projects, grants] = await Promise.all([
    userIds.size ? readRows<{ id: string; email: string | null }>(db.from("app_users").select("id, email").in("id", [...userIds]), "app_users", warnings) : Promise.resolve([]),
    projectIds.size
      ? readRows<{ id: string; name: string | null; description: string | null }>(db.from("projects").select("id, name, description").in("id", [...projectIds]), "projects", warnings)
      : Promise.resolve([]),
    analysisIds.length
      ? readRows<{ analysis_id: string | null; email: string | null }>(db.from("free_report_grants").select("analysis_id, email").in("analysis_id", analysisIds), "free_report_grants", warnings)
      : Promise.resolve([]),
  ]);

  const input: SubmissionsInput = {
    analyses,
    guestOrders,
    reportOrders,
    assembledReports,
    fundingReports,
    aiRuns: aiRunsWide,
    users: new Map(users.filter((u) => u.email).map((u) => [u.id, u.email as string])),
    projects: new Map(projects.map((p) => [p.id, { name: p.name, description: p.description }])),
    grantEmails: new Map(grants.filter((g) => g.analysis_id && g.email).map((g) => [g.analysis_id as string, g.email as string])),
    aiLedgerUsd,
  };
  return buildSubmissionsReport(input, { ...opts, warnings });
}
