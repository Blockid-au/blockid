import "server-only";
// Market research providers (server composition): the 7-day file cache, the
// DeepInfra web-research tool loop (G39, 13/12/2026 — replaces Brave Search,
// founder: "không dùng brave search nữa"), the R01 page fetcher and the one
// DeepInfra call (extraction over the found pages, or the knowledge proposal
// whose competitor homepages code then fetches and checks). G37-B (founder D35 revised,
// 12/12/2026): the personal Claude CLI is never used on the customer report
// path — its WebSearch fallback was removed. Every provider is injected
// into `researchMarketForValuation`; tests never reach this file's defaults.
//
// State lives OUTSIDE the repo (default ~/.local/state/blockid-research,
// override BLOCKID_RESEARCH_STATE_DIR): market-research-cache/.

import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createDeepInfraWebSearch } from "./deepinfra-web-search";
import { marketResearchSchema, type MarketResearchResult } from "./market-research-contract";
import {
  researchMarketForValuation, type FetchedPage, type MarketResearchCache, type MarketResearchDeps, type MarketResearchInput,
} from "./market-research";

export function researchStateDir(): string {
  const env = process.env.BLOCKID_RESEARCH_STATE_DIR?.trim();
  return resolve(env || join(homedir(), ".local", "state", "blockid-research"));
}

/** Owner-only directory (0700, not a symlink, owned by this uid) — created when missing. */
async function ownerOnlyDir(dir: string): Promise<boolean> {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const s = await lstat(dir);
    return s.isDirectory() && !s.isSymbolicLink() && s.uid === process.getuid?.() && (s.mode & 0o077) === 0;
  } catch { return false; }
}

async function readOwnerFile(path: string, maxBytes: number): Promise<string | null> {
  try {
    const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const s = await f.stat();
      if (!s.isFile() || s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0 || s.size > maxBytes) return null;
      return await f.readFile("utf8");
    } finally { await f.close(); }
  } catch { return null; }
}

async function writeOwnerFile(dir: string, name: string, body: string): Promise<void> {
  const temp = join(dir, `.${randomUUID()}.tmp`);
  try {
    const f = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await f.writeFile(body); } finally { await f.close(); }
    await rename(temp, join(dir, name));
  } finally { await unlink(temp).catch(() => undefined); }
}

// ── 7-day cache ──────────────────────────────────────────────────────────────

/** One owner-only JSON file per key; expired files are pruned on write (max 2 000 kept). */
export function createFileMarketResearchCache(dir: string): MarketResearchCache {
  return {
    async get(key, now) {
      if (!/^[a-f0-9]{64}$/.test(key) || !(await ownerOnlyDir(dir))) return null;
      const raw = await readOwnerFile(join(dir, `${key}.json`), 256 * 1024);
      if (!raw) return null;
      try {
        const row = JSON.parse(raw) as { key?: string; expiresAt?: number; result?: unknown };
        if (row.key !== key || typeof row.expiresAt !== "number" || row.expiresAt <= now) return null;
        const parsed = marketResearchSchema.safeParse(row.result);
        return parsed.success ? (parsed.data as MarketResearchResult) : null;
      } catch { return null; }
    },
    async set(key, value, now, ttlMs) {
      if (!/^[a-f0-9]{64}$/.test(key) || !(await ownerOnlyDir(dir))) return;
      const body = JSON.stringify({ version: 1, key, storedAt: now, expiresAt: now + ttlMs, result: value });
      if (body.length > 256 * 1024) return;
      await writeOwnerFile(dir, `${key}.json`, body);
      await pruneCache(dir, now).catch(() => undefined);
    },
  };
}

async function pruneCache(dir: string, now: number): Promise<void> {
  const names = (await readdir(dir)).filter((n) => /^[a-f0-9]{64}\.json$/.test(n));
  if (names.length < 200) return;
  const rows = await Promise.all(names.map(async (n) => {
    const raw = await readOwnerFile(join(dir, n), 256 * 1024);
    let exp = 0;
    try { exp = raw ? Number((JSON.parse(raw) as { expiresAt?: number }).expiresAt) || 0 : 0; } catch { exp = 0; }
    return { n, exp };
  }));
  const stale = rows.filter((r) => r.exp <= now);
  const live = rows.filter((r) => r.exp > now).sort((a, b) => a.exp - b.exp);
  const over = live.slice(0, Math.max(0, live.length - 2_000));
  await Promise.all([...stale, ...over].map((r) => unlink(join(dir, r.n)).catch(() => undefined)));
}

// ── R01 fetch + extraction ───────────────────────────────────────────────────

/** The bounded R01 fetcher: DNS-pinned SSRF guard, 2 MB cap, no retry, ≤ 2 re-checked redirect hops. */
export async function fetchPublicPage(url: string, o: { signal: AbortSignal; timeoutMs: number }): Promise<FetchedPage> {
  if (o.signal.aborted) return { ok: false, body: "", reason: "cancelled" };
  const { fetchText } = await import("@/lib/funding/fetch-source");
  const r = await fetchText(url, { retries: 0, maxRedirects: 2, timeoutMs: Math.max(1_000, Math.min(6_000, o.timeoutMs)), userAgent: "BlockID-Research/1.0 (+https://blockid.au)" });
  if (!r.ok || r.truncated) return { ok: false, body: "", reason: r.truncated ? "too_large" : r.refused ? "refused" : `http_${r.status}` };
  return { ok: true, body: r.text, finalUrl: r.finalUrl, contentType: r.contentType };
}

/** ONE DeepInfra call — extraction or knowledge proposal (report scope → policy blockid-report-v1 + the US$0.50 reservation; else deepinfra-only). */
export async function extractWithDeepInfra(a: { system: string; user: string; maxTokens: number; timeoutMs: number }): Promise<string> {
  const { callAI } = await import("@/lib/ai-client");
  const r = await callAI({ providerPolicy: "deepinfra-only", system: a.system, user: a.user, maxTokens: a.maxTokens, taskClass: "classify", agentId: "market-research-extract", timeoutMs: a.timeoutMs, budgetMs: a.timeoutMs, temperature: 0 });
  return r.text;
}

/** Production composition used by the report pipeline's GATHER stage. */
export async function researchMarketForValuationDefault(input: MarketResearchInput, o: { allowNetwork?: boolean; wallMs?: number; signal?: AbortSignal } = {}): Promise<MarketResearchResult> {
  const stateDir = researchStateDir();
  const { decodeEntities } = await import("@/lib/funding/fetch-source");
  const strip = (h: string) => decodeEntities(h.replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  const toText = (body: string) => ({ text: strip(body), title: strip(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").slice(0, 200) });
  const { callDeepInfraResponses, DEEPINFRA_WEB_RESEARCH_MODELS } = await import("@/lib/ai-client");
  const deps: MarketResearchDeps = {
    cache: createFileMarketResearchCache(join(stateDir, "market-research-cache")),
    search: createDeepInfraWebSearch({ respond: callDeepInfraResponses, models: DEEPINFRA_WEB_RESEARCH_MODELS, fetchPage: fetchPublicPage, toText }),
    fetchPage: fetchPublicPage,
    extract: extractWithDeepInfra,
    toText,
    allowNetwork: o.allowNetwork,
    wallMs: o.wallMs,
    signal: o.signal,
  };
  return researchMarketForValuation(input, deps);
}

