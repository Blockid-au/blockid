import { deepInfraReviewerCall, type ReviewerCall } from "@/lib/report-pipeline/report-reviewer";
import { withReportSpendScope } from "@/lib/ai/report-attempt-budget";
import { trackOriginWork, trackedJobDeps } from "@/lib/ops/origin-activity";
// The ReportV2 job runner for an `analyses` row (G28-C, 2026-09-21).
//
// Founder decision (G25-C) → the first two business reports per e-mail are
// free; review v3.26.0 P2 → they were the S32 seven-voice PDF, not the v3
// document the spec § 6 promises. This runner closes that gap: a free-grant
// run (guest or account) and an entitled member's intake run go through the
// SAME `orchestrateReport` the paid Trusted Business Report uses — tier
// `standard`, the full 16-section document, no trim — and the result is
// stored on the analyses row as a `FullReportV2Envelope`
// (`full_report_json`, discriminant `version: "tbr-v2"`, see types.ts).
//
// State machine and columns are the S32 ones (store.ts): `queued` → claim →
// `running` → `done` | `failed`, attempts bounded by FULL_REPORT_MAX_ATTEMPTS,
// the e-mail send-once claim on `full_report_emailed_at`. What differs:
//   * ONE pipeline run per grant — a row whose envelope already carries a
//     document is never orchestrated again (`already_done`); only a run that
//     produced nothing (fully degraded / threw) is retried by the cron, and
//     the attempt cap bounds that. There is no partial state: the
//     orchestrator degrades chapter by chapter itself and `assertReportUsable`
//     is the line between "a usable document" and "nothing".
//   * progress is the orchestrator's phase / pct, saved after every event so
//     the page can say "Gathering evidence · 35 %" instead of streaming
//     seven voices.
//   * delivery = the paid e-mail body (the 1-page investment view) + the PDF
//     twin (`renderTbrPdf`) + the signed page and PDF links of the existing
//     download-token path; the free-allowance ledger is stamped `sent` /
//     `failed` exactly as before (`recordFreeReportDelivery`).
//
// The document lives on the analyses row rather than `svi_snapshots`: a
// snapshot needs an svi_accounts row (a guest has none) and is UNIQUE per
// (account, day), so a second free run the same day would overwrite the
// first. One row = one document = one PDF, and no migration was needed.
//
// Every dependency is injectable; the colocated suite drives the runner with
// a stub orchestrator and an in-memory row — no model, no database.

import "server-only";

import { createRunStrikeLedger } from "@/lib/ai/run-strikes";
import { backgroundRunBudget, pipelineCallTimeouts } from "@/lib/report-pipeline/pipeline-timeouts";
import { callAI } from "@/lib/ai-client";
import { releaseGrantForFailedAnalysis } from "@/lib/reports/free-grants";
import { refundIntakeCreditsForFailedAnalysis } from "@/lib/analyses/credit-refund";
import { writeLastReportProvider, type LastReportProvider } from "@/lib/ai/last-report";
import { assertReportUsable, orchestrateReport, type AICallerResult, type PipelineEvent } from "@/lib/report-pipeline/orchestrator";
import { buildCriteriaData } from "@/lib/report-pipeline/run-for-project";
import { buildTbrQualityRow, recordTbrQualityAsync, type TbrQualityWriter } from "@/lib/report-pipeline/quality-log";
import type { AssembledReport } from "@/lib/report-pipeline/types";
import { PIPELINE_VERSION } from "@/lib/report-pipeline/version";
import type { DimensionChapter, ReportV2 } from "@/lib/report-v2/schema";
import type { SendReportEmailResult } from "@/lib/svi/email-report";
import type { InvestorIntentSnapshot } from "@/lib/intake/investor-intent";
import type { EvidenceItem } from "@/lib/svi-analysis";
import { buildDeterministicReport } from "./build";
import { downloadPath, mintDownloadToken } from "./download-token";
import {
  intakeFromRow,
  recordFreeReportDelivery,
  resolveDestinationEmail,
  type DeliveryOutcome,
} from "./job";
import {
  FULL_REPORT_MAX_ATTEMPTS,
  claimFullReportEmailSend,
  claimFullReportJob,
  finishFullReport,
  loadFullReportRow,
  releaseFullReportEmailSend,
  saveFullReportProgress,
  type FullReportRow,
} from "./store";
import { FULL_REPORT_V2_VERSION, isReportV2Envelope, type FullReportV2Envelope, type ReportV2ChapterDraft, type ReportV2Progress } from "./types";
import {
  applyPipelineEvent,
  documentDetail,
  failStages,
  finalizeStages,
  initialStages,
  stageDurationsMs,
} from "./stage-timeline";
import { recordStageTimings, type StageTimingsRow } from "./stage-timings";
import { commitFirstAnalysisRevision } from "./revision";

export type ReportV2JobOutcome =
  | { outcome: "not_claimable" }
  | { outcome: "no_signals" }
  /** The envelope already carried a document — nothing was orchestrated (the cost guard). */
  | { outcome: "already_done"; emailed: DeliveryOutcome }
  | { outcome: "done"; reportId: string; emailed: DeliveryOutcome; calls: number; degraded: number }
  | { outcome: "failed"; error: string; retryable: boolean };

