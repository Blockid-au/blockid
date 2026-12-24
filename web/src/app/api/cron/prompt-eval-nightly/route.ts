/**
 * GET/POST /api/cron/prompt-eval-nightly — Master Upgrade Plan §17.10
 * item H (nightly eval + prompt promotion) + §15.5 new crons.
 *
 * Phase 6 Batch J · sub-J4/Q3 — full wiring:
 *   1. Guard on CRON_SECRET (Bearer or x-cron-secret).
 *   2. Fetch every prompt_versions row where status IN ('shadow','canary'),
 *      capped at MAX_PER_INVOCATION so a large canary backlog cannot
 *      blow the request timeout.
 *   3. For each row, load the golden fixture from
 *      web/test-fixtures/prompt-eval/{agent}-v{version}.json (Zod-validated).
 *      Missing fixtures are surfaced in `missingFixtures[]` and skipped.
 *   4. runEval(fixture, promptVersion, {runCase}) → EvalResult.
 *   5. Persist EvalResult on prompt_versions.evaluation_result (jsonb).
 *   6. If shouldPromote(result) AND status='canary' → promoteCanaryToProd().
 *      Shadow rows are never auto-promoted — a human moves shadow → canary
 *      first so we always get one nightly cycle at low traffic.
 *   7. Return a summary the ops dashboard can chart:
 *      { evaluated, promoted, failed_promotion, missingFixtures[] }.
 */

import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { callStructured } from "@/lib/ai/call-structured";
import { callAI } from "@/lib/ai-client";
import {
  PromptEvalFixture,
  runEval,
  shouldDemote,
  shouldPromote,
  type CaseRunner,
  type FixtureCase,
} from "@/lib/ai/eval-runner";
import {
  PromptVersion,
  demoteCanary,
  promoteCanaryToProd,
  type PromptVersion as PromptVersionT,
} from "@/lib/ai/prompt-registry";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isCronAuthorised } from "@/lib/security/cron-auth";
import { DimensionChapterPayload, callAIToModelCaller, w4OutputContract } from "@/lib/report-pipeline/agent-dispatcher";
import { AU_CONTEXT } from "@/lib/report-pipeline/agent-prompts";
import { DIMENSION_OWNERS, isDimKey, type DimKey } from "@/lib/report-pipeline/dimension-owners";

export const dynamic = "force-dynamic";

const FIXTURE_DIR = path.join(process.cwd(), "test-fixtures", "prompt-eval");

// Bounded per invocation so a large backlog cannot exceed the platform
// timeout. Any leftover canaries get evaluated on the next tick.
const MAX_PER_INVOCATION = 20;

function isAuthorized(request: Request): boolean {
  return isCronAuthorised(request, { xCronSecretHeader: true });
}

async function loadFixture(
  agent: string,
  version: string,
): Promise<z.infer<typeof PromptEvalFixture> | null> {
  const p = path.join(FIXTURE_DIR, `${agent}-v${version}.json`);
  let raw: string;
  try {
    raw = await fs.readFile(p, "utf8");
  } catch {
    return null;
  }
  try {
    return PromptEvalFixture.parse(JSON.parse(raw));
  } catch {
    // Malformed fixture is treated as "missing" so bad JSON does not
    // wedge the whole cron; the missingFixtures[] surface will flag it.
    return null;
  }
}

// ── Default case runner ──────────────────────────────────────────────
//
// Wraps callStructured with a permissive schema — eval-runner scores
// the *content* of the output; letting the wrapper permit any JSON
// object here keeps the eval loop working before every agent has a
// pinned Zod output schema. When an agent does have one, the caller
// can override `runCaseImpl` in production.

const permissiveInput = z.record(z.string(), z.unknown());
const permissiveOutput = z.record(z.string(), z.unknown());

/**
 * G13-W2-R2: `TBR-<dim>` fixtures (test-fixtures/prompt-eval/TBR-<dim>-v2.0.0.json)
 * evaluate the W4 dimension-chapter call — the owner role card + the §C.11
 * output contract and the `DimensionChapterPayload` Zod schema, so the
 * nightly eval compares like with like (spec §C.10).
 */
function tbrDim(agent: string): DimKey | null {
  const m = agent.match(/^TBR-([a-z]{3})$/);
  return m && isDimKey(m[1]) ? m[1] : null;
}

function tbrSystemPrompt(dim: DimKey): string {
  const owner = DIMENSION_OWNERS[dim];
  return `${AU_CONTEXT}\n\n## Your Role: ${owner.primary.toUpperCase()} — owner of the "${owner.title}" chapter\n\n${w4OutputContract(dim, "full")}`;
}

/** G25-B: the eval runs on the dispatcher chain (DeepInfra-first, Claude CLI
 *  subscription as the last fallback) — never the raw API-key path, which is
 *  optional and absent on the box. Background priority so a founder's report
 *  is never queued behind the nightly eval. */
const EVAL_MAX_TOKENS = 4096;
function dispatcherTransport(agent: string) {
  return callAIToModelCaller(
    (system, user, maxTokens, _cls, onMeta) =>
      callAI({ system, user, maxTokens, agentId: `prompt-eval:${agent}`, priority: "background", timeoutMs: 180_000 }).then((r) => {
        // W1: the ai_runs row records what answered (provider / model / usage / cost).
        onMeta?.({ provider: r.via ?? r.provider, model: r.model, costUsd: r.cost_usd, tokensIn: r.usage?.input_tokens, tokensOut: r.usage?.output_tokens });
        return r.text;
      }),
    EVAL_MAX_TOKENS,
  );
}

