import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(join(tmpdir(), "report-spend-"));
// Production has ~/.local/state; the ledger root itself is created (0700) by the module.
mkdirSync(join(home, ".local/state"), { recursive: true });
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: home }) };
});

import { createReportAttemptBudget, REPORT_POLICY_PINNED_PRICES, REPORT_PRICE_POLICY, REPORT_PRICE_POLICY_EXPIRES_AT } from "./report-attempt-budget";
import { reserveResearchAttempt, settleResearchAttempt } from "./research-attempt-budget";
import { REPORT_ADMITTED_MODELS } from "./report-admitted-models";

afterAll(() => vi.restoreAllMocks());

// W0: reserve() refuses everything once the price policy expires, so the suite
// must never depend on the real clock. Only Date is faked (and keeps advancing
// with real time) — the ledger lock wait and coordinator timeout still need
// real timers.
const BEFORE_EXPIRY = Date.parse("2026-10-20T00:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(BEFORE_EXPIRY);
});
afterEach(() => { vi.useRealTimers(); });

const FLASH = "deepseek-ai/DeepSeek-V4-Flash";
const payload = (n: number) => JSON.stringify({ model: FLASH, messages: [{ role: "user", content: "x".repeat(n) }] });
let scopeN = 0;
const scope = () => `blockid:analysis:test-${++scopeN}`;
function ledgerFor(): { entries: Array<Record<string, unknown>> } {
  const root = join(home, ".local/state/blockid-report-spend");
  const dir = readdirSync(root).map((d) => join(root, d)).sort().at(-1)!;
  return JSON.parse(readFileSync(join(dir, "ledger.json"), "utf8"));
}

