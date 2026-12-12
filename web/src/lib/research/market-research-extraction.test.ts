// G37-B — market research regressions.
//
// 1. Extraction (Brave path): 27/09 → 12/12/2026 every run ended `no_facts`:
//    the 12 s extraction budget was below the DeepInfra client's 15 s minimum
//    attempt, so the call was refused unsent and the error was swallowed.
// 2. Knowledge path (no search engine — Brave quota 0; the personal Claude
//    CLI is never used on the report path): one DeepInfra proposal, then code
//    fetches each proposed homepage and verifies the brand itself.
// Both fixtures are ONE recorded real DeepInfra answer each.
import { describe, expect, it, vi } from "vitest";
import extraction from "./__fixtures__/market-research-extraction-2026-12-12.json";
import knowledge from "./__fixtures__/market-research-knowledge-2026-12-12.json";
import { EXTRACT_MIN_MS, MARKET_RESEARCH_WALL_MS, extractionErrorKind, researchMarketForValuation, type MarketSearchProvider, type SearchOutcome } from "./market-research";
import { brandMatch, homepageIdentity, KNOWLEDGE_SYSTEM, parseKnowledge } from "./market-research-core";
import { marketResearchSchema } from "./market-research-contract";
import { DEEPINFRA_MIN_ATTEMPT_MS } from "@/lib/ai-client";

const NOW = Date.parse("2026-12-12T02:00:00Z");
const pages = extraction.pages as Record<string, string>;
const hits = Object.keys(pages).map((url) => ({ url, title: "t" }));
const ACME = { company: "Acme Pay", website: "https://acmepay.com.au", sector: "Fintech", country: "Australia", stage: "seed" };

function brave(outcome: SearchOutcome, onSearch?: () => void): MarketSearchProvider {
  return { id: "brave", search: vi.fn(async () => { onSearch?.(); return outcome; }) };
}
const QUOTA_0: SearchOutcome = { status: "quota_exhausted", hits: [], calls: 1, reasons: ["monthly_quota_0"] };

function deps(clock: { t: number }, over: Record<string, unknown> = {}) {
  return {
    now: () => clock.t,
    cache: null,
    brave: brave({ status: "ok", hits, calls: 5, reasons: [] }),
    fetchPage: vi.fn(async (url: string) => (pages[url] ? { ok: true, body: pages[url], contentType: "text/html" } : { ok: false, body: "" })),
    extract: vi.fn(async () => extraction.answer),
    ...over,
  };
}