function defaultRunCase(): CaseRunner {
  return async (fx: FixtureCase, pv: PromptVersionT) => {
    const started = Date.now();
    const dim = tbrDim(pv.agent);
    const res = await callStructured({
      modelCaller: dispatcherTransport(pv.agent),
      promptVersionId: pv.id,
      agent: pv.agent,
      model: pv.model,
      inputSchema: permissiveInput,
      outputSchema: dim ? DimensionChapterPayload : permissiveOutput,
      input: fx.input,
      systemPrompt: dim ? tbrSystemPrompt(dim) : `Agent ${pv.agent} · ${pv.purpose}. Return ONLY a JSON object matching the agent contract.`,
      renderUser: (i) => `Evaluate the following case and return JSON:\n${JSON.stringify(i)}`,
      purpose: `prompt_eval:${pv.agent}`,
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return { ok: false, reason: res.reason, latencyMs, costUsd: 0, runId: res.runId };
    }
    return {
      ok: true,
      data: res.data as Record<string, unknown>,
      latencyMs,
      costUsd: 0,
      runId: res.runId,
    };
  };
}

// ── Test seam ────────────────────────────────────────────────────────
//
// Exported so the colocated test can inject a mocked case runner
// without touching the real Anthropic wrapper. Production leaves it as
// null → falls back to defaultRunCase().
export type RunCaseFactory = () => CaseRunner;
export const __testHooks: { runCaseFactory: RunCaseFactory | null } = {
  runCaseFactory: null,
};

interface CandidateRow {
  id: string;
  agent: string;
  version: string;
  status: string;
}

async function handle(request: Request): Promise<Response> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase not configured" },
      { status: 503 },
    );
  }

  let candidates: CandidateRow[] = [];
  try {
    const { data } = await supabase
      .from("prompt_versions")
      .select("*")
      .in("status", ["shadow", "canary"])
      .limit(MAX_PER_INVOCATION);
    candidates = ((data ?? []) as unknown[])
      .map(row => {
        // Full PromptVersion validation so a schema-drifted row does
        // not blow the cron — invalid rows are just skipped.
        const parsed = PromptVersion.safeParse(row);
        return parsed.success ? parsed.data : null;
      })
      .filter((r): r is PromptVersionT => r !== null)
      .map(r => ({ id: r.id, agent: r.agent, version: r.version, status: r.status }));
  } catch {
    candidates = [];
  }

  const runCase = (__testHooks.runCaseFactory ?? defaultRunCase)();

  let evaluated = 0;
  let promoted = 0;
  let failed_promotion = 0;
  // S-R5 (§C.10): canaries whose run shows a real regression are demoted + noted.
  let demoted = 0;
  const demotions: Array<{ agent: string; version: string; reason: string }> = [];
  const missingFixtures: string[] = [];

  for (const cand of candidates) {
    const fixture = await loadFixture(cand.agent, cand.version);
    if (!fixture) {
      missingFixtures.push(`${cand.agent}-v${cand.version}`);
      continue;
    }

    // Re-hydrate the full PromptVersion so runEval + promote get a
    // stable, Zod-validated shape.
    const { data: fullRow } = await supabase
      .from("prompt_versions")
      .select("*")
      .eq("id", cand.id)
      .maybeSingle();
    const pvParsed = PromptVersion.safeParse(fullRow);
    if (!pvParsed.success) {
      missingFixtures.push(`${cand.agent}-v${cand.version} (row parse failed)`);
      continue;
    }
    const pv = pvParsed.data;

    const result = await runEval(fixture, pv, { runCase });
    evaluated += 1;

    // Persist. Any db error here is logged via .error but not thrown —
    // the promotion decision still runs on the in-memory result.
    await supabase
      .from("prompt_versions")
      .update({ evaluation_result: result })
      .eq("id", cand.id);

    if (cand.status === "canary" && shouldPromote(result)) {
      const p = await promoteCanaryToProd(pv.agent, pv.id, "nightly_eval");
      if (p.ok) promoted += 1;
      else failed_promotion += 1;
    } else if (cand.status === "canary") {
      const verdict = shouldDemote(result);
      if (verdict.demote) {
        const d = await demoteCanary(pv.agent, pv.id, verdict.reason ?? "eval_failed");
        if (d.ok) {
          demoted += 1;
          demotions.push({ agent: pv.agent, version: pv.version, reason: verdict.reason ?? "eval_failed" });
        }
      }
    }
  }

  if (demotions.length) {
    const note = demotions.map((d) => `${d.agent} v${d.version}: ${d.reason}`).join("; ");
    console.warn(`[prompt-eval-nightly] canary demoted — ${note}`);
    try {
      const { sendOpsAlert } = await import("@/lib/ops-alert");
      await sendOpsAlert(`⚠️ prompt-eval-nightly demoted ${demotions.length} canary prompt(s): ${note}`);
    } catch {
      /* ops note is best-effort */
    }
  }

  return NextResponse.json({
    ok: true,
    inspected: candidates.length,
    evaluated,
    promoted,
    failed_promotion,
    demoted,
    demotions,
    missingFixtures,
    cap: MAX_PER_INVOCATION,
  });
}

export async function GET(request: Request) {
  return handle(request);
}
export async function POST(request: Request) {
  return handle(request);
}