/** `orchestrateReport` as the runner calls it (the seam the suite stubs). */
export type Orchestrate = (input: Parameters<typeof orchestrateReport>[0]) => Promise<AssembledReport>;

export interface ReportV2JobDeps {
  now: () => Date;
  claim: (id: string) => Promise<FullReportRow | null>;
  load: (id: string) => Promise<FullReportRow | null>;
  /**
   * Write the in-progress envelope. `claim.startedAt` is the
   * `full_report_started_at` this worker's claim stamped (27/09 review): the
   * write applies only while the row still carries it, so a reclaimed run's
   * old worker can never overwrite the new attempt.
   */
  saveProgress: (id: string, envelope: FullReportV2Envelope, claim?: { startedAt: string | null }) => Promise<boolean>;
  finish: (id: string, outcome: { status: "done" | "failed"; report: FullReportV2Envelope | null; error?: string | null }) => Promise<boolean>;
  orchestrate: Orchestrate;
  /** The dispatcher call the orchestrator makes per section. Bound to the row's user at start. */
  callAI: Parameters<typeof orchestrateReport>[0]["callAI"];
  /** G37 D35: cross-family reviewer transport (DeepInfra Llama-3.3-70B-Turbo); absent → no review pass. */
  reviewCall?: ReviewerCall | null;
  deliver: (row: FullReportRow, envelope: FullReportV2Envelope, opts?: { force?: boolean }) => Promise<DeliveryOutcome>;
  /** Quality telemetry (tbr-quality.jsonl) — optional, never throws. */
  qualityWriter?: TbrQualityWriter;
  /** Review v3.27.0 P1: give the address its free allowance back after a terminal failure (rows released). */
  releaseGrant: (analysisId: string) => Promise<number>;
  /** AF04: give back credits a signed-in founder paid for this run (0 when none). Optional for older test deps. */
  refundCredits?: (analysisId: string) => Promise<number>;
  /** S32-C — "which model wrote the last report" for /api/status. Optional, never throws. */
  recordLastReport?: (rec: LastReportProvider) => void;
  /** How often the progress envelope is written (ms). */
  progressEveryMs: number;
  /**
   * 26/09 — how often the worker stamps `heartbeatAt` (+ the live call
   * count) while the pipeline runs, so the page can tell "working" from
   * "stalled" between stage events. 0 = off (the suite).
   */
  heartbeatEveryMs?: number;
  /** 26/09 — append the finished run's stage durations to the ETA ledger. Optional, never throws. */
  recordStageTimings?: (row: StageTimingsRow) => Promise<void>;
  /** G34 F02/S3 — immutable revision of the finished document (revision.ts). Optional, best-effort. */
  commitRevision?: (row: FullReportRow, envelope: FullReportV2Envelope, sviVersion: string) => Promise<unknown>;
  /**
   * G35 P2-3 — settle a paid guest Full order handed to this analysis
   * (`guest_analyses.report_data.fullReport.analysisId`, full-settle.ts):
   * `done` → delivered; terminal `failed` (attempts exhausted) → failed +
   * "refund needed" ops alert. Called only for rows with a delivery address
   * (every guest Full row has one); a row no order points at matches
   * nothing. Optional, never fails the run.
   */
  settleGuestOrder?: (analysisId: string, outcome: { status: "done" } | { status: "failed"; error: string }) => Promise<unknown>;
}

/** G35 P2-3 — best-effort guest-order settlement (see ReportV2JobDeps.settleGuestOrder). */
async function settleLinkedGuestOrder(
  deps: ReportV2JobDeps,
  row: Pick<FullReportRow, "id" | "full_report_email">,
  outcome: { status: "done" } | { status: "failed"; error: string },
): Promise<void> {
  if (!deps.settleGuestOrder || !row.full_report_email) return;
  await Promise.resolve()
    .then(() => deps.settleGuestOrder!(row.id, outcome))
    .catch((err: unknown) => console.error("[report-v2-job] guest order settle failed —", err instanceof Error ? err.message : String(err), { analysisId: row.id }));
}

/**
 * The dispatcher, scoped to ONE analyses row (its own per-agent semaphore
 * slot, like `svi:<account>:<project>` on the paid path, so concurrent free
 * runs never serialise through one bucket) and bound to the row's user —
 * null for a guest (ai_runs.user_id is nullable). No per-user fairness cap
 * on a report run, for the reason documented in run-for-project.
 */
export function makeReportCaller(analysisId: string, _userId: string | null): ReportV2JobDeps["callAI"] {
  // Review v3.27.0 P1: the same discipline as the paid drain — G28-B stage
  // timeouts (never one 120 s attempt that outlives the run), ONE run-scoped
  // strike ledger, and no per-user fairness cap (`userId` would queue a
  // report run behind the S31 interactive cap and degrade W1 — see
  // run-for-project.ts). The row's user still lands on `ai_runs` through the
  // orchestrator's dispatch options.
  const runStrikes = createRunStrikeLedger();
  return async (system, user, maxTokens, taskClass, hint): Promise<AICallerResult> => {
    const r = await callAI({
      policy: "blockid-report-v1",
      system,
      user,
      maxTokens,
      ...pipelineCallTimeouts(hint),
      agentId: `svi:analysis:${analysisId}`,
      taskClass,
      runStrikes,
    });
    return { text: r.text, costUsd: r.cost_usd, provider: r.via ?? r.provider, model: r.model, tokensIn: r.usage?.input_tokens, tokensOut: r.usage?.output_tokens };
  };
}

