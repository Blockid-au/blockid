// G37-B — market research regressions.
//
// 1. Extraction (search path; Brave until 13/12/2026, now DeepInfra web research): 27/09 → 12/12/2026 every run ended `no_facts`:
//    the 12 s extraction budget was below the DeepInfra client's 15 s minimum
//    attempt, so the call was refused unsent and the error was swallowed.
// 2. Knowledge path (no usable search result; the personal Claude
//    CLI is never used on the report path): one DeepInfra proposal, then code
//    fetches each proposed homepage and verifies the brand itself.
// Both fixtures are ONE recorded real DeepInfra answer each.
import { describe, expect, it, vi } from "vitest";
import extraction from "./__fixtures__/market-research-extraction-2026-12-12.json";
import knowledge from "./__fixtures__/market-research-knowledge-2026-12-12.json";
import { EXTRACT_MIN_MS, MARKET_RESEARCH_WALL_MS, extractionErrorKind, researchMarketForValuation, type MarketSearchProvider, type SearchOutcome } from "./market-research";
import { brandMatch, homepageIdentity, KNOWLEDGE_SYSTEM, parkedPageReason, parseKnowledge, registrableSite, sameRegistrableSite } from "./market-research-core";
import { marketResearchSchema } from "./market-research-contract";
import { DEEPINFRA_MIN_ATTEMPT_MS } from "@/lib/ai-client";

const NOW = Date.parse("2026-12-12T02:00:00Z");
const pages = extraction.pages as Record<string, string>;
const hits = Object.keys(pages).map((url) => ({ url, title: "t" }));
const ACME = { company: "Acme Pay", website: "https://acmepay.com.au", sector: "Fintech", country: "Australia", stage: "seed" };

function web(outcome: SearchOutcome, onSearch?: () => void): MarketSearchProvider {
  return { id: "deepinfra_web", search: vi.fn(async () => { onSearch?.(); return outcome; }) };
}
const QUOTA_0: SearchOutcome = { status: "quota_exhausted", hits: [], calls: 1, reasons: ["monthly_quota_0"] };

function deps(clock: { t: number }, over: Record<string, unknown> = {}) {
  return {
    now: () => clock.t,
    cache: null,
    search: web({ status: "ok", hits, calls: 5, reasons: [] }),
    fetchPage: vi.fn(async (url: string) => (pages[url] ? { ok: true, body: pages[url], contentType: "text/html" } : { ok: false, body: "" })),
    extract: vi.fn(async () => extraction.answer),
    ...over,
  };
}

