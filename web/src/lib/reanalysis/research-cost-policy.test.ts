import { expect, it } from "vitest";
import { selectResearchModel, type ResearchModelCandidate, type ResearchPaidGrant } from "./research-cost-policy";
const now = Date.parse("2026-09-22T12:00:00Z"), observedAt = new Date(now).toISOString(), expiresAt = new Date(now + 60000).toISOString();
const task = { id: "competitor-research", capabilities: ["cited-research"], minimumQuality: .8, maximumTokens: 1000 };
const candidate = (id = "free1"): ResearchModelCandidate => ({ id, provider: "fixture", status: "healthy", observedAt, expiresAt, fit: { taskId: task.id, capabilities: task.capabilities, quality: .9, verified: true }, entitlement: { kind: "verified_free", verified: true, remainingRequests: 1, remainingTokens: 1000 } });
const paid = (): ResearchModelCandidate => ({ ...candidate("paid1"), entitlement: { ...candidate().entitlement, kind: "paid" } });
const grant = (): ResearchPaidGrant => ({ id: "owner-policy", taskId: task.id, modelId: "paid1", canSpend: true, observedAt, expiresAt, currency: "USD", budgetMicroUnits: 100, quote: { id: "quote", grantId: "owner-policy", taskId: task.id, modelId: "paid1", maximumTokens: 1000, costMicroUnits: 10, expiresAt } });
it("chooses suitable free model before paid, by quality; never permits execution", () => {
  expect(selectResearchModel(task, [paid(), candidate()], grant(), now)).toMatchObject({ ok: true, modelId: "free1", costMicroUnits: 0, executionAllowed: false });
  expect(selectResearchModel(task, [candidate(), { ...candidate("better"), fit: { ...candidate().fit, quality: 1 } }], undefined, now)).toMatchObject({ modelId: "better" });
});
it("fails closed rather than downgrade missing capability, quality, verification, quota, health or freshness", () => {
  for (const change of [{ status: "unhealthy" }, { observedAt: new Date(now - 300001).toISOString() }, { observedAt: new Date(now + 1).toISOString() }, { expiresAt: observedAt }, { fit: { ...candidate().fit, verified: false } }, { fit: { ...candidate().fit, quality: .5 } }, { fit: { ...candidate().fit, capabilities: [] } }, { fit: { ...candidate().fit, taskId: "other" } }, { entitlement: { ...candidate().entitlement, verified: false } }, { entitlement: { ...candidate().entitlement, remainingTokens: 999 } }, { entitlement: { ...candidate().entitlement, remainingRequests: 0 } }]) expect(selectResearchModel(task, [{ ...candidate(), ...change }], undefined, now).ok).toBe(false);
});
it("defaults paid budget to zero and binds owner grant/quote/budget", () => {
  expect(selectResearchModel(task, [paid()], undefined, now).ok).toBe(false);
  expect(selectResearchModel(task, [paid()], grant(), now)).toMatchObject({ ok: true, costMicroUnits: 10, executionAllowed: false });
  for (const change of [{ budgetMicroUnits: 9 }, { canSpend: false }, { taskId: "other" }, { modelId: "other" }, { expiresAt: observedAt }, { quote: { ...grant().quote, grantId: "other" } }, { quote: { ...grant().quote, maximumTokens: 999 } }, { quote: { ...grant().quote, expiresAt: observedAt } }]) expect(selectResearchModel(task, [paid()], { ...grant(), ...change }, now).ok).toBe(false);
});
it("bounds model inputs and rejects ambiguous identity", () => {
  expect(selectResearchModel(task, Array(65).fill(candidate()), undefined, now).ok).toBe(false);
  expect(selectResearchModel(task, [candidate(), candidate()], undefined, now).ok).toBe(false);
  expect(selectResearchModel({ ...task, capabilities: [] }, [], undefined, now).ok).toBe(false);
});