/** A fresh envelope for a run that has just been claimed. */
export function newEnvelope(analysisId: string, company: string, now: Date): FullReportV2Envelope {
  return {
    version: FULL_REPORT_V2_VERSION,
    analysisId,
    company,
    generatedAt: now.toISOString(),
    report: null,
    reportId: null,
    progress: { phase: "starting", pct: 0, at: now.toISOString(), chaptersDone: 0 },
  };
}

/** Fold one orchestrator event into the page's progress line. Exported for the suite. */
export function progressFromEvent(prev: ReportV2Progress, ev: PipelineEvent, now: Date): ReportV2Progress {
  const at = now.toISOString();
  switch (ev.type) {
    case "context":
      return { ...prev, phase: "gather", pct: Math.max(prev.pct, 5), at };
    case "gather_complete":
      return { ...prev, phase: "analyze", pct: Math.max(prev.pct, 15), at };
    case "progress":
      return { ...prev, phase: String(ev.phase), pct: Math.max(prev.pct, ev.total > 0 ? Math.round((ev.completed / ev.total) * 100) : prev.pct), at };
    case "dimension_complete":
      return { ...prev, chaptersDone: prev.chaptersDone + 1, at };
    case "executive_complete":
      return { ...prev, phase: "synthesis", pct: Math.max(prev.pct, 90), at };
    case "audit_complete":
      return { ...prev, phase: "audit", pct: Math.max(prev.pct, 95), at };
    case "done":
      return { ...prev, phase: "done", pct: 100, at };
    default:
      return { ...prev, at };
  }
}

/** ER3: fold a finished chapter into the envelope's draft list (one entry per dimension, latest wins). Exported for the suite. */
export function upsertChapterDraft(list: ReportV2ChapterDraft[], chapter: DimensionChapter): ReportV2ChapterDraft[] {
  const verdict = typeof chapter.verdict === "string" ? chapter.verdict : "";
  const entry: ReportV2ChapterDraft = {
    dim: chapter.dim,
    title: chapter.title,
    ownerAgent: chapter.ownerAgent,
    score: Math.round(chapter.score),
    band: String(chapter.band),
    verdict: verdict.length > 600 ? `${verdict.slice(0, 597)}…` : verdict,
    degraded: Boolean(chapter.degraded),
  };
  return [...list.filter((c) => c.dim !== entry.dim), entry];
}

/** Provider / model tally over the run's calls (the document itself carries no model names). */
export type CallTally = Map<string, { provider: string; model: string; n: number; costUsd: number }>;

/** Total US$ across the tally (review v3.27.0 P3: degraded runs must record real spend). */
export function tallyCost(tally: CallTally): number {
  let total = 0;
  for (const t of tally.values()) total += t.costUsd;
  return Math.round(total * 10_000) / 10_000;
}

/** Recover the separately stored user decision request without trusting arbitrary row JSON. */
export function investorIntentFromRow(row: FullReportRow): InvestorIntentSnapshot | undefined {
  const candidate = row.intake?.investorIntent as Partial<InvestorIntentSnapshot> | undefined;
  if (
    candidate?.version !== "investor-intent-v1" ||
    !Array.isArray(candidate.requestedOutputs) ||
    !Array.isArray(candidate.userQuestions) ||
    typeof candidate.digestSha256 !== "string"
  ) return undefined;
  return candidate as InvestorIntentSnapshot;
}

/** Website pages are public, founder-submitted sources, never verified connector data. */
export function websiteEvidenceFromRow(row: FullReportRow): EvidenceItem[] {
  if (row.input_kind !== "website") return [];
  const structured = row.intake?.structured as { pages?: unknown } | undefined;
  if (!Array.isArray(structured?.pages)) return [];
  return structured.pages.flatMap((value) => {
    const page = value as { url?: unknown; title?: unknown; status?: unknown };
    if (page.status !== "available" || typeof page.url !== "string") return [];
    return [{
      evidence_type: "url",
      confidence_level: "public_url",
      dimension: "ptd",
      label: typeof page.title === "string" && page.title.trim() ? `${page.title.trim()} — ${page.url}` : page.url,
      origin: "founder_text" as const,
    }];
  });
}

/**
 * The criteria data a first analysis can honestly supply: the website the
 * visitor typed for a website analysis. Without it GATHER had no link, so the
 * tech audit, public research (R01) and market research all skipped on every
 * website run. A URL inside a deck is NOT promoted — R01 only follows links
 * the visitor supplied explicitly.
 */
