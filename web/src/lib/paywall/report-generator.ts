/**
 * report-generator.ts — the real Trust Business Report generation hook.
 *
 * Master Upgrade Plan §8.6 Phase 4. Replaces the `rpt-placeholder-…`
 * stub that used to live inline in /api/cron/report-order-drain: the
 * paywall state machine would happily flip an order to READY with a
 * report_id that resolved to nothing at all.
 *
 * Contract: this module exports a function whose signature matches
 * `WorkerDeps["generateReport"]` in report-order-worker.ts, so the cron
 * route can hand it straight to `processNextQueuedOrder()`.
 *
 * What it does (mirrors /api/svi/enhanced-report, the working call site
 * for the multi-agent pipeline — we deliberately reuse its data-gathering
 * rather than reimplementing it):
 *
 *   1. Resolve the order (report_orders) → user → svi_account → latest
 *      svi_analysis for the business. `report_orders.business_id`
 *      currently FKs projects(id), so it doubles as the project id used
 *      by the (email, project_id) account lookup.
 *   2. Load evidence + the 13 evaluation_criteria rows.
 *   3. Run `orchestrateReport()` — GATHER → 3 ANALYZE waves → SYNTHESIZE.
 *   4. Persist the assembled report to `assembled_reports` (the table the
 *      existing pipeline already writes to) plus per-agent rows in
 *      `agent_report_tasks`.
 *   5. Return the stored row's id so the worker can set
 *      `report_orders.report_id`.
 *
 * Report id note: `assembled_reports.id` is TEXT (app-generated ids such
 * as "rpt-mc3x-ab12cd") while `report_orders.report_id` is UUID
 * (migration 0270). To keep both sides valid without a schema change we
 * mint a UUID for the paywalled report and store it as the
 * assembled_reports primary key — a uuid string is perfectly legal TEXT,
 * and it is what report_orders.report_id was always documented to hold
 * ("stores a uuid handle so the orchestrator can enqueue with a stable
 * id"). The orchestrator's own `report.id` is kept in the row's
 * sections/metadata trail only.
 *
 * Failure semantics: every return value carries `transient` so the
 * worker's existing retry policy (MAX_RETRIES = 3) decides. Data-shaped
 * problems (no analysis for this business) are permanent — retrying
 * cannot fix them and the customer should be refunded straight away.
 * Infrastructure problems (DB down, AI provider hiccup) are transient.
 */

import { createHash } from "node:crypto";
import { withReportSpendScope } from "@/lib/ai/report-attempt-budget";
import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "@/lib/supabase";
import { callAI, isAIConfigured } from "@/lib/ai-client";
import { orchestrateReport } from "@/lib/report-pipeline/orchestrator";
import { deepInfraReviewerCall } from "@/lib/report-pipeline/report-reviewer";
import { pipelineCallTimeouts, type PipelineCallHint } from "@/lib/report-pipeline/pipeline-timeouts";
import { createRunStrikeLedger } from "@/lib/ai/run-strikes";
import type { ReportTier, CriterionData } from "@/lib/report-pipeline/types";
import { CRITERION_KEYS } from "@/lib/evaluation-criteria";
import type { CriterionKey } from "@/lib/evaluation-criteria";
import type { SVIAnalysis, EvidenceItem } from "@/lib/svi-analysis";
import {
  findSVIAccountWithFallback,
  findLatestAnalysisWithFallback,
} from "@/lib/projects";
import type { GenerateInput, GenerateResult } from "./report-order-worker";
import { insertCompletedAssembledReport } from "@/lib/report-v2/storage";
import { commitFinalReport } from "@/lib/report-v2/commit-final-report";
import { withMethodMeta } from "@/lib/report-v2/method-meta";
import { PAYG_SKUS, isPaygSkuId, type PaygTier } from "@/lib/pricing/v5-payg";

/**
 * G35 Pricing v5: the PAYG tier a report order was bought at, from its SKU
 * (`report_snapshot` / `report_full` / `report_verified`). `null` for the
 * legacy A$3 / credits SKUs (and anything unknown) — those orders keep their
 * pre-v5 behaviour byte for byte (no `payg_tier` column is written).
 */
