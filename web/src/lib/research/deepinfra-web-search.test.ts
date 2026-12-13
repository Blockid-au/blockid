import { describe, expect, it, vi } from "vitest";
import { createDeepInfraWebSearch, WEB_RESEARCH_MAX_CHECKS, type DeepInfraWebSearchDeps, type ResponsesTurn } from "./deepinfra-web-search";
import type { PlannedQuery } from "./market-research-core";
import type { FetchedPage } from "./market-research";

const QUERIES: PlannedQuery[] = [
  { id: "q1", query: '"Kindy Hub" competitors', intent: "competitors" },
  { id: "q2", query: "childcare software market size Australia 2026", intent: "market_size" },
];
const SCOPE = { company: "Kindy Hub", websiteHost: "kindyhub.com.au", sector: "childcare software", country: "Australia", stage: null };

const html = (title: string, body = "Childcare centre management software used by 2,000 centres across Australia.") =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;

const call = (name: string, args: unknown, id: string) => ({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
const turn = (...output: Array<Record<string, unknown>>): ResponsesTurn => ({ model: "deepseek-ai/DeepSeek-V4-Flash-0731", output, costUsd: 0.0002 });

function deps(script: ResponsesTurn[], pages: Record<string, string> = {}, over: Partial<DeepInfraWebSearchDeps> = {}) {
  const respond = vi.fn(async () => { const t = script.shift(); if (!t) throw new Error("script exhausted"); return t; });
  const fetchPage = vi.fn(async (url: string): Promise<FetchedPage> => {
    const body = pages[url];
    return body ? { ok: true, body, finalUrl: url, contentType: "text/html" } : { ok: false, body: "", reason: "http_404" };
  });
  const wikiSearch = vi.fn(async (q: string) => [{ title: `${q} article`, url: "https://en.wikipedia.org/wiki/Child_care_in_Australia", snippet: "…" }]);
  const d: DeepInfraWebSearchDeps = {
    respond, models: ["deepseek-ai/DeepSeek-V4-Flash-0731", "zai-org/GLM-5.3-Flash"], fetchPage, wikiSearch,
    toText: (b) => ({ text: b.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(), title: b.match(/<title>([^<]*)<\/title>/)?.[1] ?? "" }),
    now: () => 0, ...over,
  };
  return { d, respond, fetchPage, wikiSearch };
}
const ctx = () => ({ signal: new AbortController().signal, timeoutMs: 25_000, jobId: "j", maxCalls: 5, scope: SCOPE });

describe("DeepInfra web research (G39)", () => {
  it("runs the tool loop, keeps only URLs it saw, verifies a competitor on its checked homepage", async () => {
    const { d, respond, fetchPage } = deps([
      turn(call("wikipedia_search", { query: "childcare Australia" }, "c1"), call("check_url", { url: "https://www.xplor.com/au" }, "c2"), call("check_url", { url: "https://parked.example.com" }, "c3")),
      turn(call("submit_sources", {
        sources: [
          { url: "https://en.wikipedia.org/wiki/Child_care_in_Australia", goal: "q2" },
          { url: "https://www.xplor.com/au/", goal: "q1" },
          { url: "https://invented.example.org/report", goal: "q2" },
        ],
        competitors: [
          { name: "Xplor", homepage: "https://www.xplor.com/au", positioning: "Childcare management platform" },
          { name: "Invented Co", homepage: "https://invented.example.org" },
          { name: "Kindy Hub", homepage: "https://kindyhub.com.au" },
        ],
      }, "c4")),
    ], { "https://www.xplor.com/au": html("Xplor Education | Childcare software") });
    const out = await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    expect(respond).toHaveBeenCalledTimes(2);
    // 2 check_url calls + 1 post-submit homepage check (Invented Co); the company's own site is never fetched as a competitor.
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual(["https://www.xplor.com/au", "https://parked.example.com/", "https://invented.example.org/"]);
    expect(out.status).toBe("ok");
    expect(out.hits.map((h) => h.url)).toEqual(["https://en.wikipedia.org/wiki/Child_care_in_Australia", "https://www.xplor.com/au"]);
    expect(out.hits[0]!.queryIds).toEqual(["q2"]);
    expect(out.reasons).toEqual(expect.arrayContaining(["turns_2", "wiki_1", "checks_2", "unseen_sources_1"]));
    expect(out.competitors).toEqual([
      expect.objectContaining({ name: "Xplor", verified: true, homepage: "https://www.xplor.com/au", matchedOn: "title", positioning: "Childcare management platform" }),
      expect.objectContaining({ name: "Invented Co", verified: false, homepage: null, matchedOn: null }),
    ]);
    expect(out.costUsd).toBeCloseTo(0.0004);
    // Tool outputs go back to the model on the second turn.
    const secondInput = (respond.mock.calls[1] as unknown as [{ input: Array<{ type?: string; call_id?: string }> }])[0].input;
    expect(secondInput.filter((i) => i.type === "function_call_output").map((i) => i.call_id)).toEqual(["c1", "c2", "c3"]);
  });

  it("a homepage whose title does not carry the brand stays unverified", async () => {
    const { d } = deps([
      turn(call("check_url", { url: "https://othersite.com.au" }, "c1")),
      turn(call("submit_sources", { sources: [{ url: "https://othersite.com.au" }], competitors: [{ name: "Brightwheel", homepage: "https://othersite.com.au" }] }, "c2")),
    ], { "https://othersite.com.au": html("Welcome to our store") });
    const out = await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    expect(out.competitors[0]).toMatchObject({ name: "Brightwheel", verified: false });
  });

  it("refuses paywalled / private URLs before any fetch and caps page checks", async () => {
    const many = Array.from({ length: 6 }, (_, i) => call("check_url", { url: `https://site${i}.com.au` }, `a${i}`));
    const more = Array.from({ length: 6 }, (_, i) => call("check_url", { url: `https://more${i}.com.au` }, `b${i}`));
    const { d, fetchPage } = deps([
      turn(call("check_url", { url: "https://www.afr.com/story" }, "p1"), call("check_url", { url: "http://127.0.0.1/admin" }, "p2")),
      turn(...many), turn(...more),
      turn(call("submit_sources", { sources: [] }, "s")),
    ]);
    await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    expect(fetchPage.mock.calls.map((c) => c[0])).not.toContain("https://www.afr.com/story");
    expect(fetchPage).toHaveBeenCalledTimes(WEB_RESEARCH_MAX_CHECKS);
  });

  it("first turn fails → next model; no submit → falls back to the pages check_url loaded", async () => {
    let n = 0;
    const script = [
      turn(call("check_url", { url: "https://www.abs.gov.au/childcare" }, "c1")),
      turn({ type: "message", content: [{ type: "output_text", text: "done" }] }),
    ];
    const { d, respond } = deps([], { "https://www.abs.gov.au/childcare": html("Childcare statistics") }, {
      respond: vi.fn(async (a: { model: string }) => { n++; if (n === 1) throw new Error("engine_overloaded"); expect(a.model).toBe("zai-org/GLM-5.3-Flash"); return script.shift()!; }),
    });
    const out = await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    expect(respond).not.toHaveBeenCalled(); // replaced by the override
    expect(out.hits.map((h) => h.url)).toEqual(["https://www.abs.gov.au/childcare"]);
    expect(out.reasons).toEqual(expect.arrayContaining(["turn_failed:error", "no_tool_call", "no_submit"]));
  });

  it("every model fails → unavailable with no hits (caller takes the knowledge path)", async () => {
    const { d } = deps([], {}, { respond: vi.fn(async () => { throw new Error("HTTP 500"); }) });
    const out = await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    expect(out).toMatchObject({ status: "unavailable", hits: [], competitors: [] });
  });

  it("never starts a turn without enough wall clock", async () => {
    const { d, respond } = deps([turn(call("submit_sources", { sources: [] }, "s"))]);
    const out = await createDeepInfraWebSearch(d).search(QUERIES, { ...ctx(), timeoutMs: 1_000 });
    expect(respond).not.toHaveBeenCalled();
    expect(out.status).toBe("unavailable");
  });

  it("the prompt carries only the public scope and the planned queries", async () => {
    const { d, respond } = deps([turn(call("submit_sources", { sources: [] }, "s"))]);
    await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    const user = (respond.mock.calls[0] as unknown as [{ input: Array<{ role?: string; content?: string }> }])[0].input.find((i) => i.role === "user")!.content!;
    expect(JSON.parse(user)).toEqual({ company: "Kindy Hub", website: "kindyhub.com.au", sector: "childcare software", country: "Australia", stage: null, goals: QUERIES.map((q) => ({ id: q.id, intent: q.intent, query: q.query })) });
  });

  it("a competitor homepage the loop never opened is fetched after submit and verified there", async () => {
    const { d, fetchPage } = deps([
      turn(call("submit_sources", { sources: [], competitors: [{ name: "Hipages", homepage: "hipages.com.au" }, { name: "Nowhere", homepage: "https://nowhere.example.com" }] }, "s")),
    ], { "https://hipages.com.au/": html("hipages | Find trusted tradies") });
    const out = await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    expect(fetchPage.mock.calls.map((c) => c[0]).sort()).toEqual(["https://hipages.com.au/", "https://nowhere.example.com/"]);
    expect(out.competitors).toEqual([
      expect.objectContaining({ name: "Hipages", verified: true, homepage: "https://hipages.com.au/", matchedOn: "title" }),
      expect.objectContaining({ name: "Nowhere", verified: false }),
    ]);
    expect(out.reasons).toContain("homepage_checks_2");
  });

  it("the last allowed turn carries a submit-now instruction", async () => {
    const searchTurn = (i: number) => turn(call("wikipedia_search", { query: `q${i}` }, `w${i}`));
    const { d, respond } = deps([searchTurn(1), searchTurn(2), searchTurn(3), searchTurn(4), searchTurn(5), turn(call("submit_sources", { sources: [] }, "s"))]);
    await createDeepInfraWebSearch(d).search(QUERIES, ctx());
    expect(respond).toHaveBeenCalledTimes(6);
    const last = (respond.mock.calls[5] as unknown as [{ input: Array<{ role?: string; content?: unknown }> }])[0].input;
    expect(last.filter((i) => i.role === "user").at(-1)?.content).toMatch(/Last turn: call submit_sources now/);
  });
});
