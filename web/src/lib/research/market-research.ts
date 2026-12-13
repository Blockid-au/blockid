import "server-only";
// Market research for valuation (founder request 2026-09-26; G37-B 12/12/2026).
//
//   researchMarketForValuation({ company, website, sector, country, stage }, deps)
//
// For the company being analysed: plan ≤ 5 public queries (name / website
// host / sector / country ONLY — never deck text), then
//   A. DeepInfra web research (G39, 13/12/2026 — replaces Brave): a cheap
//      DeepInfra model drives a Responses-API tool loop over Wikipedia search
//      + SSRF-guarded page checks and submits the pages it found (+ the
//      competitors whose homepage it opened) → rank and fetch the best ≤ 5
//      pages with the bounded R01 fetcher → ONE DeepInfra extraction call →
//      keep only facts whose quote is verbatim in the fetched page and whose
//      numbers are written in the quote;
//   B. otherwise (loop failed / found nothing) → ONE DeepInfra knowledge call
//      proposes 3–6 competitors with their official homepage domain (+ any
//      market-size figure it knows) → code fetches each homepage itself and
//      marks a competitor verified only when its name is written in the
//      page's <title> / og:site_name / <h1>. Model market sizes stay
//      "model knowledge, unverified" and never become facts.
// The personal Claude CLI is never used on this (customer report) path —
// founder decision D35 revised, 12/12/2026. Cached 7 days.
//
// It SUPPORTS the CFO valuation as public reference ranges; it never replaces
// the company's own numbers and never throws into the report pipeline.

import { createHash } from "node:crypto";
import {
  emptyMarketResearch, MARKET_RESEARCH_INSTRUCTION, MARKET_RESEARCH_VERSION, marketResearchSchema,
  type MarketResearchResult, type MarketResearchRetrieval, type MarketResearchSource,
} from "./market-research-contract";
import {
  EXTRACTION_SYSTEM, KNOWLEDGE_SYSTEM, brandMatch, parkedPageReason, sameRegistrableSite, websiteHostOf, estimateExtractionCostUsd, extractionUserPrompt, fetchableCandidate, homepageIdentity, knowledgeUserPrompt, parseJsonObject, parseKnowledge,
  planMarketQueries, publicScopeFor, rankSources, selectPassages, verifyExtraction, type MarketResearchInput, type PlannedQuery, type PublicScope, type SearchHit,
} from "./market-research-core";
import type { KnowledgeCompetitor } from "./market-research-contract";

export type { MarketResearchInput } from "./market-research-core";

/** Hard caps (per analysis): web research loop (≤ 25 s) + fetch (6 s) + extraction (≥ 20 s), or knowledge (≥ 20 s) + homepage fetch (6 s). */
export const MARKET_RESEARCH_WALL_MS = 60_000;
export const MARKET_RESEARCH_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** An "unavailable" outcome is cached briefly so a burst of analyses does not re-probe dead providers. */
export const MARKET_RESEARCH_NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_SEARCH_CALLS = 5;
const MAX_FETCHES = 5;
/** Wall clock of the search phase (G39 DeepInfra tool loop: measured 7–17 s). */
const SEARCH_MS = 25_000;
/** Time kept back from the search phase for fetch (≤ 6 s, parallel) + extraction. */
const FETCH_MS = 6_000;
/**
 * Minimum wall clock the ONE extraction call is given (G37-B). It must stay
 * above the DeepInfra client's `DEEPINFRA_MIN_ATTEMPT_MS` (15 s, G33-T16b):
 * a streamed DeepInfra call whose budget is shorter than that is refused
 * before any model is dialled. From 27/09 to 12/12/2026 this reserve was
 * 12 s, so every extraction failed instantly ("extract_failed", error
 * swallowed) and every market research run ended `no_facts`. The call now
 * receives all the wall clock that is left (≥ this reserve). Same reserve
 * for the knowledge call.
 */
export const EXTRACT_MIN_MS = 20_000;

export type SearchStatus = "ok" | "quota_exhausted" | "unavailable" | "timeout" | "budget_denied" | "not_configured";