describe("report attempt budget (G33-T06)", () => {
  it("reserves against the request's bytes, not the model's full context window", async () => {
    const budget = createReportAttemptBudget(scope());
    const body = payload(18_000);
    const permit = await reserveResearchAttempt(budget, FLASH, body, 2600);
    const bytes = Buffer.byteLength(body);
    expect(permit.maximumInputTokens).toBe(bytes);
    // 18 KB × $0.09/M + 2 600 × $0.18/M ≈ US$0.0021 (was 1 048 576 × $0.09/M ≈ US$0.094).
    expect(permit.maximumCostMicroUsd).toBeLessThan(3_000);
    await settleResearchAttempt(budget, permit, { prompt_tokens: 4_500, completion_tokens: 1_200 });
  });

  it("24/09 repro: eight timed-out attempts no longer exhaust the US$0.50 scope", async () => {
    const budget = createReportAttemptBudget(scope());
    for (let i = 0; i < 20; i++) {
      const permit = await reserveResearchAttempt(budget, FLASH, payload(18_000 + i), 2600);
      await settleResearchAttempt(budget, permit); // unknown outcome (timeout) → full hold retained
    }
    // The CEO summary still gets a reservation after 20 unknown attempts.
    const summary = await reserveResearchAttempt(budget, "deepseek-ai/DeepSeek-V3.2", payload(30_000), 3000);
    expect(summary.dispatchAllowed).toBe(true);
  });

  it("an in-flight attempt is never duplicated; a settled one may be re-dispatched under a new identity", async () => {
    const budget = createReportAttemptBudget(scope());
    const body = payload(1_000);
    const first = await reserveResearchAttempt(budget, FLASH, body, 500);
    await expect(reserveResearchAttempt(budget, FLASH, body, 500)).rejects.toThrow("reservation unavailable");
    await settleResearchAttempt(budget, first); // timed out → unknown, hold kept
    const retry = await reserveResearchAttempt(budget, FLASH, body, 500);
    expect(retry.attemptId).not.toBe(first.attemptId);
    expect(retry.retryOf).toBe(first.attemptId);
    await settleResearchAttempt(budget, retry, { prompt_tokens: 300, completion_tokens: 200 });
    const entries = ledgerFor().entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ state: "unknown" });
    expect(entries[1]).toMatchObject({ state: "reported_usage", retryOf: first.attemptId });
  });

  it("G33-T16f: twenty parallel reservations on one scope all get a permit (lock wait), and a refusal names its reason", async () => {
    const budget = createReportAttemptBudget(scope());
    const permits = await Promise.all(Array.from({ length: 20 }, (_, i) => reserveResearchAttempt(budget, FLASH, payload(5_000 + i), 1500)));
    expect(permits.every((p) => p.dispatchAllowed)).toBe(true);
    const body = payload(7_777);
    await reserveResearchAttempt(budget, FLASH, body, 500);
    await expect(reserveResearchAttempt(budget, FLASH, body, 500)).rejects.toThrow(/reservation unavailable \(report attempt replay denied\)/);
  });

  it("usage above the byte ceiling is not accepted as reported usage", async () => {
    const budget = createReportAttemptBudget(scope());
    const body = payload(100);
    const permit = await reserveResearchAttempt(budget, FLASH, body, 500);
    await expect(settleResearchAttempt(budget, permit, { prompt_tokens: Buffer.byteLength(body) + 1, completion_tokens: 10 })).rejects.toThrow("exceeds certified ceiling");
  });

  it("still enforces the US$0.50 cap", async () => {
    const budget = createReportAttemptBudget(scope());
    // Context-sized prompts (163 840-token ceiling on V3.2 ≈ US$0.043 each) left
    // unknown: eleven fit under US$0.50, the twelfth is refused.
    const V32 = "deepseek-ai/DeepSeek-V3.2";
    for (let i = 0; i < 11; i++) {
      const p = await reserveResearchAttempt(budget, V32, payload(200_000 + i), 1000);
      await settleResearchAttempt(budget, p);
    }
    await expect(reserveResearchAttempt(budget, V32, payload(200_100), 1000)).rejects.toThrow("reservation unavailable");
  });

  it("G33-T16f: a cap refusal logs ONE structured line — which budget, requested vs available — and the error carries the same detail", async () => {
    const budget = createReportAttemptBudget(scope());
    const V32 = "deepseek-ai/DeepSeek-V3.2";
    for (let i = 0; i < 11; i++) {
      const p = await reserveResearchAttempt(budget, V32, payload(200_000 + i), 1000);
      await settleResearchAttempt(budget, p);
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const err = await reserveResearchAttempt(budget, V32, payload(200_100), 1000).catch((e) => e);
      expect(err.detail).toMatchObject({ budget: "report_usd_cap", capMicroUsd: 500_000 });
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("ai.budget.refused"));
      expect(lines).toHaveLength(1);
      const line = JSON.parse(lines[0]);
      expect(line).toMatchObject({ event: "ai.budget.refused", budget: "report_usd_cap", model: V32, cap_micro_usd: 500_000, requested_output_tokens: 1000 });
      expect(line.requested_micro_usd).toBeGreaterThan(line.available_micro_usd);
      expect(line.held_micro_usd + line.available_micro_usd).toBe(500_000);
      expect(line.reason).toContain("US$0.50 limit reached");
      // Never the raw scope id or the prompt.
      expect(line.scope).toMatch(/^[a-f0-9]{12}$/);
      expect(lines[0]).not.toContain("blockid:analysis");
      expect(lines[0]).not.toContain("xxxx");
    } finally {
      warn.mockRestore();
    }
  });

  it("G33-T16h: every admitted report model is priced, and a non-admitted one is refused", async () => {
    const budget = createReportAttemptBudget(scope());
    for (const model of REPORT_ADMITTED_MODELS) {
      const p = await reserveResearchAttempt(budget, model, payload(1_000 + model.length), 100);
      expect(p.dispatchAllowed).toBe(true);
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(reserveResearchAttempt(budget, "moonshotai/Kimi-K2.6", payload(999), 100)).rejects.toThrow(/not admitted/);
      expect(JSON.parse(String(warn.mock.calls.at(-1)?.[0]))).toMatchObject({ event: "ai.budget.refused", budget: "report_price_admission", max_output_tokens: 16384, requested_output_tokens: 100 });
    } finally {
      warn.mockRestore();
    }
  });
});

