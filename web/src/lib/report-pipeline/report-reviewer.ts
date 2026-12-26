/**
 * G37 D35 — cross-family report reviewer.
 *
 * After the llm-auditor pass, ONE call to a model from a different family than
 * the writers (DeepSeek V3.2 / V4-Flash chapters, GLM-5.3-Flash summary):
 * DeepInfra `meta-llama/Llama-3.3-70B-Instruct-Turbo`. Report scope stays
 * DeepInfra-only — no Anthropic / Claude path, no allow-list exception.
 *
 * Contract:
 *  - the model returns JSON flags `{sectionId, quote, kind, evidenceIds}`;
 *  - CODE validates every flag: the section exists, the quote appears
 *    VERBATIM in it, the evidence ids are ones that section may cite, and the
 *    kind-specific check holds (an `uncited` claim really carries no citation,
 *    a `number_mismatch` number really is absent from the cited rows);
 *  - an accepted flag only MARKS the claim unverified (`[unevidenced]`, the
 *    "unverified" chip) or TRIMS the sentence / bullet. The reviewer never
 *    writes report text;
 *  - hard timeout, 2-slot semaphore (busy → skip, never queue), circuit
 *    breaker after consecutive failures; any failure keeps the existing audit
 *    and the report is delivered as is;
 *  - the call is its own `ai_runs` row (callStructured) labelled with the
 *    provider:model that answered or was attempted, and its cost reaches the
 *    report's spend ledger through the normal DeepInfra transport.
 */
import { z } from "zod";
import { callStructured, type StructuredModelCaller } from "@/lib/ai/call-structured";
import { REPORT_REVIEWER_MODEL } from "@/lib/ai/report-admitted-models";
import { hasCitationOrMarker, EV_MARKER_RE } from "./claim-gate";
import { itemHasNumber, numericTokens } from "./auto-cite";
import type { AuditableSection } from "./llm-auditor";
import type { ReportContext } from "./types";
import type { AICallerResult } from "./orchestrator";
import type { DimKey } from "./dimension-owners";
import type { CriterionKey } from "@/lib/evaluation-criteria";
import type { RunStrikeSink } from "@/lib/ai/run-strikes";

// ── Tunables ─────────────────────────────────────────────────────────────────

/** 800 tokens at ~19 tok/s plus ~6 s to the first token is ~48 s, so the old
 *  45 s cut off every full-length answer and the report shipped unreviewed (G42). */
export const REVIEWER_TIMEOUT_MS_DEFAULT = 75_000;
/** Below this much run wall clock the reviewer does not start. */
export const REVIEWER_MIN_WINDOW_MS = 15_000;
/** Kept between the reviewer's hard timeout and the run deadline. */
const REVIEWER_DEADLINE_MARGIN_MS = 5_000;
export const REVIEWER_MAX_CONCURRENT = 2;
export const REVIEWER_FAILURES_TO_OPEN = 2;
export const REVIEWER_COOLDOWN_MS = 10 * 60_000;
/** Llama-3.3-70B-Turbo streams ~19 tok/s on DeepInfra — keep the answer short. */
export const REVIEWER_MAX_TOKENS = 800;
export const REVIEWER_MAX_FLAGS = 12;
export const REVIEWER_MAX_FLAGS_PER_SECTION = 4;
const QUOTE_MIN_CHARS = 12;
const QUOTE_MAX_CHARS = 400;
const SECTION_PROMPT_CHARS = 6_000;
const SECTIONS_PROMPT_CHARS = 60_000;
const EVIDENCE_ITEM_CHARS = 280;
const EVIDENCE_PROMPT_CHARS = 24_000;
export const REVIEW_MARKER = "[unevidenced]";