export function criteriaDataFromRow(row: Pick<FullReportRow, "input_kind" | "input_url">): ReturnType<typeof buildCriteriaData> {
  const data = buildCriteriaData(null);
  const url = row.input_kind === "website" ? publicWebsiteUrl(row.input_url) : null;
  if (url) data.website = { ...data.website, links: [{ url, label: "Website" }] };
  return data;
}

function publicWebsiteUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname.includes(".")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Wrap the dispatcher call so every answered call is counted by provider + model. */
export function tallyingCaller(inner: ReportV2JobDeps["callAI"], tally: CallTally): ReportV2JobDeps["callAI"] {
  return async (system, user, maxTokens, taskClass, hint) => {
    const r = await inner(system, user, maxTokens, taskClass, hint);
    if (typeof r !== "string") {
      const provider = r.provider ?? "";
      const model = r.model ?? "";
      const key = `${provider}|${model}`;
      const cur = tally.get(key) ?? { provider, model, n: 0, costUsd: 0 };
      cur.n += 1;
      cur.costUsd += typeof r.costUsd === "number" && Number.isFinite(r.costUsd) ? r.costUsd : 0;
      tally.set(key, cur);
    }
    return r;
  };
}

/** The /api/status record for a finished v2 run: the most-used provider + model, chapters written / degraded. */
export function lastReportRecordV2(analysisId: string, report: ReportV2, tally: CallTally, now: Date): LastReportProvider {
  const ranked = [...tally.values()].sort((a, b) => b.n - a.n);
  const primary = ranked[0] ?? null;
  return {
    at: now.toISOString(),
    analysis_id: analysisId,
    provider: primary?.provider ?? "",
    model: primary?.model ?? "",
    models: ranked.map((m) => `${m.model} via ${m.provider}`),
    sections: {},
    sections_written: report.dimensions.filter((d) => !d.degraded).length,
    sections_failed: report.dimensions.filter((d) => d.degraded).length,
  };
}

/**
 * The heartbeat keeps stamping this long past the run's deadline (the
 * orchestrator degrades instead of overrunning, so a worker still alive past
 * this is stuck — the stale band and the cron's reclaim take over).
 */
export const HEARTBEAT_GRACE_MS = 60_000;

/** How long the runner waits for a progress write in flight before it writes the final state. */
const SAVER_DRAIN_MS = 5_000;

export interface ProgressSaver {
  /** Ask for the latest envelope to be written. Coalesces while a write is in flight. */
  request(): void;
  /** Resolves when no write is in flight and none is pending (the suite). */
  idle(): Promise<void>;
  /** Stop accepting requests (a pending catch-up is dropped); resolves when the write in flight settles, or after `maxWaitMs`. */
  stop(maxWaitMs?: number): Promise<void>;
}

/**
 * Single-flight progress writer (27/09 review P1). Events (8 × dimension_start
 * back to back) and the 10 s heartbeat used to fire overlapping full-envelope
 * UPDATEs; they could land out of order and the page saw stages / draft
 * chapters go backwards. Now at most ONE write is in flight; a request that
 * arrives meanwhile only sets a dirty flag, and ONE catch-up write of the
 * then-latest envelope follows when the first settles. Writes are therefore
 * applied in order, and the last one carries the newest state. A failed
 * write is swallowed (the store logs it) — progress is best effort.
 */
export function createProgressSaver(write: () => Promise<unknown>): ProgressSaver {
  let inFlight: Promise<void> | null = null;
  let dirty = false;
  let stopped = false;
  const run = (): void => {
    dirty = false;
    const p: Promise<void> = (async () => {
      try {
        await write();
      } catch {
        /* progress is best effort */
      }
    })().then(() => {
      if (inFlight === p) inFlight = null;
      if (dirty && !stopped) run();
    });
    inFlight = p;
  };
  return {
    request() {
      if (stopped) return;
      if (inFlight) {
        dirty = true;
        return;
      }
      run();
    },
    async idle() {
      while (inFlight) await inFlight;
    },
    async stop(maxWaitMs = SAVER_DRAIN_MS) {
      stopped = true;
      dirty = false;
      const current = inFlight;
      if (!current) return;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
        (timer as { unref?: () => void }).unref?.();
      });
      await Promise.race([current, timeout]);
      if (timer) clearTimeout(timer);
    },
  };
}

export async function runReportV2Job(id: string, deps: ReportV2JobDeps = defaultReportV2Deps()): Promise<ReportV2JobOutcome> {
  return trackOriginWork("report_v2_job", () => runReportV2JobTracked(id, trackedJobDeps("report_v2_job", deps)), id);
}