export interface SearchOutcome {
  status: SearchStatus;
  hits: SearchHit[];
  /** Search requests actually dispatched (web research: Wikipedia searches, ≤ 5 counted). */
  calls: number;
  reasons: string[];
  /** G39: competitors the provider proposed; `verified` only on a homepage it fetched itself. */
  competitors?: KnowledgeCompetitor[];
  /** AI spend of the search phase (USD). */
  costUsd?: number;
}

export interface MarketSearchProvider {
  id: MarketResearchRetrieval;
  search(queries: PlannedQuery[], ctx: { signal: AbortSignal; timeoutMs: number; jobId: string; maxCalls: number; scope?: PublicScope }): Promise<SearchOutcome>;
}

export interface FetchedPage {
  ok: boolean;
  /** Raw HTML / text body. */
  body: string;
  finalUrl?: string;
  contentType?: string;
  reason?: string;
}

export interface MarketResearchCache {
  get(key: string, now: number): Promise<MarketResearchResult | null>;
  set(key: string, value: MarketResearchResult, now: number, ttlMs: number): Promise<void>;
}

export interface MarketResearchDeps {
  now?: () => number;
  cache?: MarketResearchCache | null;
  /** G39: the DeepInfra web-research provider (Brave removed 13/12/2026). */
  search?: MarketSearchProvider | null;
  fetchPage?: (url: string, opts: { signal: AbortSignal; timeoutMs: number }) => Promise<FetchedPage>;
  /** ONE DeepInfra call (extraction over the found pages, or the knowledge proposal); returns the model's text. */
  extract?: (args: { system: string; user: string; maxTokens: number; timeoutMs: number }) => Promise<string>;
  /** Plain text + <title> from a fetched body (R01 plain-text helper). */
  toText?: (body: string) => { text: string; title: string };
  /** Wall-clock cap (≤ 60 s). */
  wallMs?: number;
  /** false → cache-only (free tier / partial re-run): no search, fetch or AI call. */
  allowNetwork?: boolean;
  signal?: AbortSignal;
}

/** Cache key: normalised company + website host + sector + country + month. */
export function marketResearchCacheKey(scope: PublicScope, now: number): string {
  const month = new Date(now).toISOString().slice(0, 7);
  const n = (v: string | null) => (v ?? "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
  return createHash("sha256").update(JSON.stringify(["market-research-v1", n(scope.company), n(scope.websiteHost), n(scope.sector), n(scope.country), month])).digest("hex");
}

function remaining(deadline: number, now: () => number): number {
  return Math.max(0, deadline - now());
}

function defaultToText(body: string): { text: string; title: string } {
  const strip = (h: string) => h.replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  return { text: strip(body), title: strip(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").slice(0, 200) };
}

/**
 * Never throws. Returns `status: "found"` with ≥ 1 verified fact (or, on the
 * knowledge path, ≥ 1 competitor whose homepage was fetched and matched),
 * "no_facts" when sources were read but nothing verifiable was found,
 * "unavailable" when neither web research nor the knowledge call could run,
 * "skipped" when there is nothing public to search for (or cache-only mode
 * missed).
 */
export async function researchMarketForValuation(input: MarketResearchInput, deps: MarketResearchDeps = {}): Promise<MarketResearchResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const wallMs = Math.max(1_000, Math.min(MARKET_RESEARCH_WALL_MS, deps.wallMs ?? MARKET_RESEARCH_WALL_MS));
  const deadline = started + wallMs;
  const at = new Date(started).toISOString();
  let scope: PublicScope = { company: null, websiteHost: null, sector: null, country: "Australia", stage: null };
  try {
    scope = publicScopeFor(input);
    const queries = planMarketQueries(scope, new Date(started).getUTCFullYear());
    if (!queries.length) return emptyMarketResearch({ status: "skipped", reasons: ["no_public_identifiers"], researchedAt: at, scope });
    const key = marketResearchCacheKey(scope, started);
    const cached = await deps.cache?.get(key, started).catch(() => null) ?? null;
    if (cached) return { ...cached, cached: true, costUsd: 0 };
    if (deps.allowNetwork === false) return emptyMarketResearch({ status: "skipped", reasons: ["cache_only_miss"], researchedAt: at, scope, queries: queries.map((q) => q.query) });

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    deps.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), wallMs);
    try {
      const work = run(scope, queries, key, deps, { now, deadline, started, at, wallMs, signal: controller.signal });
      // The wall clock is absolute: a provider that ignores its signal cannot hold the pipeline.
      const timeout = new Promise<MarketResearchResult>((resolve) => {
        const t = setTimeout(() => resolve(emptyMarketResearch({ status: "unavailable", reasons: ["wall_time_exceeded"], researchedAt: at, scope, queries: queries.map((q) => q.query), wallMs })), wallMs + 250);
        work.finally(() => clearTimeout(t)).catch(() => undefined);
      });
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
      deps.signal?.removeEventListener("abort", onAbort);
    }
  } catch {
    return emptyMarketResearch({ status: "unavailable", reasons: ["internal_error"], researchedAt: at, scope });
  }
}

