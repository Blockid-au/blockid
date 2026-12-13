// G37 D35 — cross-family reviewer: code-validated flags, mark / trim only,
// hard timeout, 2-slot semaphore, circuit breaker, ledger label.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const aiRuns: Array<Record<string, unknown>> = [];
vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        aiRuns.push(row);
        return { select: () => ({ single: async () => ({ data: { id: `run-${aiRuns.length}` }, error: null }) }) };
      },
    }),
  }),
}));

import {
  REPORT_REVIEWER_MODEL,
} from "@/lib/ai/report-admitted-models";
import {
  applyFlagsToText,
  applyReviewToContext,
  markUnit,
  proseSentenceCount,
  trimLeavesTooLittle,
  resetReportReviewerState,
  reviewReport,
  reviewSections,
  unitAround,
  validateReviewFlags,
  REVIEWER_COOLDOWN_MS,
  type ReviewerCall,
  type ReviewFlag,
  type ReviewSection,
} from "./report-reviewer";
import type { AgentAnalysisResult, ReportContext } from "./types";

const SECTIONS: ReviewSection[] = [
  {
    id: "executive",
    title: "Executive Summary",
    content: "Acme sells payroll software to Australian clinics. It reports A$40,000 MRR [ev:rev-1]. It has signed 120 enterprise customers across Asia. The team should hire a sales lead.",
    allowedEvidenceIds: ["rev-1", "mkt-1"],
    citable: [
      { id: "rev-1", label: "Revenue", text: "Stripe export shows A$12,000 MRR in October." },
      { id: "mkt-1", label: "Market", text: "Founder states the clinic market is 5,700 organisations." },
    ],
  },
  {
    id: "dim:TRE",
    title: "Traction",
    content: "Traction is early but real [ev:rev-1].\n- Revenue grew 300% in six months with no churn.\n- No paid pilots yet.",
    allowedEvidenceIds: ["rev-1"],
    citable: [{ id: "rev-1", label: "Revenue", text: "Stripe export shows A$12,000 MRR in October." }],
  },
];

const flag = (f: Partial<ReviewFlag> & Pick<ReviewFlag, "sectionId" | "quote" | "kind">): ReviewFlag => ({ evidenceIds: [], ...f });

beforeEach(() => {
  resetReportReviewerState();
  aiRuns.length = 0;
  delete process.env.REPORT_REVIEWER;
  delete process.env.REPORT_REVIEWER_TIMEOUT_MS;
});
afterEach(() => vi.useRealTimers());

describe("validateReviewFlags", () => {
  it("drops hallucinated quotes, unknown sections and evidence ids the section may not cite", () => {
    const { accepted, dropped } = validateReviewFlags(
      [
        flag({ sectionId: "executive", quote: "It has signed 150 enterprise customers", kind: "uncited" }),
        flag({ sectionId: "dim:XYZ", quote: "Traction is early but real", kind: "uncited" }),
        flag({ sectionId: "executive", quote: "It has signed 120 enterprise customers", kind: "contradiction", evidenceIds: ["made-up-9"] }),
      ],
      SECTIONS,
    );
    expect(accepted).toEqual([]);
    expect(dropped.map((d) => d.reason)).toEqual(["quote_not_verbatim", "unknown_section", "no_valid_evidence"]);
  });

  it("accepts a verbatim uncited claim and marks the whole sentence; an already-cited sentence is dropped", () => {
    const { accepted, dropped } = validateReviewFlags(
      [
        flag({ sectionId: "executive", quote: "signed 120 enterprise customers across Asia", kind: "uncited" }),
        flag({ sectionId: "executive", quote: "It reports A$40,000 MRR", kind: "uncited" }),
      ],
      SECTIONS,
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ action: "mark", unit: "It has signed 120 enterprise customers across Asia." });
    expect(dropped[0]!.reason).toBe("already_cited");
  });

  it("trims a mis-cited number only when the cited row lacks it; a supported number is dropped", () => {
    const { accepted } = validateReviewFlags([flag({ sectionId: "executive", quote: "It reports A$40,000 MRR", kind: "number_mismatch", evidenceIds: ["rev-1"] })], SECTIONS);
    expect(accepted[0]).toMatchObject({ action: "trim", unit: "It reports A$40,000 MRR [ev:rev-1]." });

    const supported: ReviewSection = { ...SECTIONS[0]!, content: "It reports A$12,000 MRR [ev:rev-1]." };
    const r = validateReviewFlags([flag({ sectionId: "executive", quote: "It reports A$12,000 MRR", kind: "number_mismatch", evidenceIds: ["rev-1"] })], [supported]);
    expect(r.accepted).toEqual([]);
    expect(r.dropped[0]!.reason).toBe("number_supported");
  });

  it("marks (not trims) an uncited figure the model calls a mismatch", () => {
    const { accepted } = validateReviewFlags([flag({ sectionId: "dim:TRE", quote: "Revenue grew 300% in six months", kind: "number_mismatch", evidenceIds: ["rev-1"] })], SECTIONS);
    expect(accepted[0]).toMatchObject({ action: "mark", unit: "Revenue grew 300% in six months with no churn." });
  });

  it("dedupes and caps flags per section", () => {
    const q = flag({ sectionId: "executive", quote: "signed 120 enterprise customers", kind: "uncited" });
    const { accepted, dropped } = validateReviewFlags([q, q], SECTIONS);
    expect(accepted).toHaveLength(1);
    expect(dropped[0]!.reason).toBe("duplicate");
    const capped = validateReviewFlags(
      [q, flag({ sectionId: "executive", quote: "Acme sells payroll software to Australian clinics", kind: "uncited" })],
      SECTIONS,
      { maxPerSection: 1 },
    );
    expect(capped.accepted).toHaveLength(1);
    expect(capped.dropped[0]!.reason).toBe("section_cap");
  });

  it("refuses headings, table rows and multi-line quotes", () => {
    const s: ReviewSection = { id: "traction", title: "t", content: "## Revenue grew 300% quickly\n| MRR | A$40,000 per month |\nLine one is here\nline two", allowedEvidenceIds: [], citable: [] };
    expect(unitAround(s.content, "Revenue grew 300% quickly")).toBeNull();
    expect(unitAround(s.content, "A$40,000 per month")).toBeNull();
    expect(unitAround(s.content, "is here\nline two")).toBeNull();
  });
});