async function runReportV2JobTracked(id: string, deps: ReportV2JobDeps): Promise<ReportV2JobOutcome> {
  const row = await deps.claim(id);
  if (!row) return { outcome: "not_claimable" };

  // The cost guard: one pipeline run per grant. A claimed row that already
  // holds a document (a failed e-mail left it `failed`? no — only a run that
  // produced nothing is ever `failed`; this is belt and braces for a row
  // re-queued by hand) is delivered, never re-orchestrated.
  const existing = isReportV2Envelope(row.full_report_json) ? row.full_report_json : null;
  if (existing?.report) {
    await deps.finish(id, { status: "done", report: existing, error: null });
    await settleLinkedGuestOrder(deps, row, { status: "done" });
    const fresh = (await deps.load(id)) ?? row;
    const emailed = await deps.deliver({ ...fresh, full_report_status: "done", full_report_json: existing }, existing);
    return { outcome: "already_done", emailed };
  }

  const intake = intakeFromRow(row);
  if (!intake) {
    await deps.finish(id, { status: "failed", report: null, error: "analysis has no signals to score" });
    // The cron re-claims it while attempts remain; the last one is terminal.
    if ((row.full_report_attempts ?? 0) >= FULL_REPORT_MAX_ATTEMPTS) {
      await settleLinkedGuestOrder(deps, row, { status: "failed", error: "analysis has no signals to score" });
    }
    return { outcome: "no_signals" };
  }

  // The same deterministic scoring the screen showed (computeSVI over the
  // stored signals) — the pipeline's baseline, and the startup name.
  const built = buildDeterministicReport({
    analysisId: id,
    intake,
    meta: { url: row.input_url, filename: row.input_filename, chars: row.input_chars, truncated: row.input_truncated },
    now: deps.now(),
  });
  const envelope = newEnvelope(id, built.echo.company, deps.now());
  const runBudget = backgroundRunBudget();
  // 26/09 — the stage timeline: upload, reading and the baseline score are
  // already done (real numbers from the saved row); the pipeline stages
  // flip as the orchestrator's events arrive. The deadline caps the ETA.
  const claimedAt = deps.now().toISOString();
  envelope.stages = initialStages({
    createdAt: row.created_at || claimedAt,
    claimedAt,
    document: documentDetail(row),
    company: built.echo.company,
    baselineSvi: built.analysis.totalSVI,
    stageLabel: built.analysis.stageLabel,
  });
  const deadlineMs = deps.now().getTime() + runBudget.deadlineMs;
  envelope.deadlineAt = new Date(deadlineMs).toISOString();
  envelope.heartbeatAt = claimedAt;
  // 27/09 review: every progress write is scoped to THIS worker's claim (the
  // started_at its claim stamped). After a stuck-run reclaim the row carries
  // the new attempt's stamp and this worker's late writes match nothing.
  const claim = { startedAt: row.full_report_started_at ?? null };
  await deps.saveProgress(id, envelope, claim);

  const tally: CallTally = new Map();
  const callsSoFar = () => {
    let n = 0;
    for (const t of tally.values()) n += t.n;
    return n;
  };
  // One write in flight at a time, catch-up after it settles — see createProgressSaver.
  const saver = createProgressSaver(() => trackOriginWork("report_progress", () => deps.saveProgress(id, envelope, claim)));
  let lastSaved = deps.now().getTime();
  let done: Extract<PipelineEvent, { type: "done" }> | null = null;
  const onEvent = (ev: PipelineEvent) => {
    if (ev.type === "done") done = ev;
    if (ev.type === "dimension_complete") envelope.draftChapters = upsertChapterDraft(envelope.draftChapters ?? [], ev.chapter);
    envelope.progress = { ...progressFromEvent(envelope.progress, ev, deps.now()), calls: callsSoFar() };
    const stageChanged = envelope.stages ? applyPipelineEvent(envelope.stages, ev, deps.now().toISOString()) : false;
    const t = deps.now().getTime();
    if (stageChanged || t - lastSaved >= deps.progressEveryMs || ev.type === "dimension_complete" || ev.type === "gather_complete") {
      lastSaved = t;
      saver.request();
    }
  };

  // 26/09 — the heartbeat: while the pipeline is inside a long model call no
  // event fires for a minute or more; the worker still says it is alive (and
  // how many AI calls have answered) so the page never looks hung.
  // 27/09 review: it stops HEARTBEAT_GRACE_MS past the run's deadline — a
  // worker still going by then is stuck, and the page must be allowed to
  // say so (stale band) instead of hearing "alive" forever.
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stopHeartbeat = () => {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  };
  if ((deps.heartbeatEveryMs ?? 0) > 0) {
    heartbeat = setInterval(() => {
      const nowMs = deps.now().getTime();
      if (nowMs > deadlineMs + HEARTBEAT_GRACE_MS) {
        stopHeartbeat();
        return;
      }
      envelope.heartbeatAt = new Date(nowMs).toISOString();
      envelope.progress = { ...envelope.progress, calls: callsSoFar() };
      saver.request();
    }, deps.heartbeatEveryMs);
    (heartbeat as { unref?: () => void }).unref?.();
  }

  const t0 = deps.now().getTime();
  const savedScope = (row.intake as { aiBudgetScope?: unknown } | null)?.aiBudgetScope;
  const spendScope = typeof savedScope === "string" && /^blockid:intake:[a-f0-9-]{36}$/.test(savedScope) ? savedScope : `blockid:analysis:${id}`;
  let report: AssembledReport;
  try {
    report = await deps.orchestrate({
      // A synthetic account id — the report is keyed to the analyses row, not
      // to an svi_accounts row (the deck flow uses the same pattern).
      accountId: `analysis:${id}`,
      // A guest has no app_users row: every consumer of userId is nullable
      // (ai_runs.user_id, connector lookups behind .catch) — see the header.
      userId: (row.user_id ?? null) as unknown as string,
      ownerUserId: row.user_id ?? null,
      startupName: built.echo.company,
      rawText: intake.rawText,
      scoringSourceText: intake.scoringSourceText,
      investorIntent: investorIntentFromRow(row),
      sviAnalysis: built.analysis,
      evidenceItems: websiteEvidenceFromRow(row),
      criteriaData: criteriaDataFromRow(row),
      tier: "standard",
      tierV2: "standard",
      locale: "en",
      // Review v3.27.0 P1: the background budget (420 s / 48 calls) — the
      // interactive default (120 s / 30) degraded every free run to cards.
      ...runBudget,
      callAI: tallyingCaller((...args) => withReportSpendScope(spendScope, () => deps.callAI(...args)), tally),
      // G37 D35: the reviewer's spend lands on the same report ledger.
      reviewCall: deps.reviewCall ? (...args) => withReportSpendScope(spendScope, () => deps.reviewCall!(...args)) : null,
      onEvent,
    });
    assertReportUsable(report);
  } catch (err) {
    // No progress write may land after the final state: stop the saver and
    // let the write in flight settle first (the store's status guard is the
    // backstop for one that outlives the drain wait).
    stopHeartbeat();
    await saver.stop();
    const message = err instanceof Error ? err.message : String(err);
    const fully = err instanceof Error && err.name === "ReportFullyDegradedError";
    console.error(`[report-v2-job] pipeline ${fully ? "fully degraded" : "failed"} —`, message, { analysisId: id });
    // A fully-degraded run is logged as a quality row without a document so
    // /api/status.tbr_quality sees the outage (the paid path does the same).
    const degradedErr = err as { degradedSections?: unknown; calls?: unknown };
    if (typeof degradedErr?.degradedSections === "number" && typeof degradedErr?.calls === "number") {
      await recordTbrQualityAsync(
        buildTbrQualityRow({
          projectId: null,
          snapshotId: null,
          tier: "standard",
          report: null,
          calls: degradedErr.calls,
          // Real spend of the degraded run (review v3.27.0 P3) — the tally
          // carries every answered call's cost.
          costUsd: tallyCost(tally),
          durationMs: deps.now().getTime() - t0,
          degradedSections: degradedErr.degradedSections,
          sviVersion: built.analysis.version,
          pipelineVersion: PIPELINE_VERSION,
          now: deps.now(),
        }),
        deps.qualityWriter,
      ).catch(() => undefined);
    }
    envelope.progress = { ...envelope.progress, phase: "failed", at: deps.now().toISOString(), calls: callsSoFar() };
    // 26/09: the stage it stopped at reads failed — a machine reason, never the raw error.
    if (envelope.stages) failStages(envelope.stages, deps.now().toISOString(), fully ? "degraded" : /deadline/i.test(message) ? "deadline" : "error");
    await deps.finish(id, { status: "failed", report: envelope, error: message });
    // The cron re-claims a `failed` row while attempts < FULL_REPORT_MAX_ATTEMPTS.
    const retryable = (row.full_report_attempts ?? 0) < FULL_REPORT_MAX_ATTEMPTS;
    if (!retryable) {
      // Review v3.27.0 P1: attempts exhausted → the address gets its free
      // allowance back (nothing was delivered), and the panel says so.
      const released = await deps.releaseGrant(id).catch(() => 0);
      if (released) console.warn("[report-v2-job] free grant released after terminal failure", { analysisId: id, released });
      const refunded = await (deps.refundCredits?.(id) ?? Promise.resolve(0)).catch(() => 0);
      if (refunded) console.warn("[report-v2-job] credits refunded after terminal failure", { analysisId: id, refunded });
      await settleLinkedGuestOrder(deps, row, { status: "failed", error: message });
    }
    return { outcome: "failed", error: message, retryable };
  } finally {
    stopHeartbeat();
  }
  await saver.stop();

  const stats = done as Extract<PipelineEvent, { type: "done" }> | null;
  const reportV2 = report.reportV2 ?? null;
  if (!reportV2) {
    // The orchestrator always attaches the projection on a usable run; a
    // missing document is a bug, not a degraded report — say so and retry.
    const error = "pipeline returned no ReportV2 document";
    console.error(`[report-v2-job] ${error}`, { analysisId: id, reportId: report.id });
    if (envelope.stages) failStages(envelope.stages, deps.now().toISOString(), "error");
    await deps.finish(id, { status: "failed", report: envelope, error });
    const retryable = (row.full_report_attempts ?? 0) < FULL_REPORT_MAX_ATTEMPTS;
    if (!retryable) {
      await deps.releaseGrant(id).catch(() => 0);
      await (deps.refundCredits?.(id) ?? Promise.resolve(0)).catch(() => 0);
      await settleLinkedGuestOrder(deps, row, { status: "failed", error });
    }
    return { outcome: "failed", error, retryable };
  }

  const finishedAt = deps.now();
  envelope.report = { ...reportV2, snapshotId: reportV2.snapshotId || `analysis:${id}`, source: "pipeline" };
  envelope.reportId = report.id;
  envelope.completedAt = finishedAt.toISOString();
  envelope.progress = { ...envelope.progress, phase: "done", pct: 100, at: finishedAt.toISOString(), chaptersDone: reportV2.dimensions.length, calls: callsSoFar() };
  if (envelope.stages) finalizeStages(envelope.stages, finishedAt.toISOString());
  envelope.pipeline = {
    calls: stats?.calls ?? report.llmCalls ?? 0,
    costUsd: stats?.costUsd ?? 0,
    durationMs: stats?.totalMs ?? finishedAt.getTime() - t0,
    degradedSections: stats?.degradedSections ?? reportV2.quality.degradedSections ?? [],
    deadlineHit: stats?.deadlineHit ?? false,
    pipelineVersion: reportV2.pipelineVersion ?? PIPELINE_VERSION,
  };

  // G19-S46 quality telemetry — the same row the paid path writes (no snapshot id).
  await recordTbrQualityAsync(
    buildTbrQualityRow({
      projectId: null,
      snapshotId: null,
      tier: "standard",
      report: reportV2,
      calls: envelope.pipeline.calls,
      costUsd: envelope.pipeline.costUsd,
      durationMs: envelope.pipeline.durationMs,
      words: report.totalWords,
      consistencyIssues: report.consistencyIssues?.length ?? 0,
      sviVersion: built.analysis.version,
      pipelineVersion: envelope.pipeline.pipelineVersion,
      now: finishedAt,
      budgetOverruns: stats?.budgetOverruns ?? 0,
      verdictTrimmed: stats?.verdictTrimmed ?? 0,
      autoCited: stats?.autoCited ?? 0,
      ...(stats?.sectionModels ? { sectionModels: stats.sectionModels } : {}),
    }),
    deps.qualityWriter,
  ).catch(() => undefined);
  try {
    deps.recordLastReport?.(lastReportRecordV2(id, reportV2, tally, finishedAt));
  } catch {
    /* observability never blocks delivery */
  }
  // 26/09 — the ETA ledger behind "usually ~Xs" (medians of recent real runs).
  if (envelope.stages && deps.recordStageTimings) {
    await deps
      .recordStageTimings({ ts: finishedAt.toISOString(), totalMs: finishedAt.getTime() - t0, stages: stageDurationsMs(envelope.stages) })
      .catch(() => undefined);
  }

  await deps.finish(id, { status: "done", report: envelope, error: null });
  await settleLinkedGuestOrder(deps, row, { status: "done" });
  // G34 F02/S3 — immutable revision (history / trend). Best-effort: never fails the run or its delivery.
  await Promise.resolve().then(() => deps.commitRevision?.(row, envelope, built.analysis.version)).catch(() => undefined);
  const fresh = (await deps.load(id)) ?? row;
  const emailed = await deps.deliver({ ...fresh, full_report_status: "done", full_report_json: envelope }, envelope);
  return {
    outcome: "done",
    reportId: report.id,
    emailed,
    calls: envelope.pipeline.calls,
    degraded: envelope.pipeline.degradedSections.length,
  };
}

