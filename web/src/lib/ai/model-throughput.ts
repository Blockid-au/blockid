// G33-T05 — measured model speed, so a ladder only starts a model that can finish.
//
// 24/09/2026 live probe (1 500 output tokens, streamed, report scope):
//   DeepSeek-V3.2                  first token 0.7 s · 13 tok/s
//   Qwen3-235B-A22B-Instruct-2507  first token 12.5 s · 19 tok/s
//   DeepSeek-V4-Flash              first token 0.4 s · 32 tok/s
// The ladder order (quality first) was measured when V3.2 wrote a chapter in
// 20 s. At 13 tok/s a 2 600-token criterion call needs ~200 s, so a run whose
// W4 reserve is 120 s must start the chapter on a faster rung or lose it.
//
// Every streamed completion updates an exponentially weighted average (per
// process); the priors above only seed a fresh process. Pure and synchronous.

export interface ModelSpeed {
  firstTokenMs: number;
  tokensPerSecond: number;
  samples: number;
}

const ALPHA = 0.3;
const MIN_TPS = 1;
/**
 * G33-T16b: a model "fits" only with headroom — 24/09 canary: V3.2 was picked for
 * the CEO summary on an optimistic average and timed out at the 90 s reserve.
 */
export const FIT_SAFETY_FACTOR = 1.5;

// G37 (12/12/2026) probe, 900 streamed output tokens, one stream each, off-peak:
//   DeepSeek-V3.2 31 tok/s · GLM-5.3-Flash 120 · DeepSeek-V4-Flash 181 ·
//   Llama-3.3-70B-Turbo 19. The V3.2 prior was the 24/09 figure under load
//   (13 tok/s); because a scoped report call never STARTED V3.2 when that
//   prior said it could not finish, the EWMA never re-learned it and V4-Flash
//   kept writing 12–22 of 22 sections. Both priors now sit between the loaded
//   (24/09) and the idle (12/12) figure; the V4-Flash prior sizes the fallback
//   window kept back behind V3.2. Real samples take over after one call.
export const MODEL_SPEED_PRIORS: Readonly<Record<string, Omit<ModelSpeed, "samples">>> = Object.freeze({
  "deepseek-ai/DeepSeek-V3.2": { firstTokenMs: 700, tokensPerSecond: 22 },
  "Qwen/Qwen3-235B-A22B-Instruct-2507": { firstTokenMs: 12_500, tokensPerSecond: 19 },
  "deepseek-ai/DeepSeek-V4-Flash": { firstTokenMs: 400, tokensPerSecond: 60 },
  "deepseek-ai/DeepSeek-V4-Flash-0731": { firstTokenMs: 400, tokensPerSecond: 60 },
  "zai-org/GLM-5.3-Flash": { firstTokenMs: 700, tokensPerSecond: 90 },
  // G40 probe 24/12/2026: 114–121 tok/s with 12 concurrent streams.
  "tencent/Hy4-flash": { firstTokenMs: 500, tokensPerSecond: 90 },
  "meta-llama/Llama-3.3-70B-Instruct-Turbo": { firstTokenMs: 1_100, tokensPerSecond: 18 },
});

const speeds = new Map<string, ModelSpeed>();

/**
 * G33-T16i: calls currently streaming per model (this process). 24/09 canary:
 * eight W4 chapters all went to DeepSeek-V4-Flash (the fastest estimate); with
 * 7–9 in flight it slowed from ~32 to ~13 tok/s and 2–3 chapters overran. Each
 * call in flight stretches that model's estimate by LOAD_FACTOR, so parallel
 * work spreads across the admitted rungs instead of piling onto one.
 */
export const LOAD_FACTOR = 0.15;
const inFlight = new Map<string, number>();
export function beginModelCall(model: string): () => void {
  inFlight.set(model, (inFlight.get(model) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    inFlight.set(model, Math.max(0, (inFlight.get(model) ?? 1) - 1));
  };
}
export function modelInFlight(model: string): number {
  return inFlight.get(model) ?? 0;
}

export function _resetModelSpeeds(): void {
  speeds.clear();
  inFlight.clear();
}

/** Test seam: pin a model's current speed (samples 0 = behaves like a prior). */
export function _setModelSpeedForTests(model: string, speed: Omit<ModelSpeed, "samples"> & { samples?: number }): void {
  speeds.set(model, { firstTokenMs: speed.firstTokenMs, tokensPerSecond: speed.tokensPerSecond, samples: speed.samples ?? 0 });
}

export function modelSpeed(model: string): ModelSpeed | null {
  const seen = speeds.get(model);
  if (seen) return seen;
  const prior = MODEL_SPEED_PRIORS[model];
  return prior ? { ...prior, samples: 0 } : null;
}

/** Record one finished stream. Ignores samples too small to measure speed. */
export function recordModelSpeed(model: string, sample: { firstTokenMs: number | null | undefined; totalMs: number; outputTokens: number }): void {
  const first = sample.firstTokenMs;
  if (typeof first !== "number" || !Number.isFinite(first) || first < 0) return;
  const genMs = sample.totalMs - first;
  if (!(sample.outputTokens >= 50) || !(genMs > 0)) return;
  const tps = Math.max(MIN_TPS, sample.outputTokens / (genMs / 1000));
  const prev = modelSpeed(model);
  if (!prev) {
    speeds.set(model, { firstTokenMs: first, tokensPerSecond: tps, samples: 1 });
    return;
  }
  speeds.set(model, {
    firstTokenMs: Math.round(prev.firstTokenMs + ALPHA * (first - prev.firstTokenMs)),
    tokensPerSecond: prev.tokensPerSecond + ALPHA * (tps - prev.tokensPerSecond),
    samples: prev.samples + 1,
  });
}

/** Expected wall clock for `outputTokens` on `model`; null when the model has no prior or sample. */
export function estimateCompletionMs(model: string, outputTokens: number): number | null {
  const s = modelSpeed(model);
  if (!s) return null;
  const load = 1 + LOAD_FACTOR * modelInFlight(model);
  return Math.round(s.firstTokenMs + (Math.max(0, outputTokens) / Math.max(MIN_TPS, s.tokensPerSecond)) * 1000 * load);
}

/**
 * Stable re-order: models KNOWN (prior or sample) to finish `outputTokens` within
 * `remainingMs` (with FIT_SAFETY_FACTOR headroom) move ahead, in their (quality)
 * order; every other model follows in its original order.
 *
 * G33-T16d: when no known model fits, the fastest known model goes first
 * (ascending estimate), then any unmeasured model — the 24/09 canary sent the CEO
 * summary to the slowest rung (V3.2, ~9 tok/s) because "nothing fits" kept the
 * quality order, and it timed out in both runs.
 */
export function orderModelsBySpeed(models: readonly string[], outputTokens: number, remainingMs: number | null | undefined): string[] {
  if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs)) return [...models];
  const estimates = new Map(models.map((m) => [m, estimateCompletionMs(m, outputTokens)] as const));
  const fits = models.filter((m) => {
    const est = estimates.get(m);
    return est != null && est * FIT_SAFETY_FACTOR <= remainingMs;
  });
  if (fits.length > 0) return [...fits, ...models.filter((m) => !fits.includes(m))];
  const known = models.filter((m) => estimates.get(m) != null).sort((a, b) => estimates.get(a)! - estimates.get(b)!);
  return [...known, ...models.filter((m) => estimates.get(m) == null)];
}

