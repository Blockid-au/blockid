// Colocated tests for the schema-validated dispatch path (Master Upgrade
// Plan gap G7). The real callStructured runs here — only the transport and
// the ai_runs insert are stubbed — so these tests cover schema validation,
// the single repair pass, the audit row, and the graceful-degradation
// fallback end to end.

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── ai_runs capture (same pattern as call-structured.test.ts) ──────────
type InsertedRow = Record<string, unknown>;
let inserted: InsertedRow[] = [];
let insertCounter = 0;

function fakeSupabase() {
  return {
    from(table: string) {
      if (table !== "ai_runs") throw new Error("unexpected table " + table);
      let payload: InsertedRow = {};
      const api = {
        insert(row: InsertedRow) {
          payload = row;
          return api;
        },
        select(_cols: string) {
          return api;
        },
        async single() {
          insertCounter += 1;
          const id = `run-${insertCounter}`;
          inserted.push({ id, ...payload });
          return { data: { id }, error: null };
        },
      };
      return api;
    },
  };
}

vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => fakeSupabase(),
}));

// Imported AFTER the mock so the module graph picks it up.
import {
  WAVE_1,
  WAVE_2,
  WAVE_3,
  dispatchWave,
  buildEvidenceCatalogue,
  evidenceIdFor,
  areaForCriterion,
  AgentAnalysisPayload,
  NIL_PROMPT_VERSION_ID,
  STRUCTURED_MIN_OUTPUT_TOKENS,
  STRUCTURED_SECTION_WORD_CAP,
  W4_MAX_TOKENS,
  structuredMaxTokens,
  STRUCTURED_OUTPUT_TOKENS_BY_ROLE,
  MARKET_ANCHOR_LABEL,
  fillSectionFromFinding,
  structuredOutputSchema,
  buildEvidenceRows,
  citableItemsForRows,
} from "./agent-dispatcher";
import type { CriterionData, ReportContext } from "./types";
import { autoCite } from "./auto-cite";
import type { StructuredModelCaller } from "@/lib/ai/call-structured";
import { CRITERION_KEYS, type CriterionKey } from "@/lib/evaluation-criteria";
import { computeSVI, extractSignals } from "@/lib/svi-analysis";

const RAW_TEXT =
  "Acme Rail is an Australian SaaS platform for freight scheduling. " +
  "Two co-founders, both ex-Atlassian engineers. Paying pilot customers in Sydney.";

function makeContext(): ReportContext {
  const svi = computeSVI(extractSignals({ rawText: RAW_TEXT }));
  const criteriaData = {} as Record<CriterionKey, CriterionData>;
  for (const key of CRITERION_KEYS) {
    criteriaData[key] = { textInput: "", files: [], links: [], qualityLevel: "incomplete" };
  }
  criteriaData.code_git = {
    textInput: "Monorepo, 240 unit tests, CI runs on every push.",
    files: [],
    links: [{ url: "https://github.com/acme/rail", label: "GitHub" }],
    qualityLevel: "good",
  };
  criteriaData.market = {
    textInput: "Australian rail freight software spend.",
    files: [],
    links: [],
    qualityLevel: "partial",
  };
  return {
    accountId: "acc-1",
    userId: "user-1",
    startupName: "Acme Rail",
    rawText: RAW_TEXT,
    sviAnalysis: svi,
    evidenceItems: [],
    criteriaData,
    stage: svi.stage,
    locale: "en",
    gatherResults: {},
    criterionResults: new Map(),
  };
}