function envMs(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function reviewerEnabled(): boolean {
  return !/^(0|off|false|no)$/i.test(String(process.env.REPORT_REVIEWER ?? "on").trim());
}

// ── Schemas ──────────────────────────────────────────────────────────────────

export const REVIEW_FLAG_KINDS = ["uncited", "contradiction", "number_mismatch"] as const;
export type ReviewFlagKind = (typeof REVIEW_FLAG_KINDS)[number];

const ReviewFlagSchema = z.object({
  sectionId: z.string().min(1).max(80),
  quote: z.string().min(1).max(2_000),
  kind: z.enum(REVIEW_FLAG_KINDS),
  evidenceIds: z.array(z.string().max(120)).max(12).default([]),
});
export const ReviewerPayload = z.object({ flags: z.array(ReviewFlagSchema).max(40) });
export type ReviewFlag = z.infer<typeof ReviewFlagSchema>;

const ReviewerInputSchema = z.object({
  sections: z.array(z.object({ id: z.string(), title: z.string(), content: z.string(), allowedEvidenceIds: z.array(z.string()) })),
  evidence: z.array(z.object({ id: z.string(), label: z.string(), text: z.string() })),
});
type ReviewerInput = z.infer<typeof ReviewerInputSchema>;

// ── Validation ───────────────────────────────────────────────────────────────

export type ReviewSection = Pick<AuditableSection, "id" | "title" | "content" | "allowedEvidenceIds" | "citable">;

export interface ValidatedFlag {
  sectionId: string;
  kind: ReviewFlagKind;
  /** The verbatim quote the model returned. */
  quote: string;
  /** The whole sentence / bullet the action applies to (verbatim from the section). */
  unit: string;
  action: "mark" | "trim";
  evidenceIds: string[];
}

export interface DroppedFlag {
  flag: ReviewFlag;
  reason: string;
}

const LIST_PREFIX_RE = /^\s*(?:[-*•]|\d+[.)])\s+/;
const SENTENCE_RE = /[^]*?(?:[.!?]+["’”)\]]*(?:\s*\[(?:ev|unevidenced|uncited)[^\]\n]*\])*(?=\s+["“(\[]?[A-Z0-9À-Ỹ]|\s*$)|$)/gu;

/** Sentences of one line (list marker stripped), with offsets into the line. */
function sentencesOf(line: string): Array<{ start: number; end: number }> {
  const prefix = line.match(LIST_PREFIX_RE)?.[0].length ?? 0;
  const body = line.slice(prefix);
  const out: Array<{ start: number; end: number }> = [];
  for (const m of body.matchAll(SENTENCE_RE)) {
    if (!m[0]) continue;
    const lead = m[0].length - m[0].trimStart().length;
    const s = prefix + (m.index ?? 0) + lead;
    const e = prefix + (m.index ?? 0) + m[0].trimEnd().length;
    if (e > s) out.push({ start: s, end: e });
  }
  return out;
}

/** The verbatim sentence(s) of `content` that contain `quote` — null when the quote spans lines or sits in a heading / table row. */
export function unitAround(content: string, quote: string): { unit: string; line: string } | null {
  const at = content.indexOf(quote);
  if (at < 0) return null;
  const lineStart = content.lastIndexOf("\n", at - 1) + 1;
  const nl = content.indexOf("\n", at);
  const lineEnd = nl < 0 ? content.length : nl;
  if (at + quote.length > lineEnd) return null;
  const line = content.slice(lineStart, lineEnd);
  const trimmed = line.trim();
  if (trimmed.startsWith("#") || trimmed.startsWith("|") || trimmed.startsWith("<!--")) return null;
  const qs = at - lineStart;
  const qe = qs + quote.length;
  const hits = sentencesOf(line).filter((s) => s.end > qs && s.start < qe);
  if (!hits.length) return null;
  const unit = line.slice(hits[0]!.start, hits[hits.length - 1]!.end);
  return unit.trim() ? { unit, line } : null;
}

function evidenceIdsIn(text: string): string[] {
  return [...text.matchAll(EV_MARKER_RE)].flatMap((m) => m[1]!.split(/[,\s]+/)).map((s) => s.trim()).filter(Boolean);
}

/**
 * Code-side gate over the model's flags. Anything the code cannot confirm is
 * dropped — a hallucinated quote, an unknown section, an evidence id the
 * section may not cite, an `uncited` claim that is in fact cited, a "mismatch"
 * whose numbers ARE in the cited rows.
 */
export function validateReviewFlags(
  flags: readonly ReviewFlag[],
  sections: readonly ReviewSection[],
  limits: { maxFlags?: number; maxPerSection?: number } = {},
): { accepted: ValidatedFlag[]; dropped: DroppedFlag[] } {
  const maxFlags = limits.maxFlags ?? REVIEWER_MAX_FLAGS;
  const maxPerSection = limits.maxPerSection ?? REVIEWER_MAX_FLAGS_PER_SECTION;
  const byId = new Map(sections.map((s) => [s.id, s]));
  const accepted: ValidatedFlag[] = [];
  const dropped: DroppedFlag[] = [];
  const seen = new Set<string>();
  const perSection = new Map<string, number>();
  const drop = (flag: ReviewFlag, reason: string) => dropped.push({ flag, reason });

  for (const flag of flags) {
    const section = byId.get(flag.sectionId);
    if (!section) { drop(flag, "unknown_section"); continue; }
    const quote = flag.quote.trim();
    if (quote.length < QUOTE_MIN_CHARS || quote.length > QUOTE_MAX_CHARS) { drop(flag, "quote_length"); continue; }
    if (!section.content.includes(quote)) { drop(flag, "quote_not_verbatim"); continue; }
    const around = unitAround(section.content, quote);
    if (!around) { drop(flag, "quote_not_a_claim"); continue; }
    const { unit } = around;

    const allowed = new Set((section.allowedEvidenceIds ?? []).map((id) => id.toLowerCase()));
    const citable = new Map((section.citable ?? []).map((i) => [i.id.toLowerCase(), i]));
    const known = (id: string) => allowed.has(id.toLowerCase()) && citable.has(id.toLowerCase());
    const evidenceIds = [...new Set(flag.evidenceIds.map((id) => id.trim()).filter(Boolean))].filter(known);

    let action: ValidatedFlag["action"];
    if (flag.kind === "uncited") {
      if (hasCitationOrMarker(unit, allowed)) { drop(flag, "already_cited"); continue; }
      const words = unit.split(/\s+/).filter(Boolean).length;
      if (!numericTokens(unit).length && words < 6) { drop(flag, "not_material"); continue; }
      action = "mark";
    } else if (flag.kind === "contradiction") {
      if (!evidenceIds.length) { drop(flag, "no_valid_evidence"); continue; }
      if (/\[(?:unevidenced|uncited)\]/i.test(unit)) { drop(flag, "already_marked"); continue; }
      action = "mark";
    } else {
      const tokens = numericTokens(quote);
      if (!tokens.length) { drop(flag, "no_number"); continue; }
      const ownIds = evidenceIdsIn(unit).filter(known);
      const rows = [...new Set([...ownIds, ...evidenceIds].map((id) => id.toLowerCase()))].map((id) => citable.get(id)!).filter(Boolean);
      if (!rows.length) { drop(flag, "no_valid_evidence"); continue; }
      const unsupported = tokens.filter((t) => !rows.some((r) => itemHasNumber(`${r.label} ${r.text}`, t)));
      if (!unsupported.length) { drop(flag, "number_supported"); continue; }
      // Trim only a mis-citation (the sentence cites a row that lacks its number);
      // a figure with no citation of its own is marked unverified instead.
      action = ownIds.length ? "trim" : "mark";
      if (action === "mark" && /\[(?:unevidenced|uncited)\]/i.test(unit)) { drop(flag, "already_marked"); continue; }
    }

    const key = `${section.id}\u0000${unit}`;
    if (seen.has(key)) { drop(flag, "duplicate"); continue; }
    if ((perSection.get(section.id) ?? 0) >= maxPerSection) { drop(flag, "section_cap"); continue; }
    if (accepted.length >= maxFlags) { drop(flag, "total_cap"); continue; }
    seen.add(key);
    perSection.set(section.id, (perSection.get(section.id) ?? 0) + 1);
    accepted.push({ sectionId: section.id, kind: flag.kind, quote, unit, action, evidenceIds });
  }
  return { accepted, dropped };
}

// ── Application (mark / trim only) ──────────────────────────────────────────

const TERMINAL_RE = /([.!?]+["’”)\]]*)((?:\s*\[(?:ev|uncited)[^\]\n]*\])*)$/;

/** `unit` with the unverified marker before its terminal punctuation. */
export function markUnit(unit: string): string {
  if (/\[(?:unevidenced|uncited)\]/i.test(unit)) return unit;
  const m = unit.match(TERMINAL_RE);
  if (!m) return `${unit} ${REVIEW_MARKER}`;
  const at = unit.length - m[0].length;
  return `${unit.slice(0, at)} ${REVIEW_MARKER}${m[1]}${m[2]}`;
}

/**
 * Apply validated flags to ONE text. A unit that is no longer present (an
 * earlier flag changed it) is skipped. Trimming removes the sentence; a line
 * left empty (or a bare list marker) is removed.
 */
export function applyFlagsToText(text: string, flags: readonly ValidatedFlag[]): { text: string; marked: number; trimmed: number } {
  let out = text;
  let marked = 0;
  let trimmed = 0;
  for (const f of flags) {
    const at = out.indexOf(f.unit);
    if (at < 0) continue;
    if (f.action === "mark") {
      const next = markUnit(f.unit);
      if (next === f.unit) continue;
      out = out.slice(0, at) + next + out.slice(at + f.unit.length);
      marked += 1;
    } else {
      out = out.slice(0, at) + out.slice(at + f.unit.length);
      trimmed += 1;
    }
  }
  if (trimmed) {
    out = out
      .split("\n")
      .map((l) => l.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+$/, ""))
      .filter((l, i, all) => !/^\s*(?:[-*•]|\d+[.)])\s*$/.test(l) && !(l.trim() === "" && all[i - 1]?.trim() === ""))
      .join("\n")
      .trim();
  }
  return { text: out, marked, trimmed };
}

// ── The call ─────────────────────────────────────────────────────────────────

/** Transport: one DeepInfra call to the reviewer model, bounded by `timeoutMs`. */
export type ReviewerCall = (system: string, user: string, maxTokens: number, opts: { timeoutMs: number; model: string }) => Promise<AICallerResult>;

export const REVIEWER_SYSTEM_PROMPT = `You are an independent fact-checking reviewer for a startup due-diligence report written by other AI models.
You NEVER rewrite text. You only point at problems; code decides what to do with them.

Return ONLY a JSON object: {"flags":[{"sectionId":"…","quote":"…","kind":"uncited|contradiction|number_mismatch","evidenceIds":["…"]}]}

Kinds:
- "uncited": a material factual claim (a figure, a named customer or partner, a market size, a result) with no [ev:<id>] citation and no "unverified"/estimate wording.
- "contradiction": a claim that an evidence row listed below contradicts. List the row ids in evidenceIds.
- "number_mismatch": a number in the text that differs from the number in the evidence row it cites. List the row ids in evidenceIds.

Rules:
- "quote" MUST be copied character-for-character from ONE sentence or bullet of that section (12–300 characters). Do not paraphrase, fix typos or join sentences.
- Use only section ids and evidence ids that appear below.
- Opinions, recommendations, next steps and clearly hedged estimates are not flags.
- At most ${REVIEWER_MAX_FLAGS} flags, most material first. If nothing is wrong return {"flags":[]}.`;

function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

export function buildReviewerInput(sections: readonly ReviewSection[]): ReviewerInput {
  const out: ReviewerInput = { sections: [], evidence: [] };
  let chars = 0;
  const evidenceSeen = new Set<string>();
  let evidenceChars = 0;
  for (const s of sections) {
    if (!s.content.trim()) continue;
    const content = clip(s.content, SECTION_PROMPT_CHARS);
    if (chars + content.length > SECTIONS_PROMPT_CHARS) break;
    chars += content.length;
    out.sections.push({ id: s.id, title: s.title, content, allowedEvidenceIds: [...(s.allowedEvidenceIds ?? [])] });
    for (const item of s.citable ?? []) {
      const id = item.id.toLowerCase();
      if (evidenceSeen.has(id)) continue;
      const text = clip(item.text.replace(/\s+/g, " ").trim(), EVIDENCE_ITEM_CHARS);
      if (evidenceChars + text.length > EVIDENCE_PROMPT_CHARS) continue;
      evidenceSeen.add(id);
      evidenceChars += text.length;
      out.evidence.push({ id: item.id, label: clip(item.label, 80), text });
    }
  }
  return out;
}

export function renderReviewerUser(input: ReviewerInput): string {
  const sections = input.sections
    .map((s) => `### SECTION ${s.id} — ${s.title}\nCitable ids: ${s.allowedEvidenceIds.slice(0, 60).join(", ") || "(none)"}\n${s.content}`)
    .join("\n\n");
  const evidence = input.evidence.map((e) => `[${e.id}] ${e.label}: ${e.text}`).join("\n");
  return `EVIDENCE ROWS\n${evidence || "(none)"}\n\nREPORT SECTIONS\n${sections}\n\nReturn the JSON object now.`;
}

/**
 * The production transport: DeepInfra only, pinned to the reviewer model
 * (`deepinfraModels`), report policy — so the spend cap, the ledger and the
 * DeepInfra-only guard apply exactly as for every other report call.
 */
export function deepInfraReviewerCall(opts: { agentId: string; userId?: string | null; runStrikes?: RunStrikeSink; beforeCall?: () => Promise<void> | void }): ReviewerCall {
  return async (system, user, maxTokens, { timeoutMs, model }) => {
    await opts.beforeCall?.();
    const { callAI } = await import("@/lib/ai-client");
    const r = await callAI({
      policy: "blockid-report-v1",
      system,
      user,
      maxTokens,
      timeoutMs,
      budgetMs: timeoutMs,
      agentId: opts.agentId,
      ...(opts.userId ? { userId: opts.userId } : {}),
      taskClass: "classify",
      deepinfraModels: [model],
      ...(opts.runStrikes ? { runStrikes: opts.runStrikes } : {}),
    });
    return { text: r.text, costUsd: r.cost_usd, provider: r.via ?? r.provider, model: r.model, tokensIn: r.usage?.input_tokens, tokensOut: r.usage?.output_tokens };
  };
}

// ── Concurrency + circuit breaker (market-research-providers.ts CLI pattern) ──

let running = 0;
let consecutiveFailures = 0;
let downUntil = 0;

/** Test hook. */
export function resetReportReviewerState(): void {
  running = 0;
  consecutiveFailures = 0;
  downUntil = 0;
}

export type ReviewSkipReason = "disabled" | "no_transport" | "no_sections" | "no_window" | "busy" | "circuit_open" | "budget";

export interface ReviewOutcome {
  ran: boolean;
  skipped?: ReviewSkipReason;
  /** Why a run that started produced nothing (timeout / model_error / schema_fail). */
  failure?: string;
  accepted: ValidatedFlag[];
  dropped: number;
  marked: number;
  trimmed: number;
  /** `provider:model` that answered (or was attempted). */
  servedBy?: string;
  costUsd?: number;
  runId?: string;
  findings: string[];
}

export interface ReviewOptions {
  /** Wall clock left on the run (ms); the reviewer never outlives it. */
  remainingMs?: number;
  /** Takes one slot of the run's call budget; false → skip. */
  acquire?: () => boolean;
  /** Sees the transport result (cost meter). */
  onResult?: (r: AICallerResult) => void;
  businessId?: string | null;
  userId?: string | null;
  /** Injectable for tests. */
  structured?: typeof callStructured;
  now?: () => number;
}

class ReviewerTimeoutError extends Error {
  constructor(ms: number) {
    super(`reviewer timeout after ${ms} ms`);
  }
}

/**
 * Run the reviewer over `sections`. Never throws; on any failure returns
 * `accepted: []` so the caller keeps the existing audit untouched.
 */
export async function reviewSections(sections: readonly ReviewSection[], call: ReviewerCall | null | undefined, opts: ReviewOptions = {}): Promise<ReviewOutcome> {
  const empty = (extra: Partial<ReviewOutcome>): ReviewOutcome => ({ ran: false, accepted: [], dropped: 0, marked: 0, trimmed: 0, findings: [], ...extra });
  const now = opts.now ?? Date.now;
  if (!reviewerEnabled()) return empty({ skipped: "disabled" });
  if (!call) return empty({ skipped: "no_transport" });
  const input = buildReviewerInput(sections);
  if (!input.sections.length) return empty({ skipped: "no_sections" });
  const cap = envMs("REPORT_REVIEWER_TIMEOUT_MS", REVIEWER_TIMEOUT_MS_DEFAULT);
  const window = typeof opts.remainingMs === "number" ? opts.remainingMs - REVIEWER_DEADLINE_MARGIN_MS : cap;
  const timeoutMs = Math.min(cap, window);
  if (timeoutMs < REVIEWER_MIN_WINDOW_MS) return empty({ skipped: "no_window" });
  if (now() < downUntil) return empty({ skipped: "circuit_open" });
  if (running >= REVIEWER_MAX_CONCURRENT) return empty({ skipped: "busy" });
  if (opts.acquire && !opts.acquire()) return empty({ skipped: "budget" });

  running += 1;
  const startedAt = now();
  let calls = 0;
  let last: AICallerResult | null = null;
  const transport: StructuredModelCaller = async (req) => {
    calls += 1;
    // One call only: the repair pass would double a ~19 tok/s model's latency.
    if (calls > 1) return { ok: false, status: "rejected", reason: "reviewer: no repair pass", provider: "deepinfra", model: REPORT_REVIEWER_MODEL };
    const left = timeoutMs - (now() - startedAt);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const user = req.messages.map((m) => m.content).join("\n\n");
      const r = await Promise.race([
        call(req.system, user, REVIEWER_MAX_TOKENS, { timeoutMs: left, model: REPORT_REVIEWER_MODEL }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ReviewerTimeoutError(timeoutMs)), Math.max(1, left));
        }),
      ]);
      last = r;
      try { opts.onResult?.(r); } catch { /* telemetry never fails the call */ }
      return {
        ok: true,
        text: r.text,
        provider: r.provider ?? "deepinfra",
        model: r.model ?? REPORT_REVIEWER_MODEL,
        ...(typeof r.costUsd === "number" ? { costUsd: r.costUsd } : {}),
        ...(typeof r.tokensIn === "number" ? { tokensIn: r.tokensIn } : {}),
        ...(typeof r.tokensOut === "number" ? { tokensOut: r.tokensOut } : {}),
      };
    } catch (err) {
      return { ok: false, status: "model_error", reason: err instanceof Error ? err.message : String(err), provider: "deepinfra", model: REPORT_REVIEWER_MODEL };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  try {
    const structured = await (opts.structured ?? callStructured)({
      promptVersionId: "report-reviewer@g37-v1",
      agent: "report-reviewer",
      model: REPORT_REVIEWER_MODEL,
      inputSchema: ReviewerInputSchema,
      outputSchema: ReviewerPayload,
      input,
      systemPrompt: REVIEWER_SYSTEM_PROMPT,
      renderUser: renderReviewerUser,
      businessId: opts.businessId ?? null,
      userId: opts.userId ?? null,
      purpose: "customer_report_review",
      evidenceIds: input.evidence.map((e) => e.id),
      modelCaller: transport,
    });
    const answered = last as AICallerResult | null;
    const servedBy = answered ? `${answered.provider ?? "deepinfra"}:${answered.model ?? REPORT_REVIEWER_MODEL}` : `deepinfra:${REPORT_REVIEWER_MODEL}`;
    const base = { ran: true, servedBy, runId: structured.runId, ...(typeof answered?.costUsd === "number" ? { costUsd: answered.costUsd } : {}) };
    if (!structured.ok) {
      consecutiveFailures += 1;
      if (consecutiveFailures >= REVIEWER_FAILURES_TO_OPEN) downUntil = now() + REVIEWER_COOLDOWN_MS;
      return { ...empty({}), ...base, failure: structured.reason };
    }
    consecutiveFailures = 0;
    const { accepted, dropped } = validateReviewFlags(structured.data.flags, sections);
    const findings = accepted.map((f) => `[${f.sectionId}] reviewer ${f.kind} (${f.action === "trim" ? "trimmed" : "marked unverified"}): ${clip(f.unit, 160)}`);
    return { ...base, accepted, dropped: dropped.length, marked: 0, trimmed: 0, findings };
  } catch (err) {
    consecutiveFailures += 1;
    if (consecutiveFailures >= REVIEWER_FAILURES_TO_OPEN) downUntil = now() + REVIEWER_COOLDOWN_MS;
    return { ...empty({}), ran: true, failure: err instanceof Error ? err.message : String(err) };
  } finally {
    running -= 1;
  }
}

