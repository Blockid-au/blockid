// G33-T16h — the DeepInfra models the US$0.50 report budget admits (priced in
// lib/ai/report-attempt-budget.ts). A scoped report ladder may only contain
// these: 24/09 canary on 91a1f88b2 — the synthesis ladder fell through to
// moonshotai/Kimi-K2.6, the budget refused it ("report price or request not
// admitted") and both CEO summaries failed. report-attempt-budget.test.ts pins
// this list to the price table so the two cannot drift.
//
// G37 D34 (founder 12/12/2026, weekly eval 12/12): three more rungs, each for
// one job — GLM-5.3-Flash writes the CEO synthesis (quality 0.983, grounding
// 0.95, p95 3.1 s), Llama-3.3-70B-Turbo is the cross-family reviewer / judge
// (quality 1.0; different family from the DeepSeek / GLM writers), and
// DeepSeek-V4-Flash-0731 does report-scoped extraction / classify (quality 1.0,
// weak on cited chapters — never a chapter rung). Kimi-K2.6 stays OUT (16/11
// proposal rejected: US$0.75/3.50 per 1M for no measured gain).
export const REPORT_ADMITTED_MODELS: ReadonlySet<string> = new Set([
  "deepseek-ai/DeepSeek-V3.2",
  "Qwen/Qwen3-235B-A22B-Instruct-2507",
  "deepseek-ai/DeepSeek-V4-Flash",
  "Qwen/Qwen3-VL-235B-A22B-Instruct",
  "zai-org/GLM-5.3-Flash",
  "meta-llama/Llama-3.3-70B-Instruct-Turbo",
  "deepseek-ai/DeepSeek-V4-Flash-0731",
  // G40 (founder 24/12/2026 "best-fit DeepInfra models, lowest cost, full
  // quality"): chapter + synthesis primary, see DEEPINFRA_MODELS_BY_CLASS.
  "tencent/Hy4-flash",
]);

/** G37 D34: the one report-scoped job each new rung is admitted for. */
export const REPORT_SYNTHESIS_PRIMARY = "tencent/Hy4-flash";
export const REPORT_REVIEWER_MODEL = "meta-llama/Llama-3.3-70B-Instruct-Turbo";
export const REPORT_EXTRACTION_MODEL = "deepseek-ai/DeepSeek-V4-Flash-0731";