/** A schema-valid payload citing a real catalogue id. */
function validPayload(
  criterion: CriterionKey,
  context: ReportContext,
  overrides: { score?: number; citationId?: string } = {},
): string {
  const catalogue = buildEvidenceCatalogue(criterion, context);
  const evidenceId = overrides.citationId ?? catalogue[0].evidence_id;
  const area = areaForCriterion(criterion);
  const citation = { evidence_id: evidenceId, quote: "Acme Rail is an Australian SaaS platform" };
  const payload = {
    finding: {
      area_id: area,
      title: "Solid engineering foundations",
      detail: "The repository shows disciplined CI practice.",
      proposed_score: overrides.score ?? 72,
      confidence: 0.8,
      hallucination_risk: "low",
      citations: [citation],
      actions: [
        { window: "30d", title: "Publish a test coverage badge", effort: "low", owner: "CTO" },
      ],
    },
    section: {
      area_id: area,
      heading: "Code Quality & Technical Architecture",
      body_markdown: "### Engineering\nThe team runs CI on every push.",
      citations: [citation],
      confidence: 0.8,
      hallucination_risk: "low",
    },
    risks: [
      {
        area_id: area,
        title: "Bus factor of two",
        severity: "medium",
        likelihood: "medium",
        impact: "high",
        mitigation: "Document the deploy runbook.",
        confidence: 0.6,
        hallucination_risk: "low",
        citations: [citation],
      },
    ],
    highlights: ["240 unit tests in CI"],
    data_points: { tests: "240" },
  };
  return JSON.stringify(payload);
}

/** Scripted transport: pops one canned response per model call. */
function scriptedCaller(responses: string[]): {
  caller: StructuredModelCaller;
  calls: string[];
} {
  const calls: string[] = [];
  let i = 0;
  const caller: StructuredModelCaller = async ({ messages }) => {
    calls.push(messages[messages.length - 1].content);
    const text = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return { ok: true, text, tokensIn: 100, tokensOut: 50 };
  };
  return { caller, calls };
}

const resolvePromptVersionId = async () => NIL_PROMPT_VERSION_ID;

beforeEach(() => {
  inserted = [];
  insertCounter = 0;
});

describe("wave structure (unchanged by G7)", () => {
  it("keeps 6 / 6 / 1 agents across the three waves", () => {
    expect(WAVE_1).toHaveLength(6);
    expect(WAVE_2).toHaveLength(6);
    expect(WAVE_3).toHaveLength(1);
  });

  it("stores every result in context.criterionResults for the next wave", async () => {
    const context = makeContext();
    const { caller } = scriptedCaller([validPayload("code_git", context)]);
    await dispatchWave(
      [
        { agentRole: "cto", criterion: "code_git" },
        { agentRole: "cmo", criterion: "market" },
      ],
      context,
      "standard",
      async () => "unused",
      { modelCaller: caller, resolvePromptVersionId },
    );
    expect(context.criterionResults.has("code_git")).toBe(true);
    expect(context.criterionResults.has("market")).toBe(true);
  });
});

describe("evidence catalogue", () => {
  it("mints deterministic, uuid-shaped evidence ids", () => {
    const a = evidenceIdFor("code_git|link|GitHub");
    const b = evidenceIdFor("code_git|link|GitHub");
    expect(a).toBe(b);
    expect(a).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(evidenceIdFor("code_git|link|Other")).not.toBe(a);
  });

  it("includes description, founder evidence and links for a criterion", () => {
    const catalogue = buildEvidenceCatalogue("code_git", makeContext());
    const labels = catalogue.map(e => e.label);
    expect(labels).toContain("Startup description");
    expect(labels).toContain("Founder evidence: code_git");
    expect(labels).toContain("Link: GitHub");
    expect(new Set(catalogue.map(e => e.evidence_id)).size).toBe(catalogue.length);
  });
});