async function run(
  scope: PublicScope, queries: PlannedQuery[], key: string, deps: MarketResearchDeps,
  t: { now: () => number; deadline: number; started: number; at: string; wallMs: number; signal: AbortSignal },
): Promise<MarketResearchResult> {
  const reasons: string[] = [];
  const base = () => emptyMarketResearch({ status: "unavailable", reasons, researchedAt: t.at, scope, queries: queries.map((q) => q.query) });
  const searchBudgetEnd = t.deadline - FETCH_MS - EXTRACT_MIN_MS;
  const jobId = `${key.slice(0, 32)}:${t.at.slice(0, 10)}`;
  let searchCalls = 0;
  let hits: SearchHit[] = [];
  let retrieval: MarketResearchRetrieval | null = null;
  let competitors: KnowledgeCompetitor[] = [];
  let searchCostUsd = 0;

  // 1. DeepInfra web research (tool loop). Nothing found / failed → the DeepInfra knowledge path.
  if (deps.search) {
    const id = deps.search.id;
    const out = await safeSearch(deps.search, queries, { signal: t.signal, timeoutMs: Math.min(SEARCH_MS, remaining(searchBudgetEnd, t.now)), jobId, maxCalls: MAX_SEARCH_CALLS, scope });
    searchCalls += Math.min(out.calls, MAX_SEARCH_CALLS);
    searchCostUsd = out.costUsd;
    reasons.push(`${id}_${out.status}`, ...out.reasons.map((r) => `${id}:${r}`));
    if (out.status === "ok" && (out.hits.length || out.competitors.some((c) => c.verified))) { hits = out.hits; competitors = out.competitors; retrieval = id; }
  } else reasons.push("search_not_configured");

  // 2. No usable search result → ONE DeepInfra knowledge call + homepage verification.
  if (!retrieval) return knowledgePath(scope, queries, key, deps, t, reasons, searchCalls, searchCostUsd);
  const verifiedCompetitors = competitors.filter((c) => c.verified).length;
  const knowledge = competitors.length ? { knowledge: { competitors, marketSize: [] } } : {};

  // 3. Rank → fetch the best ≤ 5 with the bounded R01 fetcher (parallel, one deadline).
  const ranked = rankSources(hits, { websiteHost: scope.websiteHost, max: MAX_FETCHES });
  const toText = deps.toText ?? defaultToText;
  let fetches = 0;
  const fetched: Array<{ id: string; url: string; title: string; text: string; passages: string; publisherClass: MarketResearchSource["publisherClass"]; fetchedAt: string }> = [];
  if (deps.fetchPage && ranked.length) {
    const fetchTimeout = Math.max(1_000, Math.min(FETCH_MS, remaining(t.deadline - EXTRACT_MIN_MS, t.now)));
    const pages = await Promise.all(ranked.slice(0, MAX_FETCHES).map(async (r) => {
      fetches++;
      try {
        const page = await deps.fetchPage!(r.url, { signal: t.signal, timeoutMs: fetchTimeout });
        if (!page.ok) return null;
        if (page.contentType && !/html|text\/plain|xml/i.test(page.contentType)) return null;
        // A redirect is followed only to another fetchable public page (no query, no file share, no paywall).
        const url = page.finalUrl && page.finalUrl !== r.url ? fetchableCandidate(page.finalUrl) : r.url;
        if (!url) return null;
        const { text, title } = toText(page.body);
        if (text.length < 200) return null;
        const passages = selectPassages(text, { company: scope.company });
        if (!passages) return null;
        return { url, title: title || r.title?.slice(0, 200) || new URL(r.url).hostname, text, passages, publisherClass: r.publisherClass, fetchedAt: new Date(t.now()).toISOString() };
      } catch { return null; }
    }));
    pages.forEach((p) => { if (p && !fetched.some((f) => f.url === p.url)) fetched.push({ ...p, id: `S${fetched.length + 1}` }); });
  } else if (!deps.fetchPage) reasons.push("fetch_not_configured");
  const limitsSoFar = () => ({ searchCalls, fetches, extractionCalls: 0, maxSearchCalls: 5 as const, maxFetches: 5 as const, maxExtractionCalls: 1 as const, wallMs: Math.round(t.now() - t.started) });
  if (!fetched.length) {
    reasons.push("no_readable_sources");
    const result: MarketResearchResult = { ...base(), status: verifiedCompetitors ? "found" : "no_facts", retrieval, ...knowledge, limits: limitsSoFar(), costUsd: Math.min(0.05, searchCostUsd) };
    await deps.cache?.set(key, result, t.now(), MARKET_RESEARCH_NEGATIVE_TTL_MS).catch(() => undefined);
    return result;
  }

  // 4. ONE extraction call, then code-side verification of every quote and number.
  let extractionCalls = 0;
  let costUsd = 0;
  let parsed: unknown = null;
  const left = remaining(t.deadline, t.now);
  if (!deps.extract) reasons.push("extract_not_configured");
  // A call shorter than the DeepInfra minimum attempt would be refused unsent — do not make it.
  else if (left < EXTRACT_MIN_MS - 1_000 || t.signal.aborted) reasons.push("extract_no_time");
  else {
    const user = extractionUserPrompt({ scope, sources: fetched.map((f) => ({ id: f.id, url: f.url, title: f.title, passages: f.passages })) });
    extractionCalls = 1;
    try {
      const text = await deps.extract({ system: EXTRACTION_SYSTEM, user, maxTokens: 1_400, timeoutMs: left - 500 });
      costUsd = estimateExtractionCostUsd(EXTRACTION_SYSTEM.length + user.length, text.length);
      parsed = parseJsonObject(text);
      if (parsed === null) reasons.push("extract_unparseable");
    } catch (err) {
      // Surface the cause (class only in the stored reasons; a short, key-free message in the log).
      const kind = extractionErrorKind(err);
      reasons.push("extract_failed", `extract_error:${kind}`);
      console.warn(`[market-research] extraction failed (${kind}): ${safeErrorMessage(err)}`);
    }
  }
  const { facts, dropped } = verifyExtraction(parsed, fetched.map((f) => ({ id: f.id, url: f.url, text: f.text })));
  if (dropped) reasons.push(`dropped_unverified_${Math.min(dropped, 99)}`);
  const used = new Set([...facts.marketSize, ...facts.competitors, ...facts.comparables].map((f) => f.sourceId));
  const sources: MarketResearchSource[] = fetched.map((f) => ({ id: f.id, url: f.url, title: f.title, fetchedAt: f.fetchedAt, retrieval: retrieval!, publisherClass: f.publisherClass, evidenceTier: "public_unverified" as const }));
  const result: MarketResearchResult = {
    version: MARKET_RESEARCH_VERSION,
    status: used.size || verifiedCompetitors ? "found" : "no_facts",
    reasons: [...new Set(reasons)].slice(0, 24),
    retrieval,
    cached: false,
    researchedAt: t.at,
    scope,
    queries: queries.map((q) => q.query),
    // Sources without a verified fact are not references — keep only the ones facts point at.
    sources: sources.filter((s) => used.has(s.id)),
    facts,
    limits: { ...limitsSoFar(), extractionCalls },
    ...knowledge,
    costUsd: Math.min(0.05, costUsd + searchCostUsd),
    evidenceTier: "public_unverified",
    instruction: MARKET_RESEARCH_INSTRUCTION,
  };
  const safe = marketResearchSchema.safeParse(result);
  if (!safe.success) return { ...base(), reasons: [...new Set([...reasons, "result_schema_invalid"])] };
  // A failed / unparseable extraction is a transient outcome: short cache only.
  const ttl = used.size || verifiedCompetitors || (extractionCalls && parsed !== null) ? MARKET_RESEARCH_CACHE_TTL_MS : MARKET_RESEARCH_NEGATIVE_TTL_MS;
  await deps.cache?.set(key, result, t.now(), ttl).catch(() => undefined);
  return result;
}

