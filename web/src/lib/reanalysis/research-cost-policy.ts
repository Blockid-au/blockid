import { z } from "zod";

const id = z.string().min(1).max(200).refine(v => v === v.trim());
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const stamp = z.string().datetime();
const freshnessMs = 5 * 60_000;
const fresh = (observedAt: string, now: number) => Number.isFinite(now) && Date.parse(observedAt) <= now && now - Date.parse(observedAt) <= freshnessMs;
const active = (observedAt: string, expiresAt: string, now: number) => fresh(observedAt, now) && Date.parse(expiresAt) > now;
const taskSchema = z.object({ id, capabilities: z.array(id).min(1).max(32), minimumQuality: z.number().min(0).max(1), maximumTokens: count.refine(n => n > 0) }).strict();
const candidateSchema = z.object({
  id, provider: id, status: z.literal("healthy"), observedAt: stamp, expiresAt: stamp,
  fit: z.object({ taskId: id, capabilities: z.array(id).max(32), quality: z.number().min(0).max(1), verified: z.literal(true) }).strict(),
  entitlement: z.object({ kind: z.enum(["verified_free", "paid"]), verified: z.literal(true), remainingRequests: count, remainingTokens: count }).strict(),
}).strict();
const grantSchema = z.object({
  id, taskId: id, modelId: id, canSpend: z.literal(true), observedAt: stamp, expiresAt: stamp,
  currency: z.literal("USD"), budgetMicroUnits: count,
  quote: z.object({ id, grantId: id, taskId: id, modelId: id, maximumTokens: count, costMicroUnits: count, expiresAt: stamp }).strict(),
}).strict();
export type ResearchModelTask = z.infer<typeof taskSchema>;
export type ResearchModelCandidate = z.infer<typeof candidateSchema>;
export type ResearchPaidGrant = z.infer<typeof grantSchema>;

/** Pure server admission only. Inputs must come from trusted verification/quota readers, not request JSON. */
export function selectResearchModel(taskInput: unknown, candidates: unknown, paidGrant?: unknown, now = Date.now()) {
  const deny = (reason: string) => ({ ok: false as const, executionAllowed: false as const, reason });
  const task = taskSchema.safeParse(taskInput);
  if (!task.success || !Array.isArray(candidates) || candidates.length > 64 || !Number.isFinite(now)) return deny("invalid_policy_input");
  const eligible = candidates.flatMap(value => {
    const parsed = candidateSchema.safeParse(value);
    if (!parsed.success) return [];
    const c = parsed.data;
    return active(c.observedAt, c.expiresAt, now) && c.fit.taskId === task.data.id && c.fit.quality >= task.data.minimumQuality && task.data.capabilities.every(cap => c.fit.capabilities.includes(cap)) && c.entitlement.remainingRequests >= 1 && c.entitlement.remainingTokens >= task.data.maximumTokens ? [c] : [];
  });
  // Conflicting duplicate model identity cannot be resolved by array order.
  if (new Set(eligible.map(c => c.id)).size !== eligible.length) return deny("ambiguous_model_identity");
  eligible.sort((a, b) => b.fit.quality - a.fit.quality || a.id.localeCompare(b.id));
  const free = eligible.find(c => c.entitlement.kind === "verified_free");
  const admit = (c: ResearchModelCandidate, costMicroUnits: number, quoteId: string | null) => ({ ok: true as const, executionAllowed: false as const, requiredNext: "atomic_quota_and_budget_reservation" as const, modelId: c.id, provider: c.provider, taskId: task.data.id, maximumTokens: task.data.maximumTokens, costMicroUnits, currency: "USD" as const, quoteId, customerCreditConsent: false as const });
  if (free) return admit(free, 0, null);
  // No grant means a zero paid budget. UID/session access is not a spend grant.
  const grant = grantSchema.safeParse(paidGrant);
  if (!grant.success) return deny("no_suitable_free_model_or_paid_grant");
  const g = grant.data, q = g.quote;
  const paid = eligible.find(c => c.id === g.modelId && c.entitlement.kind === "paid");
  if (!paid || !active(g.observedAt, g.expiresAt, now) || g.taskId !== task.data.id || q.grantId !== g.id || q.taskId !== task.data.id || q.modelId !== paid.id || q.maximumTokens < task.data.maximumTokens || q.costMicroUnits <= 0 || q.costMicroUnits > g.budgetMicroUnits || Date.parse(q.expiresAt) <= now) return deny("paid_authorization_unavailable");
  return admit(paid, q.costMicroUnits, q.id);
}