describe("schema-validated dispatch", () => {
  it("parses a valid response and writes one ok ai_runs row", async () => {
    const context = makeContext();
    const { caller, calls } = scriptedCaller([validPayload("code_git", context)]);

    const [result] = await dispatchWave(
      [{ agentRole: "cto", criterion: "code_git" }],
      context,
      "standard",
      async () => "prose fallback should not be used",
      { modelCaller: caller, resolvePromptVersionId },
    );

    expect(calls).toHaveLength(1);
    expect(result.schemaValidated).toBe(true);
    expect(result.degraded).toBe(false);
    expect(result.grounded).toBe(true);
    expect(result.score).toBe(72);
    expect(result.highlights).toEqual(["240 unit tests in CI"]);
    expect(result.dataPoints).toEqual({ tests: "240" });
    expect(result.nextSteps[0]).toMatch(/\[30d\] Publish a test coverage badge/);
    expect(result.content).toContain("### Engineering");
    expect(result.content).toContain("<!-- SCORE: 72 -->");

    expect(inserted).toHaveLength(1);
    expect(inserted[0].status).toBe("ok");
    expect(inserted[0].purpose).toBe("customer_report");
    expect(inserted[0].model).toBe("unattributed"); // G37: a transport that names no model never borrows the nominal Claude label
    expect((inserted[0].evidence_ids as string[]).length).toBeGreaterThan(0);
    expect(result.runId).toBe(inserted[0].id);
  });

  it("repairs a malformed first response and still logs a single ok row", async () => {
    const context = makeContext();
    const { caller, calls } = scriptedCaller([
      "Here is my analysis!\n\n### Market\nGreat market. <!-- SCORE: 88 -->",
      validPayload("market", context, { score: 64 }),
    ]);

    const [result] = await dispatchWave(
      [{ agentRole: "cmo", criterion: "market" }],
      context,
      "standard",
      async () => "prose fallback should not be used",
      { modelCaller: caller, resolvePromptVersionId },
    );

    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("failed schema validation");
    expect(result.schemaValidated).toBe(true);
    expect(result.score).toBe(64);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].status).toBe("ok");
    expect(inserted[0].tokens_in).toBe(200); // both calls accounted for
  });

  it("degrades gracefully when both attempts fail schema — report survives; G24-D: the prose is still auto-cited against the catalogue", async () => {
    const context = makeContext();
    context.criteriaData.code_git.textInput = "Monorepo, 240 unit tests, 71 % coverage, CI runs on every push.";
    const { caller } = scriptedCaller(["not json at all", "still not json"]);
    let proseCalls = 0;
    const callAI = async () => {
      proseCalls += 1;
      return [
        "Code Quality",
        "The monorepo carries 240 unit tests with 71 % coverage. Revenue is A$1.2M ARR.",
        "### Risks",
        "- Single maintainer",
        "### Recommended Actions",
        "1. Add a second reviewer",
        "<!-- SCORE: 41 -->",
      ].join("\n");
    };

    const [result] = await dispatchWave(
      [{ agentRole: "cto", criterion: "code_git" }],
      context,
      "standard",
      callAI,
      { modelCaller: caller, resolvePromptVersionId },
    );

    expect(proseCalls).toBe(1);
    expect(result.schemaValidated).toBe(false);
    expect(result.degraded).toBe(true);
    expect(result.grounded).toBe(false);
    expect(result.score).toBe(41); // legacy regex extraction still works
    expect(result.risks[0]).toMatch(/Unvalidated analysis/);
    expect(result.degradeReason).toMatch(/schema_fail/);
    expect(result.confidence).toBeLessThan(0.5);
    const founder = buildEvidenceCatalogue("code_git", context).find((e) => e.label === "Founder evidence: code_git")!;
    expect(result.content).toContain(`The monorepo carries 240 unit tests with 71 % coverage [ev:${founder.evidence_id}].`);
    expect(result.content).toContain("Revenue is A$1.2M ARR.");
    expect(context.qualityCounters?.autoCited).toBe(1);

    // The failure is on the audit trail, not swallowed.
    expect(inserted).toHaveLength(1);
    expect(inserted[0].status).toBe("schema_fail");
  });

  it("one failing agent does not take down the rest of the wave", async () => {
    const context = makeContext();
    let n = 0;
    const caller: StructuredModelCaller = async ({ messages }) => {
      n += 1;
      const isMarket = messages[0].content.includes("Evidence for market");
      return {
        ok: true,
        text: isMarket ? "garbage" : validPayload("code_git", context),
        tokensIn: 10,
        tokensOut: 10,
      };
    };

    const results = await dispatchWave(
      [
        { agentRole: "cto", criterion: "code_git" },
        { agentRole: "cmo", criterion: "market" },
      ],
      context,
      "standard",
      async () => "Fallback prose <!-- SCORE: 30 -->",
      { modelCaller: caller, resolvePromptVersionId },
    );

    expect(n).toBeGreaterThanOrEqual(3); // 1 clean + 2 (initial + repair)
    const code = results.find(r => r.criterion === "code_git");
    const market = results.find(r => r.criterion === "market");
    expect(code?.schemaValidated).toBe(true);
    expect(market?.degraded).toBe(true);
    expect(market?.score).toBe(30);
    expect(inserted.map(r => r.status).sort()).toEqual(["ok", "schema_fail"]);
  });

  it("records a model_error and degrades when the provider fails outright", async () => {
    const context = makeContext();
    const caller: StructuredModelCaller = async () => ({
      ok: false,
      status: "rate_limited",
      reason: "HTTP 429",
    });

    const [result] = await dispatchWave(
      [{ agentRole: "cto", criterion: "code_git" }],
      context,
      "standard",
      async () => "Prose <!-- SCORE: 55 -->",
      { modelCaller: caller, resolvePromptVersionId },
    );

    expect(result.degraded).toBe(true);
    expect(result.score).toBe(55);
    expect(inserted[0].status).toBe("rate_limited");
  });

  it("flags a section whose citations do not resolve to the catalogue", async () => {
    const context = makeContext();
    const fake = "11111111-2222-4333-8444-555555555555";
    const { caller } = scriptedCaller([
      validPayload("code_git", context, { citationId: fake }),
    ]);

    const [result] = await dispatchWave(
      [{ agentRole: "cto", criterion: "code_git" }],
      context,
      "standard",
      async () => "unused",
      { modelCaller: caller, resolvePromptVersionId },
    );

    expect(result.schemaValidated).toBe(true);
    expect(result.grounded).toBe(false);
    expect(result.citations).toEqual([]);
    expect(result.risks[0]).toMatch(/Ungrounded analysis/);
  });

  // G19-S46 (measured on BlockID's own run): the system prompt used to carry
  // the legacy markdown "## Output Format" while the user turn asked for JSON;
  // DeepSeek-class models answered in markdown, the repair pass overran the
  // 1275-token standard budget and every criterion cost three calls.
  it("the structured call's SYSTEM prompt carries the JSON contract + the tier word cap (never the legacy markdown format); the output budget is at least STRUCTURED_MIN_OUTPUT_TOKENS", async () => {
    const context = makeContext();
    const systems: string[] = [];
    const caller: StructuredModelCaller = async ({ system }) => {
      systems.push(system);
      return { ok: true, text: validPayload("code_git", context), tokensIn: 100, tokensOut: 50 };
    };
    await dispatchWave([{ agentRole: "cto", criterion: "code_git" }], context, "standard", async () => "unused", { modelCaller: caller, resolvePromptVersionId, tierV2: "standard" });
    expect(systems).toHaveLength(1);
    expect(systems[0]).toContain("MACHINE-READABLE OUTPUT CONTRACT");
    expect(systems[0]).toContain('HARD LIMIT: "body_markdown" is at most 700 words');
    expect(systems[0]).not.toContain("<!-- SCORE: XX -->");
    expect(systems[0]).not.toContain("Total output:");

    expect(structuredOutputSchema("free")).toContain("at most 350 words");
    expect(structuredOutputSchema("investor_memo")).toContain("at most 1500 words");
    expect(STRUCTURED_SECTION_WORD_CAP).toEqual({ free: 350, standard: 700, premium: 1200, investor_memo: 1500 });
    expect(STRUCTURED_MIN_OUTPUT_TOKENS).toBe(3400);
    expect(structuredMaxTokens("standard", undefined)).toBe(3400);
    expect(structuredMaxTokens("standard", "large")).toBe(3400);
    expect(structuredMaxTokens("investor_memo", "large")).toBe(4000);
    // W4 owner calls: 900 cut every full chapter payload mid-JSON on BlockID's own run.
    expect(W4_MAX_TOKENS).toEqual({ full: 3200, card: 700 });
  });

  it("structured:false keeps the legacy prose path untouched", async () => {
    const context = makeContext();
    const [result] = await dispatchWave(
      [{ agentRole: "cto", criterion: "code_git" }],
      context,
      "standard",
      async () => "Legacy title\n\n- **Bold highlight**: yes\n\n<!-- SCORE: 61 -->",
      { structured: false },
    );

    expect(result.score).toBe(61);
    expect(result.schemaValidated).toBe(false);
    expect(result.degraded).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe("AgentAnalysisPayload boundary schema", () => {
  it("rejects a payload with no citations (the §6.2 rule)", () => {
    const context = makeContext();
    const parsed = JSON.parse(validPayload("code_git", context)) as Record<string, unknown>;
    const finding = parsed.finding as Record<string, unknown>;
    finding.citations = [];
    expect(AgentAnalysisPayload.safeParse(parsed).success).toBe(false);
  });

  it("defaults the optional presentation fields", () => {
    const context = makeContext();
    const parsed = JSON.parse(validPayload("code_git", context)) as Record<string, unknown>;
    delete parsed.highlights;
    delete parsed.data_points;
    delete parsed.risks;
    const res = AgentAnalysisPayload.safeParse(parsed);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.highlights).toEqual([]);
      expect(res.data.risks).toEqual([]);
      expect(res.data.data_points).toEqual({});
    }
  });
});