// ── Delivery ─────────────────────────────────────────────────────────────

export interface DeliverV2Deps {
  now: () => Date;
  resolveEmail: (row: FullReportRow) => Promise<string | null>;
  claimSend: (id: string) => Promise<boolean>;
  releaseSend: (id: string, reason: string) => Promise<void>;
  renderPdf: (report: ReportV2) => Promise<Buffer | null>;
  send: (args: { to: string; analysisId: string; report: ReportV2; pdf: Buffer | null; pageUrl: string; pdfUrl: string | null }) => Promise<SendReportEmailResult>;
  /** The free-allowance ledger stamp (`sent` / `failed`) + funnel event — shared with the S32 deliverer. */
  recordDelivery?: (row: FullReportRow, status: "sent" | "failed") => Promise<void>;
  /** Origin for the links in the e-mail. */
  siteUrl: () => string;
  /** Mint the signed token the links carry (null when no secret is configured). */
  mintToken: (analysisId: string) => string | null;
}

/** The signed links a mail client with no cookie can open: the on-page report and the PDF. Exported for the suite. */
export function deliveryLinks(analysisId: string, token: string | null, base: string): { pageUrl: string; pdfUrl: string | null } {
  const origin = base.replace(/\/+$/, "");
  const page = `${origin}/analyze/${encodeURIComponent(analysisId)}`;
  return {
    pageUrl: token ? `${page}?t=${encodeURIComponent(token)}` : page,
    pdfUrl: token ? `${origin}${downloadPath(analysisId, token)}` : null,
  };
}