describe("web research path: extraction (recorded DeepInfra fixture)", () => {
  it("fetched search results flow into verified facts", async () => {
    const r = await researchMarketForValuation(ACME, deps({ t: NOW }));
    expect(r.status).toBe("found");
    expect(r.retrieval).toBe("deepinfra_web");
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
    const d = deps(clock, { search: web({ status: "ok", hits, calls: 5, reasons: [] }, () => { clock.t = NOW + MARKET_RESEARCH_WALL_MS - 6_000 - EXTRACT_MIN_MS; }) });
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
    search: web(QUOTA_0),
    extract: vi.fn(async () => knowledge.answer),
    fetchPage: vi.fn(async (url: string) => (homepages[url] ? { ok: true, body: homepages[url], contentType: "text/html; charset=utf-8" } : { ok: false, body: "", reason: "http_403" })),
    ...over,
  });

  it("web research finds nothing → ONE knowledge call → each homepage fetched; verified only where the brand is on the page", async () => {
    const d = knowledgeDeps();
    const r = await researchMarketForValuation(ACME, d);
    expect(d.extract).toHaveBeenCalledTimes(1);
    expect((d.extract as ReturnType<typeof vi.fn>).mock.calls[0][0].system).toBe(KNOWLEDGE_SYSTEM);
    expect(r.retrieval).toBe("deepinfra_knowledge");
    expect(r.status).toBe("found");
    const byName = Object.fromEntries(r.knowledge!.competitors.map((c) => [c.name, c]));
    expect(byName.Afterpay).toMatchObject({ verified: true, homepage: "https://afterpay.com/", matchedOn: "title" });
    expect(byName["Zip Co"]).toMatchObject({ verified: true, homepage: "https://zip.co/", matchedOn: "og_site_name" });
    // G37 F2-5: paypal.com served curl a page whose only text is its own domain
    // name ("paypal.com", empty body) — near-empty, the shape of a parked page,
    // so it is kept AI-identified, unverified, with no url.
    expect(byName.PayPal).toMatchObject({ verified: false, homepage: null, matchedOn: null });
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

  it("F2-5: a parked / for-sale page that names the brand is NOT verified", async () => {
    const parked = `<html><head><title>Afterpay.com is for sale | Sedo</title><meta property="og:site_name" content="Afterpay" /></head>
<body><h1>afterpay.com</h1><p>This domain may be for sale. Buy this domain today — make an offer.</p><script src="https://img.sedoparking.com/js/park.js"></script></body></html>`;
    const r = await researchMarketForValuation(ACME, knowledgeDeps({
      fetchPage: vi.fn(async () => ({ ok: true, body: parked, contentType: "text/html" })),
    }));
    expect(r.knowledge!.competitors.every((c) => !c.verified && c.homepage === null)).toBe(true);
  });

  it("F2-5: a homepage that redirects to another site is NOT verified, even when the brand is on the final page", async () => {
    const real = '<html><head><title>Buy Now Pay Later with Afterpay</title></head><body><h1>Shop now. Enjoy now. Pay later.</h1><p>Split your purchase into four payments.</p></body></html>';
    const r = await researchMarketForValuation(ACME, knowledgeDeps({
      fetchPage: vi.fn(async (url: string) =>
        url === "https://afterpay.com/"
          ? { ok: true, body: real, contentType: "text/html", finalUrl: "https://www.brand-marketplace.example.net/afterpay" }
          : homepages[url]
            ? { ok: true, body: homepages[url], contentType: "text/html", finalUrl: url.replace("https://", "https://www.") }
            : { ok: false, body: "" },
      ),
    }));
    const byName = Object.fromEntries(r.knowledge!.competitors.map((c) => [c.name, c]));
    expect(byName.Afterpay).toMatchObject({ verified: false, homepage: null });
    // …while a same-site hop (zip.co → www.zip.co) is still fine.
    expect(byName["Zip Co"]).toMatchObject({ verified: true, homepage: "https://www.zip.co/", matchedOn: "og_site_name" });
  });

  it("F2-5: parkedPageReason — for-sale copy, parking providers, near-empty; a real page passes", () => {
    expect(parkedPageReason("<title>example-brand.com</title><body><h1>The domain example-brand.com is for sale</h1></body>", "example-brand.com")).toBe("for_sale_text");
    expect(parkedPageReason('<title>Brandly</title><body><p>Welcome to Brandly, a great name for your next venture and project.</p><a href="https://dan.com/buy-domain/brandly.com">Get it</a></body>', "brandly.com")).toBe("parking_provider");
    expect(parkedPageReason('<html><head><title>Rival</title></head><body><script src="https://img1.wsimg.com/parking-lander/static/js/main.js"></script></body></html>', "rival.com.au")).toBe("parking_provider");
    expect(parkedPageReason("<title>rival.com.au</title><body></body>", "rival.com.au")).toBe("near_empty");
    expect(parkedPageReason("<title>Rival | Payroll software for Australian small business</title><body></body>", "rival.com.au")).toBeNull();
    expect(parkedPageReason("<title>Rival</title><body><h1>Payroll that runs itself</h1><p>Rival pays your team on time, every time, with STP built in.</p></body>", "rival.com.au")).toBeNull();
  });

  it("F2-5: registrable-site equality handles ccTLD second levels", () => {
    expect(registrableSite("www.shop.acme.com.au")).toBe("acme.com.au");
    expect(registrableSite("https://app.zip.co/x")).toBe("zip.co");
    expect(registrableSite("acme.co.uk")).toBe("acme.co.uk");
    expect(sameRegistrableSite("https://afterpay.com/", "https://www.afterpay.com/au")).toBe(true);
    expect(sameRegistrableSite("https://rival.com.au/", "https://rival.com/")).toBe(false);
    expect(sameRegistrableSite("https://acme.com.au/", "https://other.com.au/")).toBe(false);
    expect(sameRegistrableSite("https://afterpay.com/", "https://sedo.com/search?keyword=afterpay")).toBe(false);
  });

  it("F2-5: brandMatch is whole-token — never a substring of a longer word", () => {
    expect(brandMatch("Lend", homepageIdentity("<title>Lendlease | Property</title>"))).toBeNull();
    expect(brandMatch("Zip", homepageIdentity("<title>Zipline drone delivery</title>"))).toBeNull();
    expect(brandMatch("Xero", homepageIdentity("<title>Xero | Beautiful business</title>"))).toBe("title");
    expect(brandMatch("PayPal", homepageIdentity("<title>Pay Pal: send money</title>"))).toBe("title");
    expect(brandMatch("Pay Pal", homepageIdentity("<title>PayPal</title>"))).toBe("title");
    expect(brandMatch("Tyro", homepageIdentity("<h1>Tyropay</h1>"))).toBeNull();
  });

  it("brandMatch reads title / og:site_name / h1, ignoring legal suffixes; a parenthetical alone never verifies", () => {
    expect(brandMatch("Zip Co", homepageIdentity('<meta property="og:site_name" content="Zip" />'))).toBe("og_site_name");
    expect(brandMatch("Square (Block)", homepageIdentity("<title>Square | Payments</title>"))).toBe("title");
    expect(brandMatch("Square (Block)", homepageIdentity("<title>Block, Inc.</title>"))).toBeNull();
    expect(brandMatch("Tyro Payments Ltd", homepageIdentity("<h1>Tyro Payments</h1>"))).toBe("h1");
    expect(brandMatch("Xy", homepageIdentity("<title>Xy</title>"))).toBeNull();
  });
});