describe("report price policy expiry (W0, founder 2026-10-20)", () => {
  const EXPIRY = Date.parse(REPORT_PRICE_POLICY_EXPIRES_AT);

  it("is extended to 2027-11-27 (founder 2026-11-27, G36: one year) without changing the ledger-pinned policy id", () => {
    expect(REPORT_PRICE_POLICY_EXPIRES_AT).toBe("2027-11-27T00:00:00Z");
    expect(REPORT_PRICE_POLICY).toBe("deepinfra-standard-2026-09-23");
  });

  it("admits a reservation on the old 23/10 cut-off and 1 ms before the new expiry", async () => {
    // Frozen clock: with shouldAdvanceTime a loaded host drifts past EXPIRY - 1 between the awaits.
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const t of [Date.parse("2026-10-23T00:00:00Z"), EXPIRY - 1]) {
      vi.setSystemTime(t);
      const budget = createReportAttemptBudget(scope());
      const permit = await reserveResearchAttempt(budget, FLASH, payload(500), 200);
      expect(permit.dispatchAllowed).toBe(true);
      expect(permit.pricePolicyId).toBe(REPORT_PRICE_POLICY);
      // The permit never outlives the price policy.
      expect(permit.expiresAt).toBeLessThanOrEqual(EXPIRY);
      await settleResearchAttempt(budget, permit, { prompt_tokens: 100, completion_tokens: 50 });
    }
  });

  it("refuses every reservation at and after the expiry instant", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const t of [EXPIRY, EXPIRY + 86_400_000]) {
        vi.setSystemTime(t);
        const budget = createReportAttemptBudget(scope());
        const err = await reserveResearchAttempt(budget, FLASH, payload(500), 200).catch((e) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err.message).toMatch(/price or request not admitted/);
        expect(err.detail).toMatchObject({ budget: "report_price_admission" });
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("G37 D34: GLM-5.3-Flash / Llama-3.3-70B-Turbo / V4-Flash-0731 are admitted at the 12/12 DeepInfra prices — policy id + expiry unchanged", async () => {
    expect(REPORT_PRICE_POLICY).toBe("deepinfra-standard-2026-09-23");
    expect(REPORT_PRICE_POLICY_EXPIRES_AT).toBe("2027-11-27T00:00:00Z");
    expect(REPORT_POLICY_PINNED_PRICES["zai-org/GLM-5.3-Flash"]).toEqual({ input: 150, output: 500, context: 1048576 });
    expect(REPORT_POLICY_PINNED_PRICES["meta-llama/Llama-3.3-70B-Instruct-Turbo"]).toEqual({ input: 100, output: 320, context: 131072 });
    expect(REPORT_POLICY_PINNED_PRICES["deepseek-ai/DeepSeek-V4-Flash-0731"]).toEqual({ input: 60, output: 180, context: 1048576 });
    expect(REPORT_POLICY_PINNED_PRICES["tencent/Hy4-flash"]).toEqual({ input: 70, output: 281, context: 1048576 }); // G40, 24/12
    // The four original rows are untouched (an in-flight ledger written before G37 must still validate).
    expect(REPORT_POLICY_PINNED_PRICES["deepseek-ai/DeepSeek-V3.2"]).toEqual({ input: 260, output: 380, context: 163840 });
    expect(REPORT_POLICY_PINNED_PRICES["deepseek-ai/DeepSeek-V4-Flash"]).toEqual({ input: 90, output: 180, context: 1048576 });
    expect([...REPORT_ADMITTED_MODELS].sort()).toEqual(Object.keys(REPORT_POLICY_PINNED_PRICES).sort());
    expect(REPORT_ADMITTED_MODELS.has("moonshotai/Kimi-K2.6")).toBe(false);

    // A ledger that already holds a pre-G37 entry keeps working and accepts the new rungs on the same scope.
    const id = scope();
    const budget = createReportAttemptBudget(id);
    const old = await reserveResearchAttempt(budget, FLASH, payload(4_000), 200);
    await settleResearchAttempt(budget, old, { prompt_tokens: 1_000, completion_tokens: 100 });
    const glm = await reserveResearchAttempt(budget, "zai-org/GLM-5.3-Flash", payload(4_001), 2_600);
    expect(glm.dispatchAllowed).toBe(true);
    // (4 001 + ~70 bytes) × 150 + 2 600 × 500, in micro-USD per 1k tokens → about US$0.0019.
    expect(glm.maximumCostMicroUsd).toBeGreaterThan(1_900);
    expect(glm.maximumCostMicroUsd).toBeLessThan(2_000);
    await settleResearchAttempt(budget, glm, { prompt_tokens: 900, completion_tokens: 700 });
    const dir = join(home, ".local/state/blockid-report-spend", createHash("sha256").update(id).digest("hex"));
    const entries = (JSON.parse(readFileSync(join(dir, "ledger.json"), "utf8")) as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries.map((e) => e.model)).toEqual([FLASH, "zai-org/GLM-5.3-Flash"]);
    expect(entries[1]).toMatchObject({ state: "reported_usage", held: Math.ceil((900 * 150 + 700 * 500) / 1000) });
  });
});