/**
 * E-mail the v3 document once per row (send-once claim on
 * `full_report_emailed_at`; `force` = the "Resend report" button with its own
 * daily limit). `sent` stamps the free-allowance ledger; a send that provably
 * failed gives the claim back and stamps `failed` (never un-delivers).
 */
export async function deliverReportV2(
  row: FullReportRow,
  envelope: FullReportV2Envelope,
  opts: { force?: boolean } = {},
  deps: DeliverV2Deps = defaultDeliverV2Deps(),
): Promise<DeliveryOutcome> {
  if (row.full_report_status !== "done" || !envelope.report) return "not_done";
  const to = await deps.resolveEmail(row);
  if (!to) return "no_destination";

  if (!opts.force) {
    const mine = await deps.claimSend(row.id);
    if (!mine) return "already_sent";
  }

  try {
    const token = deps.mintToken(row.id);
    const links = deliveryLinks(row.id, token, deps.siteUrl());
    const pdf = await deps.renderPdf(envelope.report).catch((err: unknown) => {
      console.warn("[report-v2-job] PDF render failed — sending the links only", err instanceof Error ? err.message : String(err), { analysisId: row.id });
      return null;
    });
    const result = await deps.send({ to, analysisId: row.id, report: envelope.report, pdf, pageUrl: links.pageUrl, pdfUrl: links.pdfUrl });
    if (!result.ok) {
      if (!opts.force) await deps.releaseSend(row.id, result.reason ?? "send_failed");
      await recordSafely(deps, row, "failed");
      return result.reason === "unsubscribed" ? "unsubscribed" : "send_failed";
    }
    console.info("[report-v2-job] report emailed", { analysisId: row.id, pdfAttached: result.pdfAttached ?? false, forced: Boolean(opts.force) });
    await recordSafely(deps, row, "sent");
    return "sent";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[report-v2-job] delivery failed —", message, { analysisId: row.id });
    if (!opts.force) await deps.releaseSend(row.id, message);
    await recordSafely(deps, row, "failed");
    return "send_failed";
  }
}