/** G37-B: knowledge proposal → fetch each proposed homepage → verified only when the brand is written in title / og:site_name / h1. */
async function knowledgePath(
  scope: PublicScope, queries: PlannedQuery[], key: string, deps: MarketResearchDeps,
  t: { now: () => number; deadline: number; started: number; at: string; wallMs: number; signal: AbortSignal },
  reasons: string[], searchCalls: number, searchCostUsd = 0,
): Promise<MarketResearchResult> {
  const base = (status: MarketResearchResult["status"]): MarketResearchResult => ({
    ...emptyMarketResearch({ status, reasons, researchedAt: t.at, scope, queries: queries.map((q) => q.query) }),
    limits: { searchCalls, fetches: 0, extractionCalls: 0, maxSearchCalls: 5, maxFetches: 5, maxExtractionCalls: 1, wallMs: Math.round(t.now() - t.started) },
  });
  const left = remaining(t.deadline, t.now);
  if (!deps.extract) reasons.push("knowledge_not_configured");
  else if (left < EXTRACT_MIN_MS + FETCH_MS - 1_000 || t.signal.aborted) reasons.push("knowledge_no_time");
  if (!deps.extract || reasons.includes("knowledge_no_time")) {
    const result = base("unavailable");
    await deps.cache?.set(key, result, t.now(), MARKET_RESEARCH_NEGATIVE_TTL_MS).catch(() => undefined);
    return result;
  }
  const user = knowledgeUserPrompt(scope);
  let parsed: unknown = null;
  let costUsd = 0;
  try {
    const text = await deps.extract({ system: KNOWLEDGE_SYSTEM, user, maxTokens: 1_200, timeoutMs: left - FETCH_MS - 500 });
    costUsd = estimateExtractionCostUsd(KNOWLEDGE_SYSTEM.length + user.length, text.length);
    parsed = parseJsonObject(text);
    if (parsed === null) reasons.push("knowledge_unparseable");
  } catch (err) {
    const kind = extractionErrorKind(err);
    reasons.push("knowledge_failed", `knowledge_error:${kind}`);
    console.warn(`[market-research] knowledge call failed (${kind}): ${safeErrorMessage(err)}`);
  }
  const proposal = parseKnowledge(parsed, scope.websiteHost);
  // Fetch ≤ 5 proposed homepages in parallel (bounded R01 fetcher: SSRF-guarded, 2 MB cap, ≤ 2 checked redirects).
  let fetches = 0;
  const competitors: KnowledgeCompetitor[] = await Promise.all(proposal.competitors.map(async (c): Promise<KnowledgeCompetitor> => {
    const unverified: KnowledgeCompetitor = { name: c.name, homepage: null, verified: false, matchedOn: null, positioning: c.positioning, strengths: c.strengths, weaknesses: c.weaknesses };
    if (!c.homepage || !deps.fetchPage || fetches >= MAX_FETCHES) return unverified;
    fetches++;
    try {
      const fetchTimeout = Math.max(1_000, Math.min(FETCH_MS, remaining(t.deadline, t.now) - 500));
      const page = await deps.fetchPage(c.homepage, { signal: t.signal, timeoutMs: fetchTimeout });
      if (!page.ok || (page.contentType && !/html/i.test(page.contentType))) return unverified;
      // Cite exactly the page that was read (a redirect only to another fetchable public page).
      const url = page.finalUrl && page.finalUrl !== c.homepage ? fetchableCandidate(page.finalUrl) : c.homepage;
      if (!url) return unverified;
      // G37 F2-5 — a redirect to another site (a marketplace, a parking
      // provider, the brand's buyer) is not the proposed homepage, and a
      // parked / for-sale / near-empty page is not a company's site.
      if (!sameRegistrableSite(c.homepage, url)) return unverified;
      if (parkedPageReason(page.body, websiteHostOf(url))) return unverified;
      const matchedOn = brandMatch(c.name, homepageIdentity(page.body));
      return matchedOn ? { ...unverified, homepage: url, verified: true, matchedOn } : unverified;
    } catch { return unverified; }
  }));
  const verified = competitors.filter((c) => c.verified).length;
  reasons.push(`knowledge_competitors_${competitors.length}`, `knowledge_verified_${verified}`);
  if (!deps.fetchPage) reasons.push("fetch_not_configured");
  const result: MarketResearchResult = {
    ...base(verified ? "found" : competitors.length || proposal.marketSize.length ? "no_facts" : parsed === null ? "unavailable" : "no_facts"),
    retrieval: "deepinfra_knowledge",
    reasons: [...new Set(reasons)].slice(0, 24),
    knowledge: { competitors, marketSize: proposal.marketSize },
    limits: { searchCalls, fetches, extractionCalls: 1, maxSearchCalls: 5, maxFetches: 5, maxExtractionCalls: 1, wallMs: Math.round(t.now() - t.started) },
    costUsd: Math.min(0.05, costUsd + searchCostUsd),
  };
  const safe = marketResearchSchema.safeParse(result);
  if (!safe.success) return { ...base("unavailable"), reasons: [...new Set([...reasons, "result_schema_invalid"])] };
  const ttl = verified ? MARKET_RESEARCH_CACHE_TTL_MS : MARKET_RESEARCH_NEGATIVE_TTL_MS;
  await deps.cache?.set(key, result, t.now(), ttl).catch(() => undefined);
  return result;
}