// ── Report context wiring ───────────────────────────────────────────────────

/** The audited sections re-read from the context (post-audit text). */
export function currentReviewSections(context: ReportContext, audited: readonly AuditableSection[]): ReviewSection[] {
  const out: ReviewSection[] = [];
  for (const s of audited) {
    let content: string | undefined;
    if (s.id === "executive") content = context.executiveSummary;
    else if (s.id.startsWith("dim:")) {
      const ch = context.dimensionChapters?.get(s.id.slice(4) as DimKey);
      if (ch) content = [ch.verdict, ...ch.strengths.map((x) => `- ${x}`), ...ch.gaps.map((x) => `- ${x}`)].join("\n");
    } else content = context.criterionResults.get(s.id as CriterionKey)?.content;
    if (content && content.trim()) out.push({ ...s, content });
  }
  return out;
}

/**
 * G37 F2-4 — the "never blank a field" rule. A trim may only stand when what
 * is left keeps at least TRIM_MIN_KEEP_SHARE of the original prose AND at
 * least TRIM_MIN_SENTENCES sentences; otherwise every flagged unit of that
 * field is MARKED unverified instead of removed (no field is ever emptied).
 */
export const TRIM_MIN_KEEP_SHARE = 0.4;
export const TRIM_MIN_SENTENCES = 2;