describe("apply — mark / trim only, never rewrite", () => {
  it("inserts the unverified marker before terminal punctuation", () => {
    expect(markUnit("It has signed 120 customers.")).toBe("It has signed 120 customers [unevidenced].");
    expect(markUnit("No punctuation")).toBe("No punctuation [unevidenced]");
    expect(markUnit("Already [unevidenced].")).toBe("Already [unevidenced].");
  });

  it("trims a sentence and removes a bullet left empty; other text is byte-identical", () => {
    const text = "Keep this sentence. Drop this one [ev:rev-1].\n- Bullet to drop.\n- Bullet to keep.";
    const out = applyFlagsToText(text, [
      { sectionId: "x", kind: "number_mismatch", quote: "", unit: "Drop this one [ev:rev-1].", action: "trim", evidenceIds: [] },
      { sectionId: "x", kind: "number_mismatch", quote: "", unit: "Bullet to drop.", action: "trim", evidenceIds: [] },
    ]);
    expect(out).toEqual({ text: "Keep this sentence.\n- Bullet to keep.", marked: 0, trimmed: 2 });
  });

  it("applies to chapter fields: a strength bullet is removed when the list keeps enough, a verdict is never emptied", () => {
    const ctx = {
      dimensionChapters: new Map([
        [
          "TRE",
          {
            verdict: "Only sentence [ev:rev-1].",
            strengths: ["Revenue grew 300%.", "The founders have shipped two products to paying customers before.", "Gross margin is in line with SaaS peers."],
            gaps: [],
          },
        ],
      ]),
      criterionResults: new Map(),
    } as unknown as ReportContext;
    const r = applyReviewToContext(ctx, [
      { sectionId: "dim:TRE", kind: "number_mismatch", quote: "", unit: "Only sentence [ev:rev-1].", action: "trim", evidenceIds: [] },
      { sectionId: "dim:TRE", kind: "number_mismatch", quote: "", unit: "Revenue grew 300%.", action: "trim", evidenceIds: [] },
    ]);
    const ch = ctx.dimensionChapters!.get("TRE" as never)!;
    expect(ch.verdict).toBe("Only sentence [ev:rev-1] [unevidenced].");
    expect(ch.strengths).toEqual(["The founders have shipped two products to paying customers before.", "Gross margin is in line with SaaS peers."]);
    expect(r).toEqual({ marked: 1, trimmed: 1 });
  });
});

