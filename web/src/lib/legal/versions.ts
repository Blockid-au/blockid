// Legal disclaimer version registry.
//
// Every disclaimer surface has a pinned version string. Bumping a version
// forces re-consent because consent_events.disclaimer_version is part of the
// row and the DisclaimerBlock UI compares stored ack version to current.
//
// Keep in sync with the disclaimer_registry table (migration 0076_compliance_and_equity.sql)
// and the on-disk MDX bodies under web/content/legal/disclaimers/. When
// changing a body_md, always mint a NEW version string here — never edit an
// existing version's copy in place, or the hash chain in consent_events will
// silently drift from what users actually saw.
//
// Format: `v<major>.<minor>-<YYYY-MM-DD>`.

import { isPrivacyV27Effective } from "./privacy-effective";

export type DisclaimerKind =
  | "tos"
  | "privacy"
  | "general_advice_warning"
  | "wholesale_certification"
  | "equity_offer_disclaimer"
  | "not_financial_advice"
  | "marketing";

export const DISCLAIMER_VERSIONS: Readonly<Record<DisclaimerKind, string>> = {
  // v2.1 (QA-3 commercial audit, 2026-09-12): one canonical Terms at
  // /legal/terms (legacy /terms 301s there); new clause 3A {#refunds} —
  // 7-day money-back on the first monthly payment, annual pro-rata within
  // 14 days, one-off reports + credit packs non-refundable once delivered
  // except where the ACL requires, ACL guarantees never excluded; clause 3
  // trial length per plan (7 days founder/evaluator, 14 days Cohort).
  // Registry row: supabase/migrations/0346_terms_v2_1_registry.sql.
  // v2.2 (G35 Pricing v5 P5, 2026-10-20): clause 3A describes one-off
  // reports by the price shown on the review step (no fixed amount), adds a
  // full refund on request for a reviewed (Verified) report still in review,
  // keeps "ACL guarantees are never excluded". FLAG-NEUTRAL on purpose: the
  // text is true with `payg_enabled` off (legacy single report, Money
  // Finder) and on (Snapshot / Full / Verified — the in-review right is
  // worded "where we offer"), so ONE version is current regardless of the
  // flag and consent rows never depend on a runtime switch.
  // Registry row: supabase/pending-authority/0477_terms_v2_2_registry.sql
  // (written, NOT applied — founder applies it with the P5 cut-over).
  // v2.3 (G37 D31, 2026-12-12): clause 3A adds an automatic full refund
  // when a report bought one at a time (the Full Business Report) cannot be
  // produced after the automatic retries — no request needed — and credits
  // spent on such a run are returned. Only adds a right, so it takes effect
  // immediately; flag-neutral ("where we sell a report one at a time").
  // Registry row: supabase/pending-authority/0483_terms_v2_3_registry.sql
  // (written, NOT applied — the main session applies it before deploy).
  // v2.4 (G38 AU regulatory sweep, 2026-12-13): index named correctly
  // (Startup Value Index); clause 1 "not financial product advice of any
  // kind, no AFSL"; new clause 1A AI-generated outputs (+ /legal/ai);
  // clause 3 drops two wrong citations (ACL s31, ASIC RG 205); clause 10
  // mediation bodies corrected (ADC / Resolution Institute) + regulator /
  // tribunal right; clause 11 pro-rata refund on an adverse change. Only
  // corrects references and adds rights, so it takes effect immediately.
  // Registry row: supabase/pending-authority/0485_g38_legal_registry.sql.
  // v2.5 (G38 subscription readiness, 2026-12-13): clause 3 becomes one
  // table of subscription key terms (ACL ss 48D–48F from 1 July 2027);
  // cancel reason optional; trial reminders 72 h / 24 h / ~6 h (the "1 day
  // before and on the day" reminders were never sent). Adds rights only.
  // Registry row: supabase/pending-authority/0487_g38_terms_v2_5_registry.sql.
  // v2.6 (G38, 2026-12-13): clause 3 adds renewal reminders (annual ~30 days
  // before renewal; monthly at least every 6 months), e-mail confirmation of
  // every cancellation (trial: "nothing is charged"), Index API has no trial.
  // Adds rights only. Registry row: 0488_g38_terms_v2_6_registry.sql.
  tos: "v2.6-2026-12-13",
  // v2.1 (T0275, 2026-09-10): one canonical policy at /legal/privacy; AI
  // provider chain listed as actually run (groq → cerebras → sambanova →
  // deepinfra → anthropic → ollama → openrouter); founder-approved data
  // principle added; the "never train third-party models" sentence removed.
  // Registry row: supabase/migrations/0313_privacy_v2_1_registry.sql.
  // v2.2 (S14-A, 2026-09-11): Money Finder intake + optional demographic
  // flags (eligibility only), guest one-off purchases, Founder Radar emails
  // (money_radar opt-out) + calendar tokens, evaluator-entered startup data
  // (claim, consent tiers, founder removal route), investor discoverability,
  // per-table retention. Registry row: 0328_privacy_v2_2_registry.sql.
  // v2.3 (S21-A review, 2026-09-12): investor data-room NDA acceptance
  // record + engagement telemetry listed in clause 1, with clause-4
  // retention rows (acceptances: life of the room + 7 years, no sweep;
  // engagement: 12 months, swept). Registry row: 0342_privacy_v2_3_registry.sql.
  // v2.4 (2026-09-26, APP 1.7): clause 2E "Automated decisions and AI
  // analysis" (EN + VI). Registry row: pending-authority/0471_privacy_v2_4_registry.sql.
  // v2.5 (G38, 2026-12-13): clause 5/6 hosting corrected (Google Cloud,
  // United States — the policy had said Sydney); clause 5A provider list
  // matches the configured chain (DeepInfra → Gemini → Anthropic fallback
  // → Groq → OpenRouter; Cerebras / SambaNova / OpenAI / self-hosted named
  // as switched off) + Brave Search; clause 2E adds grant + investor
  // matching; new 2F children (Children's Online Privacy Code) and 2G AI
  // transparency link; clause 10 drops the never-published history page.
  // Registry row: supabase/pending-authority/0485_g38_legal_registry.sql.
  // v2.6 (G39, 2026-12-14): clause 5/5A — Brave Search removed; a DeepInfra
  // model chooses the public pages to read and may search Wikipedia
  // (Wikimedia Foundation, United States). Removes a recipient and narrows
  // the search terms to public identifiers, so it takes effect on
  // publication. Registry row: supabase/pending-authority/0486_g39_privacy_v2_6_registry.sql.
  // v2.7 (G42): clauses 1–4 and 8 — first-party visit counts, the
  // consent-gated `blockid_vid` cookie, records of what a visitor submits
  // (24 months), export + deletion coverage. Material, so published
  // 2026-12-26 and effective 2027-01-10 (clause 10: 14 days' notice). A
  // getter, because an acknowledgement given before that day is of v2.6: read
  // it when needed, never copy it at module load. Registry row:
  // supabase/pending-authority/0490_g42_privacy_v2_7_registry.sql.
  get privacy() {
    return isPrivacyV27Effective() ? "v2.7-2027-01-10" : "v2.6-2026-12-14";
  },
  general_advice_warning: "v1.0-2026-07-16",
  wholesale_certification: "v1.0-2026-07-16",
  equity_offer_disclaimer: "v1.0-2026-07-16",
  not_financial_advice: "v1.0-2026-07-16",
  marketing: "v1.0-2026-07-16",
};

export function getCurrentVersion(kind: string): string {
  const v = (DISCLAIMER_VERSIONS as Record<string, string | undefined>)[kind];
  if (!v) {
    throw new Error(`getCurrentVersion: unknown disclaimer kind '${kind}'`);
  }
  return v;
}

export function isKnownDisclaimerKind(kind: string): kind is DisclaimerKind {
  return kind in DISCLAIMER_VERSIONS;
}