describe("Brave path: extraction (recorded DeepInfra fixture)", () => {
  it("fetched search results flow into verified facts", async () => {
    const r = await researchMarketForValuation(ACME, deps({ t: NOW }));
    expect(r.status).toBe("found");
    expect(r.retrieval).toBe("brave");
    expect(r.reasons).not.toContain("extract_failed");
    expect(r.facts.marketSize[0]).toMatchObject({ value: 4.2, unit: "billion", currency: "AUD", year: 2025 });
    expect(r.facts.competitors.map((c) => c.name)).toEqual(["BetaPay", "Gamma Ledger", "Square", "Tyro"]);
    expect(r.facts.comparables.map((c) => [c.company, c.metric, c.value])).toContainEqual(["BetaPay", "revenue_multiple", 8]);
    expect(r.sources).toHaveLength(2);
    expect(marketResearchSchema.safeParse(r).success).toBe(true);
  });

  it("the extraction always gets more than the DeepInfra minimum attempt, even after a slow search", async () => {
    expect(EXTRACT_MIN_MS).toBeGreaterThan(DEEPINFRA_MIN_ATTEMPT_MS);
    const clock = { t: NOW };
    // The search uses its entire budget (wall − fetch − extraction reserve).
    const d = deps(clock, { brave: brave({ status: "ok", hits, calls: 5, reasons: [] }, () => { clock.t = NOW + MARKET_RESEARCH_WALL_MS - 6_000 - EXTRACT_MIN_MS; }) });
    const r = await researchMarketForValuation(ACME, d);
    expect(d.extract).toHaveBeenCalledTimes(1);
    const [{ timeoutMs }] = (d.extract as ReturnType<typeof vi.fn>).mock.calls[0] as [{ timeoutMs: number }];
    expect(timeoutMs).toBeGreaterThan(DEEPINFRA_MIN_ATTEMPT_MS);
    expect(r.status).toBe("found");
  });

  it("an extraction error is surfaced as a classified reason (not swallowed) and logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const err = Object.assign(new Error("DeepInfra budget 12000 ms exhausted"), { name: "AIBudgetExhaustedError" });
    const r = await researchMarketForValuation(ACME, deps({ t: NOW }, { extract: vi.fn(async () => { throw err; }) }));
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

describe("knowledge path: DeepInfra proposal + homepage verification (recorded fixture)", () => {
  const homepages = knowledge.homepages as Record<string, string>;
  const knowledgeDeps = (over: Record<string, unknown> = {}) => deps({ t: NOW }, {
    brave: brave(QUOTA_0),
    extract: vi.fn(async () => knowledge.answer),
    fetchPage: vi.fn(async (url: string) => (homepages[url] ? { ok: true, body: homepages[url], contentType: "text/html; charset=utf-8" } : { ok: false, body: "", reason: "http_403" })),
    ...over,
  });

  it("Brave quota 0 → ONE knowledge call → each homepage fetched; verified only where the brand is on the page", async () => {
    const d = knowledgeDeps();
    const r = await researchMarketForValuation(ACME, d);
    expect(d.extract).toHaveBeenCalledTimes(1);
    expect((d.extract as ReturnType<typeof vi.fn>).mock.calls[0][0].system).toBe(KNOWLEDGE_SYSTEM);
    expect(r.retrieval).toBe("deepinfra_knowledge");
    expect(r.status).toBe("found");
    const byName = Object.fromEntries(r.knowledge!.competitors.map((c) => [c.name, c]));
    expect(byName.Afterpay).toMatchObject({ verified: true, homepage: "https://afterpay.com/", matchedOn: "title" });
    expect(byName["Zip Co"]).toMatchObject({ verified: true, homepage: "https://zip.co/", matchedOn: "og_site_name" });
    expect(byName.PayPal).toMatchObject({ verified: true, homepage: "https://paypal.com/", matchedOn: "title" });
    // squareup.com was not readable → kept as AI-identified, with NO url (an unread page is never cited).
    expect(byName["Square (Block)"]).toMatchObject({ verified: false, homepage: null, matchedOn: null });
    expect((d.fetchPage as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]).sort()).toEqual(["https://afterpay.com/", "https://paypal.com/", "https://squareup.com/", "https://zip.co/"]);
    // Model market sizes: labelled, never facts / sources (so never a valuation input).
    expect(r.knowledge!.marketSize).toEqual([{ value: 30, unit: "billion", currency: "AUD", year: 2023, geography: "Australia", basis: "model_knowledge_unverified" }]);
    expect(r.facts).toEqual({ marketSize: [], competitors: [], comparables: [] });
    expect(r.sources).toEqual([]);
    expect(r.limits.extractionCalls).toBe(1);
    expect(marketResearchSchema.safeParse(r).success).toBe(true);
  });

  it("a homepage that does not name the brand is not verified", async () => {
    const r = await researchMarketForValuation(ACME, knowledgeDeps({
      fetchPage: vi.fn(async () => ({ ok: true, body: "<title>Domain for sale</title><h1>Parked</h1>", contentType: "text/html" })),
    }));
    expect(r.knowledge!.competitors.every((c) => !c.verified && c.homepage === null)).toBe(true);
    expect(r.status).toBe("no_facts");
  });

  it("only public identifiers reach the knowledge call (never deck text)", async () => {
    const d = knowledgeDeps();
    await researchMarketForValuation({ ...ACME, description: "CONFIDENTIAL churn 3%" } as never, d);
    expect(JSON.stringify((d.extract as ReturnType<typeof vi.fn>).mock.calls)).not.toMatch(/CONFIDENTIAL|churn/);
  });

  it("parseKnowledge drops the company's own host, figures in analysis lines and unusable domains", () => {
    const out = parseKnowledge({
      competitors: [
        { name: "Acme Pay", domain: "acmepay.com.au", positioning: "self" },
        { name: "Rival", domain: "rival.com.au", positioning: "Cheaper at A$9 a month", strengths: ["Fast onboarding", "Raised $20M"], weaknesses: ["Small team"] },
        { name: "Local", domain: "localhost", positioning: "x" },
      ],
      marketSize: [{ value: -1 }, { value: 2.5, unit: "billion", currency: "aud", year: 2025, geography: "Australia" }],
    }, "acmepay.com.au");
    expect(out.competitors.map((c) => c.name)).toEqual(["Rival", "Local"]);
    expect(out.competitors[0]).toMatchObject({ homepage: "https://rival.com.au/", positioning: null, strengths: ["Fast onboarding"], weaknesses: ["Small team"] });
    expect(out.competitors[1].homepage).toBeNull();
    expect(out.marketSize).toEqual([{ value: 2.5, unit: "billion", currency: "AUD", year: 2025, geography: "Australia", basis: "model_knowledge_unverified" }]);
  });

  it("brandMatch reads title / og:site_name / h1, ignoring legal suffixes; a parenthetical alone never verifies", () => {
    expect(brandMatch("Zip Co", homepageIdentity('<meta property="og:site_name" content="Zip" />'))).toBe("og_site_name");
    expect(brandMatch("Square (Block)", homepageIdentity("<title>Square | Payments</title>"))).toBe("title");
    expect(brandMatch("Square (Block)", homepageIdentity("<title>Block, Inc.</title>"))).toBeNull();
    expect(brandMatch("Tyro Payments Ltd", homepageIdentity("<h1>Tyro Payments</h1>"))).toBe("h1");
    expect(brandMatch("Xy", homepageIdentity("<title>Xy</title>"))).toBeNull();
  });
});
