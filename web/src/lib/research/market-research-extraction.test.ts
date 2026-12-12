// G37-B — market research extraction regression (27/09 → 12/12/2026 every run
// ended `no_facts`: the 12 s extraction budget was below the DeepInfra
// client's 15 s minimum attempt, so the call was refused unsent and the error
// was swallowed). The fixture is ONE recorded real DeepInfra answer.
import { describe, expect, it, vi } from "vitest";
import fixture from "./__fixtures__/market-research-extraction-2026-12-12.json";
import { EXTRACT_MIN_MS, MARKET_RESEARCH_WALL_MS, extractionErrorKind, researchMarketForValuation, type MarketSearchProvider, type SearchOutcome } from "./market-research";
import { marketResearchSchema } from "./market-research-contract";
import { DEEPINFRA_MIN_ATTEMPT_MS } from "@/lib/ai-client";

const NOW = Date.parse("2026-12-12T02:00:00Z");
const pages = fixture.pages as Record<string, string>;
const hits = Object.keys(pages).map((url) => ({ url, title: "t" }));

function cli(outcome: SearchOutcome, onSearch?: () => void): MarketSearchProvider {
  return { id: "claude_cli_websearch", search: vi.fn(async () => { onSearch?.(); return outcome; }) };
}

function deps(clock: { t: number }, over: Record<string, unknown> = {}) {
  return {
    now: () => clock.t,
    cache: null,
    brave: { id: "brave", search: vi.fn(async () => ({ status: "quota_exhausted", hits: [], calls: 1, reasons: ["monthly_quota_0"] })) } as MarketSearchProvider,
    claudeCli: cli({ status: "ok", hits, calls: 1, reasons: [] }),
    fetchPage: vi.fn(async (url: string) => (pages[url] ? { ok: true, body: pages[url], contentType: "text/html" } : { ok: false, body: "" })),
    extract: vi.fn(async () => fixture.answer),
    ...over,
  };
}

describe("market research extraction (recorded DeepInfra fixture)", () => {
  it("CLI search results flow into verified facts", async () => {
    const r = await researchMarketForValuation({ company: "Acme Pay", website: "https://acmepay.com.au", sector: "Fintech", country: "Australia", stage: "seed" }, deps({ t: NOW }));
    expect(r.status).toBe("found");
    expect(r.retrieval).toBe("claude_cli_websearch");
    expect(r.reasons).not.toContain("extract_failed");
    expect(r.facts.marketSize[0]).toMatchObject({ value: 4.2, unit: "billion", currency: "AUD", year: 2025 });
    expect(r.facts.competitors.map((c) => c.name)).toEqual(["BetaPay", "Gamma Ledger", "Square", "Tyro"]);
    expect(r.facts.comparables.map((c) => [c.company, c.metric, c.value])).toContainEqual(["BetaPay", "revenue_multiple", 8]);
    expect(r.sources).toHaveLength(2);
    expect(marketResearchSchema.safeParse(r).success).toBe(true);
  });

  it("the extraction always gets more than the DeepInfra minimum attempt, even after a slow CLI search", async () => {
    expect(EXTRACT_MIN_MS).toBeGreaterThan(DEEPINFRA_MIN_ATTEMPT_MS);
    const clock = { t: NOW };
    // The CLI search uses its entire budget (wall − fetch − extraction reserve).
    const d = deps(clock, { claudeCli: cli({ status: "ok", hits, calls: 1, reasons: [] }, () => { clock.t = NOW + MARKET_RESEARCH_WALL_MS - 6_000 - EXTRACT_MIN_MS; }) });
    const r = await researchMarketForValuation({ company: "Acme Pay", website: "https://acmepay.com.au", sector: "Fintech" }, d);
    expect(d.extract).toHaveBeenCalledTimes(1);
    const [{ timeoutMs }] = (d.extract as ReturnType<typeof vi.fn>).mock.calls[0] as [{ timeoutMs: number }];
    expect(timeoutMs).toBeGreaterThan(DEEPINFRA_MIN_ATTEMPT_MS);
    expect(r.status).toBe("found");
  });

  it("an extraction error is surfaced as a classified reason (not swallowed) and logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const err = Object.assign(new Error("DeepInfra budget 12000 ms exhausted"), { name: "AIBudgetExhaustedError" });
    const r = await researchMarketForValuation({ company: "Acme Pay", website: "https://acmepay.com.au", sector: "Fintech" }, deps({ t: NOW }, { extract: vi.fn(async () => { throw err; }) }));
    expect(r.status).toBe("no_facts");
    expect(r.reasons).toEqual(expect.arrayContaining(["extract_failed", "extract_error:budget_exhausted"]));
    expect(warn.mock.calls.flat().join(" ")).toMatch(/extraction failed \(budget_exhausted\)/);
    warn.mockRestore();
  });

  it("classifies the client's error classes", () => {
    const named = (name: string, message = "x") => Object.assign(new Error(message), { name });
    expect(extractionErrorKind(named("DeadLadderError"))).toBe("dead_ladder");
    expect(extractionErrorKind(named("ResearchAttemptBudgetError"))).toBe("attempt_budget");
    expect(extractionErrorKind(named("AICapacityError"))).toBe("capacity");
    expect(extractionErrorKind(new Error("DeepInfra API key not configured"))).toBe("not_configured");
    expect(extractionErrorKind(new Error("first token timed out"))).toBe("timeout");
    expect(extractionErrorKind(new Error("Empty DeepInfra response"))).toBe("empty_response");
    expect(extractionErrorKind("weird")).toBe("error");
  });
});