// ── G23-A: grounding fixes on the W1–W3 path ─────────────────────────────────
describe("G23-A — auto-cite, per-role budgets, salvage fill, citable ids", () => {
  it("(a) body sentences whose numbers are in the catalogue (or in a cited quote) get the id before the full stop; unmatched numbers stay uncited; autoCited counted", async () => {
    const context = makeContext();
    context.criteriaData.code_git.textInput = "Monorepo, 240 unit tests, 71 % coverage, CI runs on every push.";
    const catalogue = buildEvidenceCatalogue("code_git", context);
    const founder = catalogue.find((e) => e.label === "Founder evidence: code_git")!;
    const raw = JSON.parse(validPayload("code_git", context)) as { section: { body_markdown: string }; finding: { detail: string } };
    raw.section.body_markdown = "### Engineering\nThe monorepo carries 240 unit tests with 71 % coverage and CI on every push. Revenue is A$1.2M ARR. Paying pilots exist.";
    raw.finding.detail = "Coverage of 71 % backs the score.";
    const { caller } = scriptedCaller([JSON.stringify(raw)]);
    const [result] = await dispatchWave([{ agentRole: "cto", criterion: "code_git" }], context, "standard", async () => "unused", { modelCaller: caller, resolvePromptVersionId });
    expect(result.schemaValidated).toBe(true);
    expect(result.content).toContain(`The monorepo carries 240 unit tests with 71 % coverage and CI on every push [ev:${founder.evidence_id}].`);
    expect(result.content).toContain("Revenue is A$1.2M ARR.");
    expect(result.content).toContain(`Coverage of 71 % backs the score [ev:${founder.evidence_id}].`);
    expect(context.qualityCounters?.autoCited).toBe(2);
  });

  it("the user turn lists the CITABLE IDS (id — label) before the catalogue, and the contract asks for one citation per factual sentence", async () => {
    const context = makeContext();
    const { caller, calls } = scriptedCaller([validPayload("code_git", context)]);
    await dispatchWave([{ agentRole: "cto", criterion: "code_git" }], context, "standard", async () => "unused", { modelCaller: caller, resolvePromptVersionId });
    const user = calls[0]!;
    const ids = buildEvidenceCatalogue("code_git", context).map((e) => e.evidence_id);
    expect(user).toContain("## CITABLE IDS (copy verbatim");
    for (const id of ids) expect(user).toContain(`- ${id} — `);
    expect(user.indexOf("## CITABLE IDS")).toBeLessThan(user.indexOf("## EVIDENCE CATALOGUE"));
    expect(user).toContain("EVERY sentence that states a number");
    expect(user).not.toContain("every MATERIAL claim (money, percentage, count");
  });

  it("(b) per-role output budgets: CMO / CFO / CPO (G24-D) and CLO (G36) get 4,000 tokens, every other role the 3,400 floor (G36, was 2,600); the tier maximum still wins when larger", () => {
    expect(STRUCTURED_OUTPUT_TOKENS_BY_ROLE).toEqual({ cmo: 4000, cfo: 4000, cpo: 4000, clo: 4000 });
    expect(structuredMaxTokens("standard", undefined, "cmo")).toBe(4000);
    expect(structuredMaxTokens("standard", "large", "cfo")).toBe(4000);
    expect(structuredMaxTokens("standard", undefined, "clo")).toBe(4000);
    expect(structuredMaxTokens("standard", undefined, "cro")).toBe(3400);
    expect(structuredMaxTokens("standard", undefined, "cto")).toBe(3400);
    expect(structuredMaxTokens("standard", undefined, "chro")).toBe(3400);
    expect(structuredMaxTokens("investor_memo", "large", "cmo")).toBe(4000);
  });

  // G36 (2026-11-25 showcase run): clo/dataroom was cut at exactly 2,600
  // tokens twice and fell back to a degraded prose call. The budget must hold a
  // FULL contract answer at the tier's word cap — a table-heavy 700-word body,
  // a finding with 3 actions, 5 risks and 5 highlights, every one cited.
  it("G36: every W1–W3 owner's structured budget holds a max-size standard-tier contract answer (3.8 chars/token, JSON-escaped)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const cite = { evidence_id: id, quote: "Constitution, shareholder register and IP assignment are filed in the data room" };
    // 700 words of data-room markdown: tables + checklist lines with inline markers, like the real CLO answer.
    const rows = Array.from({ length: 14 }, (_, i) => `| ${i + 1}. Corporate record ${i} | Filed (v${i}) | ASIC extract dated 2026-11-0${i % 9 + 1} [ev:${id}] |`);
    const lines = Array.from({ length: 30 }, (_, i) => `- Item ${i}: the founder holds the signed document and the register reconciles to it [ev:${id}].`);
    const body = ["### Data room readiness", "| Document | Status | Evidence |", "|---|---|---|", ...rows, "### Gaps", ...lines].join("\n");
    const words = body.split(/\s+/).filter(Boolean).length;
    expect(words).toBeGreaterThanOrEqual(STRUCTURED_SECTION_WORD_CAP.standard - 60);
    expect(words).toBeLessThanOrEqual(STRUCTURED_SECTION_WORD_CAP.standard + 60);
    const payload = {
      finding: {
        area_id: "governance", title: "Investor-ready data room with three gaps",
        detail: "The data room holds the constitution, register and IP assignment; three diligence items are still missing.",
        proposed_score: 64, confidence: 0.7, hallucination_risk: "low", citations: [cite, cite],
        actions: [1, 2, 3].map((n) => ({ window: "30d", title: `Upload missing diligence item ${n} with a dated version`, effort: "low", owner: "CLO" })),
      },
      section: { area_id: "governance", heading: "Data room & document readiness", body_markdown: body, citations: [cite, cite], confidence: 0.7, hallucination_risk: "low" },
      risks: [1, 2, 3, 4, 5].map((n) => ({
        area_id: "governance", title: `Diligence gap ${n} delays a term sheet`, severity: "medium", likelihood: "medium", impact: "high",
        mitigation: `Close gap ${n} before the first investor meeting and record the version in the register.`,
        confidence: 0.6, hallucination_risk: "low", citations: [cite],
      })),
      highlights: [1, 2, 3, 4, 5].map((n) => `Highlight ${n}: a dated, versioned data-room record`),
      data_points: { documents_filed: "14", gaps: "3", last_update: "2026-11-25" },
    };
    expect(AgentAnalysisPayload.safeParse(payload).success).toBe(true);
    // Prose / markup ≈ 3.8 chars per token (G19-S46 measurement); evidence ids
    // are hex UUIDs, which BPE tokenizers split into ≈ 2-char pieces.
    const json = JSON.stringify(payload);
    const uuidChars = (json.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []).join("").length;
    const tokens = Math.ceil((json.length - uuidChars) / 3.8 + uuidChars / 2);
    for (const task of [...WAVE_1, ...WAVE_2, ...WAVE_3]) {
      expect({ role: task.agentRole, fits: structuredMaxTokens("standard", task.budget, task.agentRole) >= tokens }).toEqual({ role: task.agentRole, fits: true });
    }
    // The old 2,600 floor could not hold it — the run's failure mode.
    expect(tokens).toBeGreaterThan(2600);
  });

  it("G36: a first answer cut INSIDE the risks array (the 2026-11-25 clo/dataroom failure) is salvaged with the half-written risk dropped — ONE call, validated, not degraded", async () => {
    const context = makeContext();
    const raw = JSON.parse(validPayload("dataroom", context)) as { risks: Array<Record<string, unknown>> };
    raw.risks = [raw.risks[0]!, { ...raw.risks[0]!, title: "Second risk" }];
    const full = JSON.stringify(raw);
    // Cut right after `"likelihood":` of the second risk → "Unexpected end of JSON input".
    const cut = full.slice(0, full.indexOf(`"likelihood":`, full.indexOf("Second risk")) + `"likelihood":`.length);
    const { caller, calls } = scriptedCaller([cut, cut]);
    const [result] = await dispatchWave([{ agentRole: "clo", criterion: "dataroom" }], context, "standard", async () => "unused prose", { modelCaller: caller, resolvePromptVersionId });
    expect(calls).toHaveLength(1);
    expect(result.schemaValidated).toBe(true);
    expect(result.degraded).toBe(false);
    expect(result.grounded).toBe(true);
    expect(result.content).toContain("Bus factor of two");
    expect(result.content).not.toContain("Second risk");
    expect(inserted[0]!.status).toBe("ok");
    expect(context.qualityCounters?.budgetOverruns).toBe(1);
  });

  it("(b) a first answer cut inside body_markdown is salvaged and validated (section citations / confidence filled from the finding): ONE call, ok row, budgetOverruns counted, not degraded", async () => {
    const context = makeContext();
    const raw = JSON.parse(validPayload("code_git", context)) as { section: { body_markdown: string } };
    raw.section.body_markdown = "### Engineering\nThe team runs CI on every push. Coverage is tracked weekly. The last sentence never fin";
    const full = JSON.stringify(raw);
    const cut = full.slice(0, full.indexOf("never fin") + 6);
    const { caller, calls } = scriptedCaller([cut, validPayload("code_git", context)]);
    const [result] = await dispatchWave([{ agentRole: "cto", criterion: "code_git" }], context, "standard", async () => "unused", { modelCaller: caller, resolvePromptVersionId });
    expect(calls).toHaveLength(1);
    expect(result.schemaValidated).toBe(true);
    expect(result.degraded).toBe(false);
    expect(result.grounded).toBe(true);
    expect(result.content).toContain("Coverage is tracked weekly.");
    expect(result.content).not.toContain("never fin");
    expect(inserted[0]!.status).toBe("ok");
    expect(context.qualityCounters?.budgetOverruns).toBe(1);
  });

  it("fillSectionFromFinding copies citations / confidence / hallucination_risk / area_id / heading from the finding only when the section lacks them", () => {
    const context = makeContext();
    const raw = JSON.parse(validPayload("code_git", context)) as { finding: Record<string, unknown>; section: Record<string, unknown> };
    const bare = { ...raw, section: { body_markdown: "Cut here." } };
    const filled = fillSectionFromFinding(bare) as { section: Record<string, unknown> };
    expect(filled.section).toEqual({ body_markdown: "Cut here.", citations: raw.finding.citations, confidence: 0.8, hallucination_risk: "low", area_id: raw.finding.area_id, heading: "Solid engineering foundations" });
    expect(AgentAnalysisPayload.safeParse(bare).success).toBe(true);
    expect(fillSectionFromFinding(raw)).toEqual(raw);
    expect(fillSectionFromFinding("nope")).toBe("nope");
  });

  it("G24-D: citableItemsForRows gives the chapter auto-citer the FULL description / founder text behind a register row (the 160-char value hid '3,302 weekly snapshots across 182 startups')", () => {
    const context = makeContext();
    context.rawText = `${RAW_TEXT} Proprietary data: 3,302 weekly snapshots across 182 startups form a unique dataset.`;
    context.criteriaData.customer_size.textInput = "182 startups analysed and 3,302 weekly SVI snapshots (capacity audit 2026-09-13). 5 evaluator accounts, none paying yet.";
    const rows = buildEvidenceRows(context);
    const items = citableItemsForRows(context, rows);
    const desc = items.find((i) => i.label === "Startup description")!;
    expect(desc.text).toContain("3,302 weekly snapshots across 182 startups");
    const founder = items.find((i) => i.label === "Founder evidence: customer_size")!;
    expect(founder.text).toContain("5 evaluator accounts, none paying yet");
    const r = autoCite("A proprietary dataset of 3,302 weekly snapshots across 182 startups.", items);
    expect(r.added).toBe(1);
  });

  it("the market catalogue carries the AU market anchor (ABS / IBISWorld) so TAM / SAM / SOM figures are citable, with the same id in buildEvidenceRows", () => {
    const context = makeContext();
    context.rawText = `${RAW_TEXT} We sell software to the Australian rail freight transport industry.`;
    const entry = buildEvidenceCatalogue("market", context).find((e) => e.label === MARKET_ANCHOR_LABEL);
    expect(entry, "anchor entry").toBeDefined();
    expect(entry!.content).toMatch(/ANZSIC/);
    expect(entry!.content).not.toContain("**");
    expect(buildEvidenceCatalogue("code_git", context).find((e) => e.label === MARKET_ANCHOR_LABEL)).toBeUndefined();
  });
});