/** Sentences of prose in `text` (headings, table rows and comments are not prose). */
export function proseSentenceCount(text: string): number {
  let n = 0;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || t.startsWith("|") || t.startsWith("<!--")) continue;
    n += sentencesOf(line).length;
  }
  return n;
}

function proseLength(text: string): number {
  return text
    .split("\n")
    .filter((l) => {
      const t = l.trim();
      return t && !t.startsWith("#") && !t.startsWith("|") && !t.startsWith("<!--");
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim().length;
}

/** True when `after` (a trimmed `before`) is too thin to stand. */
export function trimLeavesTooLittle(before: string, after: string): boolean {
  if (!after.trim()) return true;
  const was = proseLength(before);
  if (was > 0 && proseLength(after) < TRIM_MIN_KEEP_SHARE * was) return true;
  return proseSentenceCount(after) < TRIM_MIN_SENTENCES;
}

const asMarks = (flags: readonly ValidatedFlag[]): ValidatedFlag[] => flags.map((f) => ({ ...f, action: "mark" as const }));

/** applyFlagsToText under the F2-4 rule: a too-deep trim becomes marks. */
export function applyFlagsGuarded(text: string, flags: readonly ValidatedFlag[]): { text: string; marked: number; trimmed: number } {
  const r = applyFlagsToText(text, flags);
  if (!r.trimmed || !trimLeavesTooLittle(text, r.text)) return r;
  return applyFlagsToText(text, asMarks(flags));
}

/** The same rule for a bullet list (strengths / gaps): the list is the field. */
function applyFlagsToList(list: string[], flags: readonly ValidatedFlag[]): { list: string[]; marked: number; trimmed: number } {
  const run = (fs: readonly ValidatedFlag[]) => {
    const out = [...list];
    let marked = 0;
    let trimmed = 0;
    for (const f of fs) {
      const i = out.findIndex((x) => x.includes(f.unit));
      if (i < 0) continue;
      const r = applyFlagsToText(out[i]!, [f]);
      marked += r.marked;
      trimmed += r.trimmed;
      if (r.text.trim()) out[i] = r.text;
      else out.splice(i, 1);
    }
    return { list: out, marked, trimmed };
  };
  const r = run(flags);
  if (!r.trimmed || !trimLeavesTooLittle(list.join("\n"), r.list.join("\n"))) return r;
  return run(asMarks(flags));
}

/**
 * Apply accepted flags to the context's text in place. G37 F2-4: every field
 * (executive summary, criterion text, chapter verdict, strengths / gaps list)
 * follows the verdict's rule — a trim that would leave < 40 % of the field or
 * < 2 sentences marks the flagged sentences unverified instead; no field is
 * ever trimmed to nothing.
 */
export function applyReviewToContext(context: ReportContext, accepted: readonly ValidatedFlag[]): { marked: number; trimmed: number } {
  let marked = 0;
  let trimmed = 0;
  const bySection = new Map<string, ValidatedFlag[]>();
  for (const f of accepted) bySection.set(f.sectionId, [...(bySection.get(f.sectionId) ?? []), f]);
  const tally = (r: { marked: number; trimmed: number }) => {
    marked += r.marked;
    trimmed += r.trimmed;
  };
  bySection.forEach((flags, id) => {
    if (id === "executive") {
      const r = applyFlagsGuarded(context.executiveSummary ?? "", flags);
      tally(r);
      context.executiveSummary = r.text;
      return;
    }
    if (id.startsWith("dim:")) {
      const ch = context.dimensionChapters?.get(id.slice(4) as DimKey);
      if (!ch) return;
      // Route each flag to the field that holds its unit (verdict first).
      const verdictFlags: ValidatedFlag[] = [];
      const listFlags: Record<"strengths" | "gaps", ValidatedFlag[]> = { strengths: [], gaps: [] };
      for (const f of flags) {
        if (ch.verdict.includes(f.unit)) verdictFlags.push(f);
        else if (ch.strengths.some((x) => x.includes(f.unit))) listFlags.strengths.push(f);
        else if (ch.gaps.some((x) => x.includes(f.unit))) listFlags.gaps.push(f);
      }
      if (verdictFlags.length) {
        const r = applyFlagsGuarded(ch.verdict, verdictFlags);
        tally(r);
        ch.verdict = r.text;
      }
      for (const key of ["strengths", "gaps"] as const) {
        if (!listFlags[key].length) continue;
        const r = applyFlagsToList(ch[key], listFlags[key]);
        tally(r);
        ch[key].splice(0, ch[key].length, ...r.list);
      }
      return;
    }
    const result = context.criterionResults.get(id as CriterionKey);
    if (!result) return;
    const r = applyFlagsGuarded(result.content, flags);
    tally(r);
    result.content = r.text;
  });
  return { marked, trimmed };
}

/** Orchestrator entry: review the post-audit report, apply mark/trim, return the outcome (never throws). */
export async function reviewReport(context: ReportContext, audited: readonly AuditableSection[], call: ReviewerCall | null | undefined, opts: ReviewOptions = {}): Promise<ReviewOutcome> {
  try {
    const outcome = await reviewSections(currentReviewSections(context, audited), call, {
      businessId: context.accountId ?? null,
      userId: context.userId ?? null,
      ...opts,
    });
    if (!outcome.accepted.length) return outcome;
    const applied = applyReviewToContext(context, outcome.accepted);
    return { ...outcome, ...applied };
  } catch (err) {
    return { ran: false, accepted: [], dropped: 0, marked: 0, trimmed: 0, findings: [], failure: err instanceof Error ? err.message : String(err) };
  }
}