async function recordSafely(deps: DeliverV2Deps, row: FullReportRow, status: "sent" | "failed"): Promise<void> {
  if (!deps.recordDelivery) return;
  try {
    await deps.recordDelivery(row, status);
  } catch (err) {
    console.error("[report-v2-job] free-report ledger stamp failed —", err instanceof Error ? err.message : String(err), { analysisId: row.id });
  }
}

function siteUrl(): string {
  const env = process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL;
  return (env || "https://blockid.au").replace(/\/+$/, "");
}

export function defaultDeliverV2Deps(): DeliverV2Deps {
  return {
    now: () => new Date(),
    resolveEmail: resolveDestinationEmail,
    claimSend: (id) => claimFullReportEmailSend(id),
    releaseSend: releaseFullReportEmailSend,
    renderPdf: async (report) => {
      const { renderTbrPdf } = await import("@/lib/pdf/tbr-pdf");
      return (await renderTbrPdf(report)).buffer;
    },
    send: async (args) => {
      const { sendReportEmailToAddress } = await import("@/lib/svi/email-report");
      return sendReportEmailToAddress({ to: args.to, report: args.report, pdf: args.pdf, pageUrl: args.pageUrl, pdfUrl: args.pdfUrl });
    },
    recordDelivery: recordFreeReportDelivery,
    siteUrl,
    mintToken: (id) => mintDownloadToken(id),
  };
}

export function defaultReportV2Deps(): ReportV2JobDeps {
  return {
    now: () => new Date(),
    claim: (id) => claimFullReportJob(id),
    load: loadFullReportRow,
    saveProgress: (id, envelope, claim) => saveFullReportProgress(id, envelope, { claimStartedAt: claim?.startedAt ?? null }),
    finish: (id, outcome) => finishFullReport(id, outcome),
    releaseGrant: releaseGrantForFailedAnalysis,
    refundCredits: refundIntakeCreditsForFailedAnalysis,
    orchestrate: (input) => orchestrateReport(input),
    // Bound to the row at start — see `startReportV2Job`.
    callAI: makeReportCaller("unbound", null),
    deliver: (row, envelope, opts) => deliverReportV2(row, envelope, opts),
    recordLastReport: writeLastReportProvider,
    progressEveryMs: 4_000,
    heartbeatEveryMs: 10_000,
    recordStageTimings,
    commitRevision: (row, envelope, sviVersion) => commitFirstAnalysisRevision(row, envelope, sviVersion),
    settleGuestOrder: async (analysisId, outcome) => (await import("@/lib/guest-analysis/full-settle")).settleGuestFullOrder(analysisId, outcome),
  };
}

// ── Fire-and-forget entry ─────────────────────────────────────────────────

const inFlight = new Set<string>();

/**
 * Start the v2 job without awaiting it. Safe to call twice: the second call
 * in the same process is a no-op while the first runs, and a second process
 * is stopped by the database claim.
 */
export function startReportV2Job(id: string, opts: { userId?: string | null } = {}): void {
  if (!id || inFlight.has(id)) return;
  inFlight.add(id);
  const deps = defaultReportV2Deps();
  deps.callAI = makeReportCaller(id, opts.userId ?? null);
  deps.reviewCall = deepInfraReviewerCall({ agentId: `svi:analysis:${id}` });
  void runReportV2Job(id, deps)
    .then((out) => {
      if (out.outcome !== "done") console.warn("[report-v2-job] job ended", { analysisId: id, ...out });
    })
    .catch((err) => {
      console.error("[report-v2-job] job threw —", err, { analysisId: id });
    })
    .finally(() => {
      inFlight.delete(id);
    });
}
