import { beforeEach, describe, expect, it } from "vitest";
import { _resetModelSpeeds, _setModelSpeedForTests, beginModelCall, estimateCompletionMs, expectedOutputTokens, MIN_FALLBACK_WINDOW_MS, MODEL_SPEED_PRIORS, modelInFlight, modelSpeed, orderModelsBySpeed, planQualityFirst, recordModelSpeed, recordPartialStreamSpeed } from "./model-throughput";

const V32 = "deepseek-ai/DeepSeek-V3.2";
const QWEN = "Qwen/Qwen3-235B-A22B-Instruct-2507";
const FLASH = "deepseek-ai/DeepSeek-V4-Flash";
const LADDER = [V32, QWEN, FLASH];

beforeEach(() => _resetModelSpeeds());

describe("model throughput (G33-T05)", () => {
  // These cases pin the 24/09 loaded speeds (V3.2 13, V4-Flash 32 tok/s); G37 raised both priors.
  beforeEach(() => {
    _setModelSpeedForTests(V32, { firstTokenMs: 700, tokensPerSecond: 13 });
    _setModelSpeedForTests(FLASH, { firstTokenMs: 400, tokensPerSecond: 32 });
  });

  it("estimates from the 24/09 priors: a 2 600-token call needs ~200 s on V3.2, ~82 s on Flash", () => {
    expect(Math.round(estimateCompletionMs(V32, 2600)! / 1000)).toBe(201);
    expect(Math.round(estimateCompletionMs(FLASH, 2600)! / 1000)).toBe(82);
    expect(estimateCompletionMs("unknown/model", 2600)).toBeNull();
  });

  it("keeps quality order when everything fits, and moves slow models behind when the window is short", () => {
    expect(orderModelsBySpeed(LADDER, 1000, 300_000)).toEqual(LADDER);
    // W4 window of 160 s for a 3 200-token chapter: only Flash (≈100 s × 1.5 safety) fits.
    expect(orderModelsBySpeed(LADDER, 3200, 160_000)).toEqual([FLASH, V32, QWEN]);
    // G33-T16d: nothing fits with headroom (120 s) → fastest first (24/09: V3.2 took the summary and timed out).
    expect(orderModelsBySpeed(LADDER, 3200, 120_000)).toEqual([FLASH, QWEN, V32]);
    // No deadline → unchanged.
    expect(orderModelsBySpeed(LADDER, 3200, undefined)).toEqual(LADDER);
    // Nothing known fits → fastest known first; an unmeasured model never jumps ahead of measured ones.
    expect(orderModelsBySpeed([V32, "x/new", FLASH], 4096, 60_000)).toEqual([FLASH, V32, "x/new"]);
    expect(orderModelsBySpeed([V32, "x/new", FLASH], 3200, 160_000)).toEqual([FLASH, V32, "x/new"]);
  });

  it("learns from streamed samples (EWMA) and ignores samples too small to measure", () => {
    recordModelSpeed(V32, { firstTokenMs: 500, totalMs: 500 + 10_000, outputTokens: 1300 }); // 130 tok/s — a fast day
    const s = modelSpeed(V32)!;
    expect(s.samples).toBe(1);
    expect(s.tokensPerSecond).toBeCloseTo(13 + 0.3 * (130 - 13), 5);
    // ≈48 tok/s now: a 3 200-token chapter (~67 s × 1.5) fits a 160 s window again → quality first.
    expect(orderModelsBySpeed(LADDER, 3200, 160_000)[0]).toBe(V32);
    // A slow sample pulls it back down (13 → 48 → ~34 tok/s … a few slow runs demote it again).
    for (let i = 0; i < 6; i++) recordModelSpeed(V32, { firstTokenMs: 500, totalMs: 500 + 250_000, outputTokens: 2500 }); // 10 tok/s
    expect(orderModelsBySpeed(LADDER, 3200, 160_000)[0]).toBe(FLASH);
    recordModelSpeed(V32, { firstTokenMs: 500, totalMs: 900, outputTokens: 10 });
    recordModelSpeed(V32, { firstTokenMs: null, totalMs: 10_000, outputTokens: 1000 });
    expect(modelSpeed(V32)!.samples).toBe(7);
  });

  it("G33-T16c: a timed-out stream that produced tokens slows the estimate; no first token records nothing", () => {
    recordModelSpeed(V32, { firstTokenMs: 500, totalMs: 10_500, outputTokens: 1300 }); // one fast day → ~48 tok/s
    const before = modelSpeed(V32)!.tokensPerSecond;
    // 130 s window, 3 000 chars (~750 tokens) streamed before the total timeout → ~5.8 tok/s.
    recordPartialStreamSpeed(V32, { firstTokenMs: 1_000, elapsedMs: 130_000, outputChars: 3_000 });
    expect(modelSpeed(V32)!.tokensPerSecond).toBeLessThan(before);
    expect(modelSpeed(V32)!.samples).toBe(2);
    recordPartialStreamSpeed(V32, { firstTokenMs: null, elapsedMs: 45_000, outputChars: 0 });
    recordPartialStreamSpeed(V32, { firstTokenMs: 800, elapsedMs: 45_000, outputChars: 0 });
    expect(modelSpeed(V32)!.samples).toBe(2);
  });

  it("G33-T16i: calls in flight slow a model's estimate so parallel chapters spread across rungs", () => {
    const window = 150_000;
    // A 2 000-token chapter in a 150 s W4 window: V3.2 does not fit, Qwen and Flash do;
    // as calls land on one rung its estimate stretches and the next picks elsewhere.
    const firsts: string[] = [];
    const ends: Array<() => void> = [];
    for (let i = 0; i < 8; i++) {
      const pick = orderModelsBySpeed(LADDER, 2000, window)[0];
      firsts.push(pick);
      ends.push(beginModelCall(pick));
    }
    expect(new Set(firsts).size).toBeGreaterThan(1);
    expect(firsts.filter((m) => m === FLASH).length).toBeLessThan(8);
    ends.forEach((end) => end());
    expect(modelInFlight(FLASH)).toBe(0);
    const end = beginModelCall(FLASH);
    end();
    end(); // idempotent
    expect(modelInFlight(FLASH)).toBe(0);
  });
});