// G37 F2-4 — the verdict's rule everywhere: a trim that would leave < 40 % of
// a field or < 2 sentences marks instead; no field is ever emptied.
describe("apply — never blank a field (F2-4)", () => {
  const trim = (sectionId: string, unit: string) =>
    ({ sectionId, kind: "number_mismatch", quote: "", unit, action: "trim", evidenceIds: [] }) as const;

  it("trimLeavesTooLittle: empty, < 40 % of the prose, or < 2 sentences", () => {
    expect(trimLeavesTooLittle("A one. B two. C three.", "")).toBe(true);
    expect(trimLeavesTooLittle("Short. This is a much longer sentence that carries most of the text here.", "Short.")).toBe(true);
    expect(trimLeavesTooLittle("First sentence here. Second sentence here. Third one.", "First sentence here. Second sentence here.")).toBe(false);
    expect(trimLeavesTooLittle("First sentence here is long. Second.", "First sentence here is long.")).toBe(true);
    expect(proseSentenceCount("## Heading\n\nOne. Two.\n| a | b |\n- Three.")).toBe(3);
  });

  it("an executive summary whose every sentence is flagged is marked, not emptied", () => {
    const ctx = { executiveSummary: "Revenue is A$40k MRR. It has 120 customers.", criterionResults: new Map() } as unknown as ReportContext;
    const r = applyReviewToContext(ctx, [trim("executive", "Revenue is A$40k MRR."), trim("executive", "It has 120 customers.")]);
    expect(ctx.executiveSummary).toBe("Revenue is A$40k MRR [unevidenced]. It has 120 customers [unevidenced].");
    expect(r).toEqual({ marked: 2, trimmed: 0 });
  });

  it("a criterion text trimmed below 2 sentences is marked; one with enough left keeps the trim", () => {
    const thin = { content: "The market is A$2B [ev:m1]. Growth is 40% a year [ev:m2]." } as AgentAnalysisResult;
    const rich = {
      content:
        "## Market\n\nThe market is A$2B [ev:m1]. Buyers are mid-size accounting firms across Australia. They renew yearly and expand seats as they grow. Churn is 90% a month.",
    } as AgentAnalysisResult;
    const ctx = { criterionResults: new Map([["MKT", thin], ["TRA", rich]]) } as unknown as ReportContext;
    const r = applyReviewToContext(ctx, [trim("MKT", "Growth is 40% a year [ev:m2]."), trim("TRA", "Churn is 90% a month.")]);
    expect(thin.content).toBe("The market is A$2B [ev:m1]. Growth is 40% a year [ev:m2] [unevidenced].");
    expect(rich.content).not.toContain("Churn is 90%");
    expect(rich.content).toContain("They renew yearly");
    expect(r).toEqual({ marked: 1, trimmed: 1 });
  });

  it("a strengths list that would be emptied (or left too thin) is marked instead", () => {
    const ctx = {
      dimensionChapters: new Map([["TRE", { verdict: "Verdict one. Verdict two.", strengths: ["Revenue grew 300%."], gaps: ["Gap A is long enough to matter here.", "B."] }]]),
      criterionResults: new Map(),
    } as unknown as ReportContext;
    const r = applyReviewToContext(ctx, [trim("dim:TRE", "Revenue grew 300%."), trim("dim:TRE", "Gap A is long enough to matter here.")]);
    const ch = ctx.dimensionChapters!.get("TRE" as never)!;
    expect(ch.strengths).toEqual(["Revenue grew 300% [unevidenced]."]);
    expect(ch.gaps).toEqual(["Gap A is long enough to matter here [unevidenced].", "B."]);
    expect(r).toEqual({ marked: 2, trimmed: 0 });
  });
});