/**
 * G33-T16c: a stream that failed (idle / total timeout, dropped connection)
 * after producing tokens is still a speed sample — learning only from successes
 * kept DeepSeek-V3.2 looking fast enough for a 130 s summary window it could not
 * finish (24/09 canary). ~4 characters per token; tiny partials are ignored by
 * `recordModelSpeed`'s 50-token floor. Nothing is recorded without a first token.
 */
export function recordPartialStreamSpeed(model: string, transport: { firstTokenMs?: number | null; elapsedMs: number; outputChars?: number }): void {
  if (typeof transport.firstTokenMs !== "number" || !(transport.outputChars && transport.outputChars > 0)) return;
  recordModelSpeed(model, { firstTokenMs: transport.firstTokenMs, totalMs: transport.elapsedMs, outputTokens: Math.round(transport.outputChars / 4) });
}

// ── G37 D34: quality-first plan for cited report calls ─────────────────────
//
// `orderModelsBySpeed` sizes every rung against the call's max_tokens with a
// 1.5× safety factor. A criterion call asks for 3 400 tokens, so DeepSeek-V3.2
// (the grounding primary: live groundedShare 0.85 vs 0.65 for V4-Flash) never
// "fit" and V4-Flash wrote most of the report pre-emptively. For the report
// class the primary now keeps first place whenever it can finish the EXPECTED
// output (a structured reply rarely fills its cap) and still leave a fallback
// window; its attempt is capped at `primaryBudgetMs` so a fallback rung gets
// that window when the primary fails or stalls. Only when the primary cannot
// finish even its expected output does the call fall back to speed order.

/** Share of max_tokens a structured report reply is expected to use. */
export const EXPECTED_OUTPUT_FRACTION = 0.6;
/** Floor of the wall clock kept back for a fallback rung after the primary. */
export const MIN_FALLBACK_WINDOW_MS = 20_000;

export function expectedOutputTokens(maxTokens: number): number {
  const cap = Math.max(1, Math.floor(maxTokens));
  return Math.min(cap, Math.max(600, Math.round(cap * EXPECTED_OUTPUT_FRACTION)));
}

export interface QualityFirstPlan {
  /** Rung order for the call. */
  order: string[];
  /** True when the first rung of the configured ladder kept first place. */
  primaryHeld: boolean;
  /** Wall-clock cap for the primary attempt (the rest is the fallback window); null = no cap. */
  primaryBudgetMs: number | null;
}

export function planQualityFirst(models: readonly string[], maxTokens: number, remainingMs: number | null | undefined): QualityFirstPlan {
  if (models.length === 0) return { order: [], primaryHeld: false, primaryBudgetMs: null };
  if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs)) return { order: [...models], primaryHeld: true, primaryBudgetMs: null };
  const [primary, ...rest] = models;
  const expected = expectedOutputTokens(maxTokens);
  let reserve = 0;
  if (rest.length > 0) {
    const known = rest.map((m) => estimateCompletionMs(m, expected)).filter((n): n is number => n != null);
    const fastest = known.length ? Math.min(...known) * FIT_SAFETY_FACTOR : MIN_FALLBACK_WINDOW_MS;
    reserve = Math.min(Math.max(MIN_FALLBACK_WINDOW_MS, Math.round(fastest)), Math.floor(remainingMs / 2));
  }
  const primaryBudget = Math.max(0, Math.floor(remainingMs - reserve));
  const est = estimateCompletionMs(primary, expected);
  if (est == null || est <= primaryBudget) {
    return { order: [primary, ...orderModelsBySpeed(rest, expected, reserve)], primaryHeld: true, primaryBudgetMs: rest.length > 0 ? primaryBudget : null };
  }
  return { order: orderModelsBySpeed(models, maxTokens, remainingMs), primaryHeld: false, primaryBudgetMs: null };
}