type SafeOutcome = Required<Pick<SearchOutcome, "status" | "hits" | "calls" | "reasons" | "competitors" | "costUsd">>;

async function safeSearch(provider: MarketSearchProvider, queries: PlannedQuery[], ctx: { signal: AbortSignal; timeoutMs: number; jobId: string; maxCalls: number; scope?: PublicScope }): Promise<SafeOutcome> {
  if (ctx.timeoutMs < 1_000 || ctx.signal.aborted) return { status: "timeout", hits: [], calls: 0, reasons: ["no_time"], competitors: [], costUsd: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<SearchOutcome>((resolve) => { timer = setTimeout(() => resolve({ status: "timeout", hits: [], calls: 0, reasons: [] }), ctx.timeoutMs + 500); });
    const out = await Promise.race([provider.search(queries.slice(0, MAX_SEARCH_CALLS), ctx), timeout]);
    const cost = Number(out.costUsd);
    return {
      status: out.status, hits: Array.isArray(out.hits) ? out.hits.slice(0, 25) : [], calls: Math.max(0, out.calls | 0),
      reasons: (out.reasons ?? []).filter((r) => typeof r === "string").map((r) => r.slice(0, 60)).slice(0, 6),
      competitors: Array.isArray(out.competitors) ? out.competitors.slice(0, 6) : [],
      costUsd: Number.isFinite(cost) && cost > 0 ? Math.min(0.05, cost) : 0,
    };
  } catch {
    return { status: "unavailable", hits: [], calls: 1, reasons: ["provider_threw"], competitors: [], costUsd: 0 };
  } finally { if (timer) clearTimeout(timer); }
}


/** Machine class of an extraction failure (stored in `reasons`, ≤ 80 chars). */
export function extractionErrorKind(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (name === "AIBudgetExhaustedError") return "budget_exhausted";
  if (name === "DeadLadderError") return "dead_ladder";
  if (name === "ResearchAttemptBudgetError") return "attempt_budget";
  if (name === "AICapacityError") return "capacity";
  if (name === "AbortError" || /time(?:d)?\s?out|deadline/i.test(msg)) return "timeout";
  if (/api key not configured/i.test(msg)) return "not_configured";
  if (/\b429\b|rate.?limit|overloaded|busy/i.test(msg)) return "rate_limited";
  if (/empty/i.test(msg)) return "empty_response";
  return "error";
}

function safeErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err ?? "unknown");
  // Never log a bearer token or key-looking string.
  return msg.replace(/(bearer\s+)[\w.-]+/gi, "$1[redacted]").replace(/\b(?:sk|key|tok)[-_][\w-]{8,}/gi, "[redacted]").slice(0, 240);
}