describe("G37 D34: quality-first plan for cited report calls", () => {
  const GLM = "zai-org/GLM-5.3-Flash";

  it("priors: V3.2 re-measured (12/12 probe 31 tok/s idle → 22 prior), GLM / Llama / 0731 seeded", () => {
    expect(MODEL_SPEED_PRIORS[V32].tokensPerSecond).toBe(22);
    expect(MODEL_SPEED_PRIORS[GLM].tokensPerSecond).toBeGreaterThan(MODEL_SPEED_PRIORS[V32].tokensPerSecond);
    expect(MODEL_SPEED_PRIORS["meta-llama/Llama-3.3-70B-Instruct-Turbo"]).toBeDefined();
    expect(MODEL_SPEED_PRIORS["deepseek-ai/DeepSeek-V4-Flash-0731"]).toBeDefined();
  });

  it("expected output = 60 % of the cap, at least 600 tokens, never above the cap", () => {
    expect(expectedOutputTokens(3400)).toBe(2040);
    expect(expectedOutputTokens(700)).toBe(600);
    expect(expectedOutputTokens(400)).toBe(400);
  });

  it("a 3 400-token criterion call in a 200 s window: V3.2 stays first (speed order would have sent it to V4-Flash), primary attempt capped so the fallback keeps a window", () => {
    expect(orderModelsBySpeed(LADDER, 3400, 200_000)[0]).toBe(FLASH); // the pre-G37 behaviour
    const plan = planQualityFirst(LADDER, 3400, 200_000);
    expect(plan.primaryHeld).toBe(true);
    expect(plan.order[0]).toBe(V32);
    // Fallback window ≈ Flash's 2 040 expected tokens × 1.5 ≈ 96 s; V3.2 gets the rest (~104 s ≥ its ~93 s estimate).
    expect(plan.primaryBudgetMs).toBeGreaterThan(100_000);
    expect(plan.primaryBudgetMs).toBeLessThan(200_000 - MIN_FALLBACK_WINDOW_MS);
    // Fallbacks: the fast rung first.
    expect(plan.order.slice(1)).toEqual([FLASH, QWEN]);
  });

  it("a W4 chapter (3 200 tokens) in a 120 s window keeps V3.2 when it can finish its expected output", () => {
    _setModelSpeedForTests(V32, { firstTokenMs: 600, tokensPerSecond: 31 });
    const plan = planQualityFirst(LADDER, 3200, 160_000);
    expect(plan).toMatchObject({ primaryHeld: true });
    expect(plan.order[0]).toBe(V32);
  });

  it("only when V3.2 cannot finish even its expected output does the call fall back to speed order (no cap)", () => {
    _setModelSpeedForTests(V32, { firstTokenMs: 700, tokensPerSecond: 9 }); // a loaded day
    const plan = planQualityFirst(LADDER, 3400, 120_000);
    expect(plan).toEqual({ order: orderModelsBySpeed(LADDER, 3400, 120_000), primaryHeld: false, primaryBudgetMs: null });
    expect(plan.order[0]).toBe(FLASH);
  });

  it("no deadline → configured order, no cap; single-rung ladder → no fallback reserve", () => {
    expect(planQualityFirst(LADDER, 3400, undefined)).toEqual({ order: LADDER, primaryHeld: true, primaryBudgetMs: null });
    expect(planQualityFirst([V32], 3400, 270_000)).toEqual({ order: [V32], primaryHeld: true, primaryBudgetMs: null });
    expect(planQualityFirst([], 3400, 270_000).order).toEqual([]);
  });

  it("parallel load on V3.2 eventually moves later calls to the fallback order", () => {
    const firsts: string[] = [];
    const ends: Array<() => void> = [];
    for (let i = 0; i < 12; i++) {
      const pick = planQualityFirst(LADDER, 3400, 200_000).order[0];
      firsts.push(pick);
      ends.push(beginModelCall(pick));
    }
    expect(firsts[0]).toBe(V32);
    expect(firsts.filter((m) => m === V32).length).toBeGreaterThan(1);
    expect(firsts.some((m) => m !== V32)).toBe(true);
    ends.forEach((end) => end());
  });
});