describe("reviewSections — the call", () => {
  const okCall = (flags: ReviewFlag[], extra: Record<string, unknown> = {}): ReviewerCall =>
    vi.fn(async () => ({ text: JSON.stringify({ flags }), provider: "deepinfra", model: REPORT_REVIEWER_MODEL, costUsd: 0.0012, ...extra }));

  it("pins the reviewer model and records the real provider:model on its own ai_runs row", async () => {
    const call = okCall([flag({ sectionId: "executive", quote: "signed 120 enterprise customers across Asia", kind: "uncited" })]);
    const onResult = vi.fn();
    const out = await reviewSections(SECTIONS, call, { onResult });
    expect(call).toHaveBeenCalledTimes(1);
    expect((call as ReturnType<typeof vi.fn>).mock.calls[0]![3]).toMatchObject({ model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" });
    expect(out).toMatchObject({ ran: true, servedBy: `deepinfra:${REPORT_REVIEWER_MODEL}`, costUsd: 0.0012 });
    expect(out.accepted).toHaveLength(1);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(aiRuns).toHaveLength(1);
    expect(aiRuns[0]).toMatchObject({ model: `deepinfra:${REPORT_REVIEWER_MODEL}`, purpose: "customer_report_review", status: "ok", cost_usd: 0.0012 });
  });

  it("drops a hallucinated quote end-to-end and leaves the text unchanged", async () => {
    const out = await reviewSections(SECTIONS, okCall([flag({ sectionId: "executive", quote: "Acme is profitable in Japan", kind: "uncited" })]));
    expect(out.accepted).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it("times out hard, keeps the audit (no flags) and labels the row with the attempted model", async () => {
    process.env.REPORT_REVIEWER_TIMEOUT_MS = "20000";
    vi.useFakeTimers();
    const hang: ReviewerCall = () => new Promise(() => {});
    const p = reviewSections(SECTIONS, hang);
    await vi.advanceTimersByTimeAsync(20_001);
    const out = await p;
    expect(out).toMatchObject({ ran: true, accepted: [] });
    expect(out.failure).toMatch(/timeout/);
    expect(aiRuns[0]!.model).toBe(`deepinfra:${REPORT_REVIEWER_MODEL}`);
  });

  it("never outlives the run: skips when the remaining window is too short", async () => {
    const call = okCall([]);
    const out = await reviewSections(SECTIONS, call, { remainingMs: 12_000 });
    expect(out.skipped).toBe("no_window");
    expect(call).not.toHaveBeenCalled();
  });

  it("2-slot semaphore: a third concurrent review is skipped, never queued", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: ReviewerCall = async () => {
      await gate;
      return { text: '{"flags":[]}', provider: "deepinfra", model: REPORT_REVIEWER_MODEL };
    };
    const a = reviewSections(SECTIONS, slow);
    const b = reviewSections(SECTIONS, slow);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const c = await reviewSections(SECTIONS, slow);
    expect(c.skipped).toBe("busy");
    release();
    expect((await a).ran).toBe(true);
    expect((await b).ran).toBe(true);
  });

  it("opens the circuit after consecutive failures and closes after the cooldown", async () => {
    let t = 1_000_000;
    const now = () => t;
    const failing: ReviewerCall = async () => {
      throw new Error("503");
    };
    await reviewSections(SECTIONS, failing, { now });
    await reviewSections(SECTIONS, failing, { now });
    const open = await reviewSections(SECTIONS, okCall([]), { now });
    expect(open.skipped).toBe("circuit_open");
    t += REVIEWER_COOLDOWN_MS + 1;
    expect((await reviewSections(SECTIONS, okCall([]), { now })).ran).toBe(true);
  });

  it("does not spend a repair pass on a malformed answer", async () => {
    const call: ReviewerCall = vi.fn(async () => ({ text: "not json", provider: "deepinfra", model: REPORT_REVIEWER_MODEL }));
    const out = await reviewSections(SECTIONS, call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(out.accepted).toEqual([]);
    expect(out.failure).toBeTruthy();
  });

  it("is skipped when disabled, without a transport, or when the run budget refuses a slot", async () => {
    expect((await reviewSections(SECTIONS, null)).skipped).toBe("no_transport");
    expect((await reviewSections(SECTIONS, okCall([]), { acquire: () => false })).skipped).toBe("budget");
    process.env.REPORT_REVIEWER = "off";
    expect((await reviewSections(SECTIONS, okCall([]))).skipped).toBe("disabled");
  });
});

describe("reviewReport — context wiring", () => {
  it("marks a criterion section in place and returns findings", async () => {
    const results = new Map<string, AgentAnalysisResult>();
    results.set("traction", { content: "Acme has 40 paying clinics across three states today.\nNext: hire.", confidence: 0.8 } as unknown as AgentAnalysisResult);
    const ctx = { accountId: "acc", userId: "u", criterionResults: results, executiveSummary: "" } as unknown as ReportContext;
    const call: ReviewerCall = async () => ({
      text: JSON.stringify({ flags: [{ sectionId: "traction", quote: "Acme has 40 paying clinics", kind: "uncited", evidenceIds: [] }] }),
      provider: "deepinfra",
      model: REPORT_REVIEWER_MODEL,
    });
    const out = await reviewReport(ctx, [{ id: "traction", title: "traction", content: "stale", allowedEvidenceIds: [], citable: [] }], call);
    expect(out.marked).toBe(1);
    expect(results.get("traction")!.content).toBe("Acme has 40 paying clinics across three states today [unevidenced].\nNext: hire.");
    expect(out.findings[0]).toMatch(/^\[traction\] reviewer uncited \(marked unverified\)/);
  });
});