describe("W1 callAIToModelCaller — the answering model reaches the structured ledger", () => {
  it("forwards provider / model / real usage / cost from the metered caller's onMeta sink", async () => {
    const { callAIToModelCaller, callAIToModelCallerWithClass } = await import("./agent-dispatcher");
    const callAI = vi.fn(async (_s: string, _u: string, _m: number, _c?: string, onMeta?: (m: Record<string, unknown>) => void) => {
      onMeta?.({ provider: "deepinfra", model: "deepseek-ai/DeepSeek-V4-Flash", tokensIn: 1200, tokensOut: 300, costUsd: 0.000162 });
      return "{}";
    });
    const res = await callAIToModelCaller(callAI, 500)({ model: "label", system: "s", messages: [{ role: "user", content: "u" }] });
    expect(res).toEqual({ ok: true, text: "{}", tokensIn: 1200, tokensOut: 300, provider: "deepinfra", model: "deepseek-ai/DeepSeek-V4-Flash", costUsd: 0.000162 });
    // the class wrapper keeps forwarding the sink
    const withClass = await callAIToModelCallerWithClass(callAI, 500, "report")({ model: "label", system: "s", messages: [{ role: "user", content: "u" }] });
    expect(withClass).toMatchObject({ provider: "deepinfra", model: "deepseek-ai/DeepSeek-V4-Flash" });
    expect(callAI.mock.calls.at(-1)?.[3]).toBe("report");
  });

  it("falls back to the chars/4 estimate and no model when the transport says nothing", async () => {
    const { callAIToModelCaller } = await import("./agent-dispatcher");
    const res = await callAIToModelCaller(vi.fn(async () => "x".repeat(40)), 500)({ model: "label", system: "s".repeat(20), messages: [{ role: "user", content: "u".repeat(20) }] });
    expect(res).toEqual({ ok: true, text: "x".repeat(40), tokensIn: 10, tokensOut: 10 });
  });
});