export function paygTierForOrderSku(sku: unknown): PaygTier | null {
  if (!isPaygSkuId(sku)) return null;
  const s = PAYG_SKUS[sku];
  return s.kind === "report" ? s.tier : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Narrow Supabase surface
//
// Mirrors `MinimalSupabase` in report-order-worker.ts: the generator only
// needs select/insert, so tests can supply a hand-rolled double instead of
// a full SupabaseClient.
// ─────────────────────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

export interface GeneratorSelectBuilder
  extends PromiseLike<{ data: Row[] | null; error: unknown }> {
  eq(col: string, val: unknown): GeneratorSelectBuilder;
  order(col: string, opts: { ascending: boolean }): GeneratorSelectBuilder;
  maybeSingle(): Promise<{ data: Row | null; error: unknown }>;
}

export interface GeneratorSupabase {
  from(table: string): {
    select(cols: string): GeneratorSelectBuilder;
    insert(
      payload: Row | Row[],
    ): PromiseLike<{ error: { message?: string } | null }>;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Deps — everything injectable so the colocated tests never touch a real
// database, a real AI provider, or the real orchestrator.
// ─────────────────────────────────────────────────────────────────────────────

export interface GeneratorDeps {
  /** Pass `null` to assert "no database"; omit to use getSupabaseAdmin(). */
  supabase?: GeneratorSupabase | null;
  orchestrate?: typeof orchestrateReport;
  aiConfigured?: () => boolean;
  findAccount?: typeof findSVIAccountWithFallback;
  findAnalysis?: typeof findLatestAnalysisWithFallback;
  /** Injectable id minter — the stored report's primary key. */
  newReportId?: () => string;
  /** G34 F02/S3: the immutable-revision commit (best-effort — never fails a stored order). */
  commitRevision?: typeof commitFinalReport;
  /**
   * G35 Pricing v5 — evaluator card orders (`metadata.buyer_role =
   * "evaluator"`): the buyer is not the project owner, so the data key is the
   * owner's e-mail. Default: `prepareProjectReportBaseline()` (owner account +
   * a synthesised baseline analysis for a never-analysed startup, exactly as
   * the evaluator credits run does). Throws on failure.
   */
  evaluatorBaseline?: (projectId: string) => Promise<{ ownerEmail: string }>;
  /** Evaluator card orders: does the buyer still evaluate this project? Default: `canAccessProjectAsEvaluator` (via evaluator). */
  evaluatorAccess?: (userId: string, projectId: string) => Promise<boolean>;
}

/** G35: the order was bought by an evaluator for a startup in their deal flow (set server-side at checkout). */
export function isEvaluatorOrderMetadata(metadata: unknown): boolean {
  return Boolean(metadata) && typeof metadata === "object" && (metadata as Row).buyer_role === "evaluator";
}

export async function defaultEvaluatorBaseline(projectId: string): Promise<{ ownerEmail: string }> {
  const { prepareProjectReportBaseline } = await import("@/lib/report-pipeline/run-for-project");
  // strictLookups: a DB error reads as *_lookup_failed (retryable), never as
  // the permanent project_not_found / owner_not_found (G35 P2-2).
  const { ownerEmail } = await prepareProjectReportBaseline(projectId, { strictLookups: true });
  return { ownerEmail };
}

export async function defaultEvaluatorAccess(userId: string, projectId: string): Promise<boolean> {
  const { canAccessProjectAsEvaluator } = await import("@/lib/evaluations");
  const access = await canAccessProjectAsEvaluator(userId, projectId);
  // G35 P2-2: a check that could not run is not "revoked" — throw so the
  // caller retries (fail(true)) instead of failing + refunding a paid order.
  if (!access.allowed && access.error) throw new Error("evaluations_lookup_failed");
  return access.allowed && access.via === "evaluator";
}

// ─────────────────────────────────────────────────────────────────────────────
// Tier resolution
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Map the credit quote's depth (report-credit-cost.ts) onto a pipeline
 * tier. Path A (A$3 Stripe) carries no quote and lands on "standard",
 * which is exactly the 10-section / ~5-8k-word product the A$3 SKU is
 * priced for (§14bis D1).
 */
const DEPTH_TIER: Record<string, ReportTier> = {
  scan: "standard",
  standard: "standard",
  deep: "premium",
  expert: "premium",
  max: "investor_memo",
};

export function tierForOrderMetadata(metadata: unknown): ReportTier {
  if (!metadata || typeof metadata !== "object") return "standard";
  const quote = (metadata as Row).quote;
  if (!quote || typeof quote !== "object") return "standard";
  const depth = (quote as Row).depth;
  if (typeof depth !== "string") return "standard";
  return DEPTH_TIER[depth] ?? "standard";
}

function localeForOrderMetadata(metadata: unknown): "en" | "vi" {
  if (!metadata || typeof metadata !== "object") return "en";
  return (metadata as Row).locale === "vi" ? "vi" : "en";
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function fail(transient: boolean, reason: string): GenerateResult {
  return { ok: false, transient, reason };
}

const STAGE_LABELS = [
  "Concept",
  "Validated Idea",
  "MVP / Prototype",
  "Early Traction",
  "Revenue",
  "Growth",
  "Scale",
  "Corporation",
];

function buildSVIAnalysis(
  account: Row,
  latestAnalysis: Row,
): SVIAnalysis {
  const analysisJson =
    (latestAnalysis.analysis_json as Row | null | undefined) ?? null;
  const stage = Number(account.current_stage ?? analysisJson?.stage ?? 0);

  return {
    version: String(analysisJson?.version ?? "2.0.0"),
    totalSVI: Number(
      latestAnalysis.total_svi ?? account.current_svi ?? 100,
    ),
    baselineSVI: Number(analysisJson?.baselineSVI ?? 100),
    netAdjustment: Number(analysisJson?.netAdjustment ?? 0),
    confidenceMultiplier: Number(analysisJson?.confidenceMultiplier ?? 0.5),
    subs: (analysisJson?.subs as SVIAnalysis["subs"]) ?? [],
    riskPenalties:
      (analysisJson?.riskPenalties as SVIAnalysis["riskPenalties"]) ?? [],
    evidenceGaps:
      (analysisJson?.evidenceGaps as SVIAnalysis["evidenceGaps"]) ?? [],
    nextActions:
      (analysisJson?.nextActions as SVIAnalysis["nextActions"]) ?? [],
    signals:
      (analysisJson?.signals as SVIAnalysis["signals"]) ??
      ({} as SVIAnalysis["signals"]),
    summary: String(analysisJson?.summary ?? ""),
    stage,
    stageLabel: String(
      analysisJson?.stageLabel ?? STAGE_LABELS[stage] ?? "Concept",
    ),
    stageBonus: Number(analysisJson?.stageBonus ?? 0),
  };
}

function buildCriteriaData(rows: Row[]): Record<CriterionKey, CriterionData> {
  const empty: CriterionData = {
    textInput: "",
    files: [],
    links: [],
    qualityLevel: "incomplete",
  };
  const out: Record<string, CriterionData> = {};

  for (const key of CRITERION_KEYS) {
    const row = rows.find((r) => r.criterion_key === key);
    if (!row) {
      out[key] = { ...empty };
      continue;
    }
    out[key] = {
      textInput: String(row.text_input ?? ""),
      files: Array.isArray(row.files)
        ? (row.files as CriterionData["files"])
        : [],
      links: Array.isArray(row.links)
        ? (row.links as CriterionData["links"])
        : [],
      qualityLevel: String(row.quality_level ?? "incomplete"),
      aiScore:
        typeof row.ai_score === "number" ? row.ai_score : undefined,
    };
  }

  return out as Record<CriterionKey, CriterionData>;
}

// ─────────────────────────────────────────────────────────────────────────────
// generateTrustReportForOrder
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate + persist the Trust Business Report for a PAID order.
 *
 * Signature-compatible with `WorkerDeps["generateReport"]`; the optional
 * second argument exists purely for the colocated tests.
 */
/** Paid-order pipeline budget (background drain). Env overrides for ops. */
export const ORDER_CALL_MAX_DEFAULT = 48;
export const ORDER_DEADLINE_MS_DEFAULT = 420_000;
export function orderCallMax(): number {
  const n = Number(process.env.REPORT_ORDER_CALL_MAX ?? "");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : ORDER_CALL_MAX_DEFAULT;
}
export function orderDeadlineMs(): number {
  const n = Number(process.env.REPORT_ORDER_DEADLINE_MS ?? "");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : ORDER_DEADLINE_MS_DEFAULT;
}

export async function generateTrustReportForOrder(
  input: GenerateInput,
  deps: GeneratorDeps = {},
): Promise<GenerateResult> {
  // Retries of the same order share one durable budget, including ambiguous saves.
  const scope = `blockid:order:${createHash("sha256").update(input.orderId).digest("hex")}`;
  return withReportSpendScope(scope, () => generateTrustReportForOrderScoped(input, deps));
}

async function generateTrustReportForOrderScoped(input: GenerateInput, deps: GeneratorDeps): Promise<GenerateResult> {
  const supabase =
    deps.supabase !== undefined
      ? deps.supabase
      : ((getSupabaseAdmin() as SupabaseClient | null) as GeneratorSupabase | null);
  if (!supabase) return fail(true, "supabase_not_configured");

  const orchestrate = deps.orchestrate ?? orchestrateReport;
  const aiConfigured = deps.aiConfigured ?? isAIConfigured;
  const findAccount = deps.findAccount ?? findSVIAccountWithFallback;
  const findAnalysis = deps.findAnalysis ?? findLatestAnalysisWithFallback;
  const newReportId = deps.newReportId ?? randomUUID;

  // ── 1. Order → user ──────────────────────────────────────────────────
  const { data: order, error: orderErr } = await supabase
    .from("report_orders")
    .select("id, user_id, business_id, status, credits_used, metadata, product_sku")
    .eq("id", input.orderId)
    .maybeSingle();

  if (orderErr) {
    return fail(
      true,
      `order_lookup_failed: ${errMessage(orderErr)}`,
    );
  }
  if (!order) return fail(false, "order_not_found");

  const userId = String(order.user_id ?? "");
  if (!userId) return fail(false, "order_missing_user");

  const { data: userRow } = await supabase
    .from("app_users")
    .select("id, email")
    .eq("id", userId)
    .maybeSingle();

  const buyerEmail = typeof userRow?.email === "string" ? userRow.email : "";
  if (!buyerEmail) return fail(false, "order_user_not_found");

  // ── 2. SVI account + latest analysis for this business ───────────────
  // business_id FKs projects(id) today, so it is the project scope key.
  const projectId = input.businessId;

  // G35 Pricing v5 — an evaluator's card order: the data belongs to the
  // project's owner, not the buyer. Re-check the buyer still evaluates the
  // startup (revoked → permanent → refund), then key every lookup on the
  // owner's e-mail with the buyer as caller (no owner pre-project fallback,
  // P2-1). Founder / legacy orders are unchanged: the buyer's own e-mail.
  let email = buyerEmail;
  let keyOpts: { callerEmail: string } | undefined;
  if (isEvaluatorOrderMetadata(order.metadata)) {
    let allowed = false;
    try {
      allowed = await (deps.evaluatorAccess ?? defaultEvaluatorAccess)(userId, projectId);
    } catch (err) {
      return fail(true, `evaluator_access_check_failed: ${errMessage(err)}`);
    }
    if (!allowed) return fail(false, "evaluator_access_revoked");
    try {
      email = (await (deps.evaluatorBaseline ?? defaultEvaluatorBaseline)(projectId)).ownerEmail;
    } catch (err) {
      const reason = errMessage(err);
      // Data-shaped (no project / owner) → permanent; anything else may recover.
      const permanent = /project_not_found|owner_not_found/.test(reason);
      return fail(!permanent, `evaluator_baseline_failed: ${reason}`);
    }
    keyOpts = { callerEmail: buyerEmail };
  }

  const account = keyOpts
    ? await findAccount(email, projectId, "id, email, startup_name, current_svi, current_stage", keyOpts)
    : await findAccount(email, projectId, "id, email, startup_name, current_svi, current_stage");
  if (!account) return fail(false, "no_svi_account_for_business");

  const latestAnalysis = keyOpts
    ? await findAnalysis(email, projectId, "id, raw_input, total_svi, analysis_json", keyOpts)
    : await findAnalysis(email, projectId, "id, raw_input, total_svi, analysis_json");
  if (!latestAnalysis) return fail(false, "no_svi_analysis_for_business");

  // AI outage / key rotation is transient — three drain ticks apart gives
  // the provider chain time to recover before we refund the customer.
  if (!aiConfigured()) return fail(true, "ai_not_configured");

  const accountId = String(account.id ?? "");
  if (!accountId) return fail(false, "svi_account_missing_id");

  // ── 3. Evidence + criteria ───────────────────────────────────────────
  const { data: evidenceRows } = await supabase
    .from("svi_evidence")
    .select("evidence_type, confidence_level, dimension, label")
    .eq("account_id", accountId)
    .order("created_at", { ascending: false });

  const evidenceItems: EvidenceItem[] = (evidenceRows ?? []).map((e) => ({
    evidence_type: String(e.evidence_type ?? ""),
    confidence_level: String(e.confidence_level ?? ""),
    dimension: String(e.dimension ?? ""),
    label: String(e.label ?? ""),
  }));

  const { data: criteriaRows } = await supabase
    .from("evaluation_criteria")
    .select("criterion_key, text_input, files, links, quality_level, ai_score")
    .eq("account_id", accountId);

  const criteriaData = buildCriteriaData(criteriaRows ?? []);
  const sviAnalysis = buildSVIAnalysis(account, latestAnalysis);

  // G35 Pricing v5: every tier runs the SAME (Full) pipeline once — the tier
  // only decides the read-time projection, so an upgrade never re-runs AI.
  const tier = tierForOrderMetadata(order.metadata);
  const locale = localeForOrderMetadata(order.metadata);
  const paygTier = paygTierForOrderSku(order.product_sku);

  // ── 4. Orchestrate ───────────────────────────────────────────────────
  // agentId scoped to this paid order → each order's report gets its own
  // per-agent semaphore, so many buyers can generate reports in parallel
  // instead of queueing behind a shared "paywall-report" bucket.
  const paywallAgentId = `paywall:${order.id ?? accountId}`;
  // G28-B: per-stage timeouts + one run-scoped strike ledger (see run-for-project.ts).
  const runStrikes = createRunStrikeLedger();
  const aiCaller = async (
    systemPrompt: string,
    userPrompt: string,
    maxTokens: number,
    taskClass?: "classify" | "report" | "synthesis",
    hint?: PipelineCallHint,
  ) => {
    const result = await callAI({
      policy: "blockid-report-v1",
      system: systemPrompt,
      user: userPrompt,
      maxTokens,
      ...pipelineCallTimeouts(hint),
      agentId: paywallAgentId,
      taskClass,
      runStrikes,
    });
    // S-R3 (W2 review b): real cost / provider flow into the `done` telemetry.
    return { text: result.text, costUsd: result.cost_usd, provider: result.via ?? result.provider, model: result.model };
  };

  let report: Awaited<ReturnType<typeof orchestrateReport>>;
  try {
    report = await orchestrate({
      accountId,
      userId,
      projectId,
      startupName: String(account.startup_name ?? "Unknown Startup"),
      rawText: String(latestAnalysis.raw_input ?? ""),
      sviAnalysis,
      evidenceItems,
      criteriaData,
      tier,
      locale,
      callAI: aiCaller,
      // G37 D35: cross-family reviewer (DeepInfra Llama-3.3-70B-Turbo) — skipped when an orchestrator is injected.
      reviewCall: deps.orchestrate ? null : deepInfraReviewerCall({ agentId: paywallAgentId, runStrikes }),
      // G19-S46 follow-up: a paid order runs in the background drain, not
      // behind an HTTP timeout, so it gets the full budget the report needs
      // (24–48 calls / ~6–7 min at DeepSeek latency) instead of the
      // interactive 30 calls / 120 s that degraded every chapter to cards.
      maxCalls: orderCallMax(),
      deadlineMs: orderDeadlineMs(),
    });
  } catch (err) {
    // AI provider / network failure — worth another drain tick.
    return fail(true, `orchestration_failed: ${errMessage(err)}`);
  }
  if (report.fullyDegraded) {
    // Nothing an LLM wrote survived (budget / provider outage) — do not mark
    // the order READY on deterministic cards; the drain retries later.
    return fail(true, "orchestration_failed: report fully degraded");
  }

  // ── 5. Persist ───────────────────────────────────────────────────────
  // The stored row's primary key IS the value we hand back as
  // report_orders.report_id, so a READY order always resolves to a real
  // assembled_reports row (regression-guarded in
  // report-generation-e2e.test.ts).
  const storedReportId = newReportId();

  if (!report.reportV2) return fail(true, "canonical_report_missing");
  // G32 SV2: the order path stamps method metadata too (idempotent), so the
  // assembled row and its immutable revision carry the same document.
  const finalDocument = withMethodMeta(report.reportV2, sviAnalysis.version);
  const stored = await insertCompletedAssembledReport(supabase as unknown as SupabaseClient, {
      id: storedReportId,
      account_id: accountId,
      user_id: userId,
      project_id: projectId,
      analysis_id: latestAnalysis.id ?? null,
      tier,
      locale,
      title: report.title,
      executive_summary: report.executiveSummary,
      quality_score: report.qualityScore,
      total_words: report.totalWords,
      sections_count: report.sections.length,
      sections_json: report.sections.map((s) => ({
        id: s.id,
        title: s.title,
        agentRole: s.agentRole,
        criterion: s.criterion,
        score: s.score,
        wordCount: s.wordCount,
      })),
      charts_json: report.charts,
      consistency_issues: report.consistencyIssues,
      agent_contributions: report.agentContributions,
      full_markdown: report.markdown,
      status: "complete",
      credits_cost: Number(order.credits_used ?? 0),
      // v5 orders only (pending-authority/0474 column; a v5 SKU cannot exist
      // without it) — a legacy order's row is unchanged.
      ...(paygTier ? { payg_tier: paygTier } : {}),
    }, finalDocument);

  if (!stored) return fail(true, "assembled_report_persistence_unconfirmed");

  // G34 F02/S3: immutable revision of the stored document (same reportId as
  // the assembled row). Best-effort: the order is READY on the assembled row
  // alone; a missing revision only means no history / trend for this run.
  try {
    await (deps.commitRevision ?? commitFinalReport)(supabase as unknown as SupabaseClient, {
      source: "paid_order",
      report: { ...finalDocument, reportId: storedReportId },
      projectId,
      accountId,
      snapshotId: null,
      sviVersion: sviAnalysis.version,
    });
  } catch {
    /* never fails a stored order */
  }

  // Per-agent rows are analytics only — never fail the order on them.
  const agentTasks = report.sections
    .filter((s) => s.criterion)
    .map((s) => ({
      report_id: storedReportId,
      agent_role: s.agentRole,
      criterion_key: s.criterion,
      score: s.score ?? null,
      word_count: s.wordCount,
      content_preview: s.content.slice(0, 500),
      status: "complete",
    }));

  if (agentTasks.length > 0) {
    try {
      const { error: tasksErr } = await supabase
        .from("agent_report_tasks")
        .insert(agentTasks);
      if (tasksErr) {
        console.warn(
          "[blockid:report-generator] agent_report_tasks insert failed",
          errMessage(tasksErr),
        );
      }
    } catch (err) {
      console.warn(
        "[blockid:report-generator] agent_report_tasks insert threw",
        errMessage(err),
      );
    }
  }

  return paygTier ? { ok: true, reportId: storedReportId, paygTier } : { ok: true, reportId: storedReportId };
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message?: unknown }).message ?? "unknown_error");
  }
  return String(err ?? "unknown_error");
}
