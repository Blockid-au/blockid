// Startup Value Index (SVI) — deterministic computation v2.0
// Base starts at 100 and adjusts up/down based on evidence signals.
// 0+ open-ended index — like a stock market index, grows without limit.
// NOT a legal valuation. An indicator of startup progress and evidence quality.

import type { TechAuditResult } from "./rnd-input";
import type { GitHubRepoAudit } from "./github-repo-audit";
import type { WebsiteCompetitiveIntelligence, MarketEbitdaMetrics } from "./competitive-intelligence";
import { parseFinancialFigures } from "./intake/financial-figures";
import { cappedLevel, textHasUrl } from "./evidence/confidence-cap";
import { ENGINE_GAP_CODES, engineGapLift, type EngineGapKey } from "./svi-lift";
import { verificationMeta, boundedVerificationConfidence, type VerificationMeta } from "./verification/confidence-multiplier";
import type { FounderExecutionSummary } from "./founder/execution";

export const SVI_VERSION = "2.2.0";

// ─── Stage labels ─────────────────────────────────────────────────────────────
// DEPRECATED: This 8-stage vocabulary predates the canonical journey
// taxonomy published in `./journey-vocabulary.ts` (see
// docs/plans/real-world-workflow-parity-audit-2026-07-23.md §3). Callers
// should migrate to `CANONICAL_STAGE_LABELS` and use `sviStageToCanonical`
// to translate stored SVI indices.
export const LEGACY_SVI_STAGE_LABELS: string[] = [
  "Concept",
  "Validated Idea",
  "MVP / Prototype",
  "Early Traction",
  "Revenue",
  "Growth",
  "Scale",
  "Corporation",
];

let __sviStageLabelsWarned = false;
function warnSviStageLabelsDeprecated(): void {
  if (__sviStageLabelsWarned) return;
  __sviStageLabelsWarned = true;
  const env =
    typeof process !== "undefined" ? process.env?.NODE_ENV : undefined;
  if (env === "production" || env === "test") return;
  // eslint-disable-next-line no-console
  console.warn(
    "[deprecation] SVI_STAGE_LABELS is legacy — migrate to CANONICAL_STAGE_LABELS in @/lib/journey-vocabulary and use sviStageToCanonical() for stored SVI indices.",
  );
}

/**
 * @deprecated Use `CANONICAL_STAGE_LABELS` from `./journey-vocabulary.ts`.
 * Re-export shim over {@link LEGACY_SVI_STAGE_LABELS} kept so existing call
 * sites keep working while they migrate. Emits a one-shot dev-only console
 * warning on module load.
 */
export const SVI_STAGE_LABELS: string[] = LEGACY_SVI_STAGE_LABELS;
warnSviStageLabelsDeprecated();

const STAGE_BONUSES: Record<number, number> = {
  0: 0,
  1: 3,
  2: 5,
  3: 8,
  4: 12,
  5: 18,
  6: 25,
  7: 35,
};

// ─── Benchmark bands per stage ────────────────────────────────────────────────
export const SVI_BENCHMARKS: Record<
  number,
  { p10: number; p25: number; p50: number; p75: number; p90: number }
> = {
  0: { p10: 60,  p25: 75,  p50: 90,  p75: 105, p90: 115 },
  1: { p10: 75,  p25: 90,  p50: 105, p75: 118, p90: 130 },
  2: { p10: 85,  p25: 100, p50: 115, p75: 130, p90: 145 },
  3: { p10: 95,  p25: 110, p50: 125, p75: 142, p90: 158 },
  4: { p10: 105, p25: 120, p50: 138, p75: 155, p90: 170 },
  5: { p10: 118, p25: 135, p50: 152, p75: 168, p90: 185 },
  6: { p10: 135, p25: 152, p50: 168, p75: 185, p90: 200 },
  7: { p10: 155, p25: 170, p50: 185, p75: 200, p90: 220 },
};

// ─── Evidence confidence levels ───────────────────────────────────────────────
export const EVIDENCE_CONFIDENCE: Record<string, number> = {
  self_declared: 0.20,
  public_url: 0.35,
  document_uploaded: 0.50,
  connected_source: 0.75,
  transaction_data: 0.90,
  third_party_verified: 1.00,
};

// ─── Input types ──────────────────────────────────────────────────────────────
export interface SVITextInput {
  rawText: string;
  fileName?: string;
}

export const SECTOR_LABELS: Record<string, string> = {
  saas: "SaaS / Software",
  fintech: "FinTech",
  healthtech: "HealthTech / MedTech",
  edtech: "EdTech / Learning",
  deeptech: "DeepTech / Hardware",
  marketplace: "Marketplace / Platform",
  ecommerce: "eCommerce / D2C",
  legaltech: "LegalTech",
  proptech: "PropTech / Real Estate",
  hrtech: "HRTech / Future of Work",
  insurtech: "InsurTech",
  agtech: "AgTech / FoodTech",
  cleantech: "CleanTech / ClimateTech",
  logisticstech: "LogisticsTech / Supply Chain",
  retailtech: "RetailTech / POS",
  govtech: "GovTech / CivicTech",
  sportstech: "SportsTech / FitnessTech",
  traveltech: "TravelTech / HospitalityTech",
  mediatech: "MediaTech / CreatorTech",
  cybertech: "CyberSecurity",
  biotech: "BioTech / LifeSciences",
  spacetech: "SpaceTech",
  constructiontech: "ConstructionTech",
  wealthtech: "WealthTech / InvestTech",
  gaming: "Gaming / Interactive",
};

/**
 * Sector rules in priority order (a tie keeps the earlier sector).
 * 13/12/2026 (G39 simulated purchase): detection used to return the FIRST
 * rule that matched anywhere — one "patient" in a 60 000-char services
 * category list made airtasker.com "HealthTech / MedTech" (and its market
 * research searched health care). It now scores every rule: matches in the
 * whole text (capped) + double weight for the opening 3 000 chars, where a
 * site or deck describes itself.
 */
const SECTOR_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ["healthtech", /\bhealthtech\b|health\s*tech\b|medtech\b|digital\s*health\b|telehealth\b|clinical\b|tga\b|patient\b|ehr\b|emr\b|hospital\b/ig],
  ["biotech", /\bbiotech\b|bio\s*tech\b|life\s*science\b|genomic\b|crispr\b|pharmaceutical\b|drug\s*discovery\b/ig],
  ["fintech", /\bfintech\b|fin\s*tech\b|financial\s*technology\b|neobank\b|payment|afsl\b|open\s*banking\b|lending\b|credit\b|crypto\b|blockchain\b/ig],
  ["wealthtech", /\bwealthtech\b|wealth\s*tech\b|invest\s*tech\b|robo.advisor\b|portfolio\b|trading\s*platform\b|etf\b/ig],
  ["insurtech", /\binsurtech\b|insur\s*tech\b|insurance\s*tech\b|underwriting\b|claims\s*processing\b/ig],
  ["edtech", /\bedtech\b|ed\s*tech\b|education\s*tech\b|e-learning\b|lms\b|online\s*course\b|learning\s*platform\b|tutoring\b|curriculum\b/ig],
  ["deeptech", /\bdeeptech\b|deep\s*tech\b|r&d\s*heavy\b|hardware\b|quantum\b|semiconductor\b|robotics\b|drone\b|sensor\b/ig],
  ["legaltech", /\blegaltech\b|legal\s*tech\b|lawtech\b|contract\s*automation\b|e.discovery\b|legal\s*ai\b|law\s*firm\b/ig],
  ["proptech", /\bproptech\b|prop\s*tech\b|real\s*estate\s*tech\b|property\s*management\b|rental\s*platform\b|landlord\b|tenant\b/ig],
  ["hrtech", /\bhrtech\b|hr\s*tech\b|human\s*resources\b|payroll\b|recruitment\b|talent\b|ats\b|workforce\b/ig],
  ["agtech", /\bagtech\b|ag\s*tech\b|foodtech\b|food\s*tech\b|agriculture\b|precision\s*farming\b|food\s*delivery\b/ig],
  ["cleantech", /\bcleantech\b|clean\s*tech\b|climatetech\b|climate\s*tech\b|renewabl\b|carbon\b|sustainability\b|net.zero\b|solar\b|battery\b/ig],
  ["spacetech", /\bspacetech\b|space\s*tech\b|satellite\b|launch\s*vehicle\b|aerospace\b/ig],
  ["constructiontech", /\bconstruction\s*tech\b|contech\b|building\s*management\b|bim\b|smart\s*building\b/ig],
  ["cybertech", /\bcybersecurity\b|cyber\s*security\b|cyber\s*tech\b|infosec\b|soc\b|zero.trust\b|devsecops\b/ig],
  ["logisticstech", /\blogistic\b|supply\s*chain\b|freight\b|last.mile\b|fulfilment\b|warehouse\b/ig],
  ["retailtech", /\bretailtech\b|retail\s*tech\b|pos\b|point\s*of\s*sale\b|inventory\s*management\b|omnichannel\b/ig],
  ["govtech", /\bgovtech\b|gov\s*tech\b|civic\s*tech\b|government\s*software\b|public\s*sector\b/ig],
  ["sportstech", /\bsportstech\b|sports\s*tech\b|fitness\s*tech\b|wearable\b|athletic\b|sports\s*analytics\b/ig],
  ["traveltech", /\btraveltech\b|travel\s*tech\b|hospitality\s*tech\b|booking\s*platform\b|hotel\b|flight\b|tourism\b/ig],
  ["mediatech", /\bmediatech\b|media\s*tech\b|creator\b|content\s*platform\b|streaming\b|podcast\b|newsletter\b/ig],
  ["gaming", /\bgaming\b|game\s*studio\b|interactive\b|esport\b|metaverse\b|web3\s*game\b/ig],
  ["marketplace", /\bmarketplace\b|two.sided\b|multi.sided\b|platform\s*connecting\b|gig\s*economy\b|peer.to.peer\b|post\s*a\s*task\b|taskers?\b|hire\s*(?:someone|a\s*local|local)\b|service\s*providers?\b|freelancers?\b/ig],
  ["ecommerce", /\be-?commerce\b|d2c\b|direct.to.consumer\b|online\s*store\b|shopify\b|dropship\b/ig],
  ["saas", /\bsaas\b|software.as.a.service\b|\bmrr\b|\barr\b|subscription\s*(model|software)\b|b2b\s*software\b/ig],
];

const SECTOR_HEAD_CHARS = 3_000;

function countMatches(text: string, re: RegExp): number {
  re.lastIndex = 0;
  return text.match(re)?.length ?? 0;
}

export function detectSector(text: string): string | undefined {
  const head = text.slice(0, SECTOR_HEAD_CHARS);
  let best: string | undefined;
  let bestScore = 0;
  for (const [sector, re] of SECTOR_RULES) {
    const all = countMatches(text, re);
    if (!all) continue;
    const score = Math.min(all, 20) + 2 * Math.min(countMatches(head, re), 10);
    if (score > bestScore) { best = sector; bestScore = score; }
  }
  return best;
}

export interface SVIExtractedSignals {
  // Founder signals
  hasCoFounder: boolean;
  founderExperience: "first-time" | "experienced" | "serial";
  founderSectorFit: boolean;
  hasAdvisors: boolean;
  /**
   * G14-S37: the structured founder-execution rubric (lib/founder/execution.ts)
   * when a founder_profiles row was merged by the caller. The four flags above
   * then come from the profile (canonical) and the regex only filled gaps.
   */
  founderExecution?: FounderExecutionSummary;

  // Idea / market signals
  marketSize: "unknown" | "small" | "medium" | "large";
  problemClarity: "vague" | "clear" | "validated";
  hasCustomerInterviews: boolean;
  isAIWrapper: boolean;
  hasMoat: boolean;
  hasNetworkEffect: boolean;
  hasDataAdvantage: boolean;
  hasSwitchingCosts: boolean;
  sector?: string; // detected industry vertical

  // Product signals
  hasProduct: boolean;
  hasDemo: boolean;
  hasSourceCode: boolean;
  hasWebsite: boolean;
  hasApp: boolean;

  // Traction / revenue signals
  hasRevenue: boolean;
  revenueBand: "pre-revenue" | "early" | "growing" | "scaling";
  hasCustomers: boolean;
  hasSocialProof: boolean;
  hasAnalytics: boolean;

  // Cap table / governance signals
  hasCapTable: boolean;
  hasVesting: boolean;
  hasShareholdersAgreement: boolean;
  hasBoardCadence: boolean;
  hasFinancialAudit: boolean;
  esopAllocated: boolean;

  // Investor readiness
  hasPitchDeck: boolean;
  hasFinancialModel: boolean;
  hasDataRoom: boolean;
  targetRaiseMentioned: boolean;
  raiseMentioned: boolean; // alias for targetRaiseMentioned

  // Legal & compliance
  hasABN: boolean;
  hasIPProtection: boolean;
  hasContracts: boolean;
  hasLegalDocs: boolean;

  // Evidence quality
  evidenceLevel: keyof typeof EVIDENCE_CONFIDENCE;

  // Figures read from the founder's own words (intake/financial-figures.ts),
  // or from connected startup_metrics when those are passed in. Undefined
  // when nothing was stated — never inferred.
  /** Monthly recurring revenue, AUD. */
  mrrAud?: number;
  /** Annualised revenue, AUD (MRR × 12 or the stated annual figure). */
  arrAud?: number;
  /** Months the stated revenue covers ("in the last 6 months" → 6). */
  revenueMonths?: number;
  /** How the revenue figure was stated. */
  revenueKind?: "mrr" | "arr" | "period" | "unspecified";
  /** The round the founder says they are raising, AUD. */
  raiseAskAud?: number;
  /** A founder-stated SAFE cap / pre-money / post-money / valuation, AUD. */
  statedCapAud?: number;
  statedCapKind?: "cap" | "pre_money" | "post_money" | "valuation";
  /** Paid pilots: amount per pilot, AUD (traction, not recurring revenue). */
  pilotRevenueAud?: number;
  pilotCount?: number;
}

// ─── G19-S41: score ledger ("why this score") ────────────────────────────────
//
// Every point a dimension earns or loses is recorded next to the prose line
// that always explained it, so the report can show base → each signal ±
// points (with where it came from) → × confidence → adjustment, and the
// owner agent can cite the same facts. The formula is unchanged (D1): the
// ledger explains, it does not change the score.

/** Where a ledger signal came from. The first six are the evidence ladder rungs. */
export type SviSignalSource =
  | "self_declared"
  | "public_url"
  | "document_uploaded"
  | "connected_source"
  | "transaction_data"
  | "third_party_verified"
  | "audit"
  | "penalty"
  | "stage";

export interface SVIScoreSignal {
  signal: string;
  points: number;
  source: SviSignalSource;
  /**
   * Omitted = the points move the 0–100 raw score (before the weight ×
   * confidence step). `"adjustment"` = applied straight to the dimension's
   * SVI adjustment after that step (only the LCO evidence-vault ±).
   */
  scale?: "adjustment";
}

export const SVI_DIM_KEYS = ["ftv", "mpc", "ptd", "tre", "cgh", "iri", "lco", "svm"] as const;
export type SviDimKey = (typeof SVI_DIM_KEYS)[number];

/**
 * Report-level ledger. Every field is signed so that
 * `base + Σ dimAdjustments + stageBonus + riskPenalties + sectorAdj +
 * metricsBonus + ciBoost + floorClamp === total` exactly (`riskPenalties`
 * is therefore ≤ 0; `floorClamp` is the lift to the 0 floor, normally 0).
 */
export interface SVILedger {
  base: 100;
  dimAdjustments: Record<SviDimKey, number>;
  stageBonus: number;
  riskPenalties: number;
  sectorAdj: number;
  metricsBonus: number;
  ciBoost: number;
  floorClamp: number;
  total: number;
}

export interface SVISubScore {
  label: string;
  key: string;
  value: number;        // 0–100 range for sub-scores
  adjustment: number;   // +/- applied to base SVI
  rationale: string;
  evidence: string[];
  gaps: string[];
  // G19-S41 — always set by computeSVI(); optional only because rows
  // stored before S41 (analysis_json, rescore paths, fixtures) lack them and
  // readers must keep rendering those as plain scores without a ledger.
  /** The raw baseline before any signal (50 / 40 / 35 / 30). */
  base?: number;
  /** Every signal that moved the score — `clamp(base + Σ points) === value`. */
  breakdown?: SVIScoreSignal[];
  /**
   * False when no real input (text signal, register row, audit, evidence
   * vault) moved this dimension — the value is a pure baseline and the
   * report renders the dimension as pending, not as a score.
   */
  assessed?: boolean;
}

export interface RiskPenalty {
  label: string;
  points: number;
  reason: string;
}

export interface SVIEvidenceGap {
  priority: "P0" | "P1" | "P2";
  label: string;
  action: string;
  /** SVI points potential gain — G19-S43: always the one lift model (`EVIDENCE_CATALOG.estimatedSviImpact` via svi-lift.ts). */
  impact: number;
  evidenceType: string;
  /** G19-S43: the catalogue code the gap resolves to (absent for the ladder step "Upgrade evidence level"). */
  code?: string;
}

// ─── CI Boosts: derived from competitive intelligence when website is analyzed ──
export interface CIBoosts {
  sciScore: number;                                                    // 0-100 composite SCI
  blueOceanScore: number;                                             // 0-100 differentiation
  marketMaturity: WebsiteCompetitiveIntelligence["marketMaturity"];  // emerging|growing|mature|declining
  competitionLevel: WebsiteCompetitiveIntelligence["competitionLevel"]; // low|medium|high|extreme
  industry: string;
  ebitdaMetrics?: MarketEbitdaMetrics;
}

export interface SVIAnalysisMeta {
  verification?: VerificationMeta & { ladderConfidence: number; effectiveConfidence: number };
}

export interface SVIAnalysis {
  version: string;
  totalSVI: number;             // 0+ open-ended index (base 100 ± adjustments) — unbounded per startup
  baselineSVI: number;          // Always 100
  netAdjustment: number;        // Sum of all adjustments
  confidenceMultiplier: number; // 0.20–1.00 based on evidence level
  subs: SVISubScore[];
  riskPenalties: RiskPenalty[];
  evidenceGaps: SVIEvidenceGap[];
  nextActions: { priority: "P0" | "P1" | "P2"; title: string; detail: string; impact: string }[];
  signals: SVIExtractedSignals;
  summary: string;
  // v2 additions
  stage: number;           // 0-7
  stageLabel: string;      // e.g. "Concept", "Validated Idea", ...
  stageBonus: number;      // +0 to +35
  weeklyDelta?: number;    // Optional: difference from prior snapshot
  percentileRank?: number; // 10-90 based on benchmark for current stage
  metricsBonus?: number;   // 0-50 bonus from real startup_metrics data
  sector?: string;         // detected industry vertical (saas, fintech, healthtech, etc.)
  sectorLabel?: string;    // human-readable sector label
  dimensionScores?: Record<string, number>; // quick-access map of key → score
  // v2.1: AI-powered competitive intelligence (populated when website URL is provided)
  competitiveIntelligence?: WebsiteCompetitiveIntelligence;
  websiteUrl?: string;     // the website analyzed, if any
  // v2.2: CI-derived SVI boosts and market EBITDA metrics
  ciBoost?: number;         // Total SVI points added from competitive intelligence
  /** G19-S41: sector-specific bonus (was folded into netAdjustment only). */
  sectorAdj?: number;
  /** G19-S41: the signed report-level ledger; its fields sum exactly to `totalSVI`. */
  ledger?: SVILedger;
  marketEbitdaMetrics?: MarketEbitdaMetrics; // Market-level EBITDA benchmarks for this sector
  // G14-S36: business-verification multiplier (F-6). Present only when the
  // caller passed `projects.verification_level`; `ladderConfidence` is what
  // the evidence ladder alone earned, `confidenceMultiplier` above is the
  // bounded product that every dimension adjustment used.
  meta?: SVIAnalysisMeta;
  // v2.3: enriched input + multi-perspective valuation (T0214)
  inputSummary?: {
    projectName: string;
    projectNameSource: string;
    projectNameConfidence: "low" | "medium" | "high";
    sourceType: "url" | "document" | "idea";
    snippet: string;            // 280-char summary of input
    keyFindings: string[];      // 3-5 facts pulled from scraped/text
    scrapedTitle?: string;
    scrapedDescription?: string;
  };
  deepValuation?: import("@/lib/agents/deep-valuation").DeepValuationAnalysis;
  // v2.4: SCN action plan — Validation → Position → Value → Direction → Capital
  scnActionPlan?: import("@/lib/agents/scn-action-plan").ScnActionPlan;
  // v2.5: maturity guard + real cohort percentile (T0102)
  maturitySignal?: import("@/lib/agents/maturity-detector").MaturitySignal;
  cohortPercentile?: import("@/lib/agents/cohort-percentile").CohortPercentileResult;
  // v2.10: Antler-style stage-progression signals (T0222)
  antlerSignals?: import("@/lib/agents/antler-signals").AntlerEvaluation;
  // v2.12: AU accelerator readiness from knowledge_entries (T0226)
  acceleratorReadiness?: import("@/lib/agents/accelerator-readiness").AcceleratorReadiness;
}

// ─── Startup metrics input shape ─────────────────────────────────────────────
export interface StartupMetricsInput {
  mrr?: number;
  arr?: number;
  users_total?: number;
  churn_rate?: number;
  nps?: number;
  revenue?: number;
}

// ─── Metrics bonus: 0–50 pts from real startup_metrics data ──────────────────
export function computeMetricsBonus(metrics: StartupMetricsInput): number {
  let bonus = 0;

  // Revenue tiers (MRR — pick highest qualifying tier only)
  const mrr = metrics.mrr ?? 0;
  if (mrr > 10000) bonus += 15;
  else if (mrr > 1000) bonus += 10;
  else if (mrr > 0) bonus += 5;

  // User tiers (pick highest qualifying tier only)
  const users = metrics.users_total ?? 0;
  if (users > 1000) bonus += 15;
  else if (users > 100) bonus += 10;
  else if (users > 10) bonus += 5;

  // Churn tiers (lower is better — pick highest qualifying tier only)
  const churn = metrics.churn_rate;
  if (churn !== undefined && churn !== null) {
    if (churn < 3) bonus += 10;
    else if (churn < 5) bonus += 5;
  }

  // NPS tiers (pick highest qualifying tier only)
  const nps = metrics.nps ?? 0;
  if (nps > 50) bonus += 10;
  else if (nps > 30) bonus += 5;

  // Cap at 50
  return Math.min(bonus, 50);
}

// ─── Stage detection ──────────────────────────────────────────────────────────

/** Stage 4 "Revenue" needs at least this much annualised revenue… */
export const STAGE4_MIN_ARR_AUD = 250_000;
/** …or at least this many months of stated revenue evidence. */
export const STAGE4_MIN_REVENUE_MONTHS = 12;

/**
 * Does the revenue evidence carry enough size or duration for stage ≥ 4?
 *
 * Live run 2026-09-15 (analysis bc9de1ac-…): "2 paid pilots (A$18,000
 * each) … Revenue: A$36,000 in the last 6 months" was promoted to stage 4
 * "Revenue" on the word "revenue" alone and priced at A$29.7M–55.1M. Pilots,
 * LOIs, a waitlist and A$72k of annualised revenue over six months are
 * traction (stage 3), not a revenue-stage business. The rule:
 *   * a stated figure qualifies when ARR ≥ A$250k OR the revenue covers
 *     ≥ 12 months;
 *   * with no figure, only a band that itself implies size ("growing" /
 *     "scaling" come from A$100k+/A$1M+ wording) qualifies — a bare "we
 *     have revenue" does not.
 */
export function revenueQualifiesForStage4(signals: SVIExtractedSignals): boolean {
  if (!signals.hasRevenue) return false;
  if (signals.arrAud != null && Number.isFinite(signals.arrAud)) {
    if (signals.arrAud >= STAGE4_MIN_ARR_AUD) return true;
    return (signals.revenueMonths ?? 0) >= STAGE4_MIN_REVENUE_MONTHS;
  }
  return signals.revenueBand === "growing" || signals.revenueBand === "scaling";
}

export function detectStage(signals: SVIExtractedSignals): number {
  // Stage 7: Corporation (audit + ASIC + board)
  if (signals.hasFinancialAudit && signals.hasABN && signals.hasBoardCadence) {
    return 7;
  }
  const revenueStage = revenueQualifiesForStage4(signals);
  // Stage 6: Scale ($1M+ ARR + cap table + data room)
  if (revenueStage && signals.revenueBand === "scaling" && signals.hasCapTable && signals.hasDataRoom) {
    return 6;
  }
  // Stage 5: Growth ($100k+ ARR + team signals)
  if (
    revenueStage &&
    (signals.revenueBand === "growing" || signals.revenueBand === "scaling") &&
    (signals.hasCoFounder || signals.founderExperience !== "first-time")
  ) {
    return 5;
  }
  // Stage 4: Revenue — ARR ≥ A$250k or ≥ 12 months of revenue evidence
  if (revenueStage) {
    return 4;
  }
  // Stage 3: Early Traction (customers / pilots / small or short revenue /
  // analytics / social)
  if (signals.hasCustomers || signals.hasRevenue || signals.hasAnalytics || signals.hasSocialProof) {
    return 3;
  }
  // Stage 2: MVP / Prototype (has product / demo / website / source code)
  if (signals.hasProduct || signals.hasDemo || signals.hasWebsite || signals.hasSourceCode) {
    return 2;
  }
  // Stage 1: Validated Idea (validated problem / market research)
  if (signals.problemClarity === "validated" || signals.problemClarity === "clear") {
    return 1;
  }
  // Stage 0: Concept
  return 0;
}

// ─── Evidence item shape (from svi_evidence table) ───────────────────────────
export interface EvidenceItem {
  evidence_type: string;
  confidence_level: string;
  dimension: string;
  label: string;
  /**
   * G19-S43: who produced the row (S36 / D4 cap). Evidence Hub rows carry
   * `founder_upload` (≤ document_uploaded) or `reviewer` (signed, may reach
   * third_party_verified); absent on legacy svi_evidence rows, whose level is
   * only trusted at the connector rungs (below).
   */
  origin?: "founder_text" | "founder_upload" | "connector" | "reviewer" | "admin";
}

/**
 * G19-S43: Evidence Hub catalogue codes (`EVIDENCE_CATALOG` in
 * svi-completeness.ts) → the signal flags they evidence. The hub used to be
 * invisible to the engine; a row per code now moves the same flags a
 * document / URL / connector row does.
 */
const HUB_CODE_SIGNALS: Record<string, Array<keyof SVIExtractedSignals>> = {
  founder_linkedin: [],
  founder_bio: [],
  asic_founder_history: [],
  advisor_bios: ["hasAdvisors"],
  founder_press: ["hasSocialProof"],
  previous_exits: [],
  team_org_chart: ["hasCoFounder"],
  customer_interviews: ["hasCustomerInterviews"],
  market_research: [],
  customer_loi: ["hasCustomers"],
  problem_statement: [],
  competitor_analysis: [],
  market_benchmarks: [],
  github_repo: ["hasSourceCode", "hasProduct"],
  tech_architecture: ["hasProduct"],
  product_demo_video: ["hasDemo", "hasProduct"],
  website: ["hasWebsite", "hasProduct"],
  code_commits: ["hasSourceCode"],
  test_coverage: ["hasSourceCode"],
  mobile_app: ["hasApp", "hasProduct"],
  revenue_proof: ["hasRevenue", "hasCustomers"],
  customer_list: ["hasCustomers"],
  mrr_dashboard: ["hasRevenue", "hasAnalytics"],
  user_growth_chart: ["hasAnalytics"],
  nps_survey: ["hasSocialProof"],
  logo_customers: ["hasCustomers", "hasSocialProof"],
  churn_rate: ["hasAnalytics"],
  cap_table_spreadsheet: ["hasCapTable"],
  vesting_schedule: ["hasVesting"],
  shareholder_agreement: ["hasShareholdersAgreement"],
  board_minutes: ["hasBoardCadence"],
  esop_pool: ["esopAllocated"],
  founder_agreements: ["hasContracts"],
  pitch_deck: ["hasPitchDeck"],
  financial_model: ["hasFinancialModel"],
  data_room: ["hasDataRoom"],
  exec_summary: [],
  use_of_proceeds: [],
  investor_1pager: [],
  abn_registration: ["hasABN"],
  ip_assignment: ["hasIPProtection"],
  terms_of_service: ["hasContracts"],
  contracts_template: ["hasContracts"],
  ip_searches: ["hasIPProtection"],
  legal_opinion: ["hasLegalDocs"],
  compliance_checklist: ["hasLegalDocs"],
  vision_statement: [],
  moat_analysis: ["hasMoat"],
  patent_applications: ["hasIPProtection", "hasMoat"],
  data_advantage: ["hasDataAdvantage"],
  network_effect: ["hasNetworkEffect"],
  brand_assets: [],
  whitepaper: [],
};

/** True when the code is an Evidence Hub catalogue code (a hub row, not a legacy svi_evidence type). */
export function isHubEvidenceCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(HUB_CODE_SIGNALS, code);
}

/** G21 P1-A: the signal flags an Evidence Hub catalogue code evidences (empty for an unknown code) — lib/evidence/claims.ts links hub rows to claims through it. */
export function hubCodeSignals(code: string): ReadonlyArray<keyof SVIExtractedSignals> {
  return isHubEvidenceCode(code) ? HUB_CODE_SIGNALS[code] : [];
}

// ─── Text parser: extract signals from raw input ──────────────────────────────
export function extractSignals(
  input: SVITextInput,
  _fileName?: string,
  evidenceItems?: EvidenceItem[],
  techAudit?: TechAuditResult,
  repoAudit?: GitHubRepoAudit,
  metrics?: StartupMetricsInput,
): SVIExtractedSignals {
  const text = (input.rawText + " " + (input.fileName ?? "")).toLowerCase();

  const has = (...terms: string[]) => terms.some((t) => text.includes(t));

  // Negation-aware positive match.
  //
  // `has` is a flat substring test, so every denial contains its own keyword:
  // "no product yet" contains "product", "no advisors" contains "advisor",
  // "no cap table" contains "cap table", "no paying customers" contains both
  // "customer" and "paying". Each one turned a founder telling us what they do
  // NOT have into a signal that they do — and the error only ever runs upward,
  // because a denial can add a signal but never remove one.
  //
  // This had already been patched by hand three times (revenue, customers,
  // raise) with a bespoke denial list each time. `hasPos` is the general form:
  // a term counts only where at least one occurrence is not governed by a
  // negator within the preceding few words.
  //
  // Note the asymmetry with `has`, which is still the right tool for finding a
  // denial phrase deliberately (see deniesRevenue below) — there we WANT the
  // negated reading.
  const NEGATOR_RE =
    /(?:\b(?:no|not|without|zero|never|lack|lacks|lacking|minus)\s+(?:\S+\s+){0,3}|\b(?:haven't|havent|hasn't|hasnt|don't|dont|doesn't|doesnt|didn't|didnt|won't|wont)\s+(?:\S+\s+){0,3}|\byet\s+to\s+(?:\S+\s+){0,2})$/;

  const hasPos = (...terms: string[]) =>
    terms.some((t) => {
      let i = text.indexOf(t);
      while (i !== -1) {
        const before = text.slice(Math.max(0, i - 40), i);
        if (!NEGATOR_RE.test(before)) return true;
        i = text.indexOf(t, i + 1);
      }
      return false;
    });

  // "N founders", digits or words. The literal list this replaced carried
  // "2 founders" and "three founders" but not "two founders" — so a two-person
  // team that spelled the number out (much the commoner phrasing) was scored
  // as a solo founder AND had "co-founder" added to missingSignals, which
  // pushes evidenceCompleteness down as well. Caught on a live run of
  // "We are two founders in Sydney...", which came back hasCoFounder: false.
  const COFOUNDER_COUNT_RE =
    /\b(?:two|three|four|five|six|[2-9])\s+(?:co-?\s?)?founders\b/;

  const isAIWrapper =
    has("gpt", "chatgpt", "openai", "llm wrapper", "ai chatbot", "ai agent") &&
    !has("fine-tun", "custom model", "proprietary data", "training data", "own model", "model fine");

  const hasMoat =
    has("proprietary", "patent", "exclusive", "network effect", "switching cost",
        "data advantage", "moat", "unique dataset", "10 year", "decade");

  const hasNetworkEffect = has("network effect", "two-sided", "marketplace", "platform");

  const hasDataAdvantage = has(
    "proprietary data", "unique dataset", "data moat", "data advantage",
  );

  const hasSwitchingCosts = has(
    "switching cost", "lock-in", "integration", "api integration",
  );

  const founderExperience: SVIExtractedSignals["founderExperience"] = has(
    "exited", "founded before", "serial founder", "previous startup", "sold company",
  )
    ? "serial"
    : has("10 year", "decade", "15 year", "20 year", "senior", "experienced founder")
      ? "experienced"
      : "first-time";

  const marketSize: SVIExtractedSignals["marketSize"] = has(
    "billion", "trillion", "1b", "2b", "10b", "$1b", "$10b",
  )
    ? "large"
    : has("million", "100m", "500m", "$100m", "$500m")
      ? "medium"
      : has("small", "niche", "local market")
        ? "small"
        : "unknown";

  const problemClarity: SVIExtractedSignals["problemClarity"] = has(
    "customer interview", "survey", "validated", "paying customer", "letter of intent", "loi", "mou",
  )
    ? "validated"
    : has("problem", "pain point", "challenge", "issue", "solve", "need")
      ? "clear"
      : "vague";

  // `has` is a plain substring test, so "pre-revenue" contains "revenue" and
  // used to read as revenue — which pushed a bootstrapped, no-product startup
  // to stage 4 and priced it in the revenue band. Check the negations first
  // and short-circuit; an explicit "we are pre-revenue" outranks any keyword
  // that happens to appear later in the same text.
  const deniesRevenue = has(
    "pre-revenue", "pre revenue", "prerevenue",
    "no revenue", "zero revenue", "without revenue", "little revenue",
    "not generating revenue", "yet to generate revenue", "no paying customer",
    "not yet monetis", "not yet monetiz", "no monetis", "no monetiz",
    "haven't monetis", "havent monetis", "yet to monetis",
  );

  // "no paying customers yet" contains both "customer" and "paying", so the
  // flat keyword list below read an explicit denial as a positive. Found by
  // running the live free path with "Pre-revenue, no paying customers yet",
  // which came back hasCustomers: true — the product rewarding a founder's
  // honesty with a wrong answer, which is the worst error a valuation can make.
  //
  // Deliberately does NOT treat "no revenue" as denying customers: a free
  // product can have plenty of users and no revenue at all.
  const deniesCustomers = has(
    "no customer", "no paying customer", "zero customer", "zero paying",
    "no client", "no user", "no paying user", "without customer",
    "not have customer", "not have any customer", "yet to get customer",
    "haven't landed", "havent landed", "no one is using", "nobody is using",
  );

  // Figures the founder actually wrote: revenue (MRR / ARR / "A$36,000 in
  // the last 6 months"), the ask, a SAFE cap or pre-money, paid pilots.
  // Parsed from the raw text (case and diacritics intact), never inferred.
  const figures = parseFinancialFigures(input.rawText);

  const keywordBand: SVIExtractedSignals["revenueBand"] = deniesRevenue
    ? "pre-revenue"
    : has("mrr", "arr", "monthly revenue", "revenue", "paying", "$1m", "$500k", "1m arr")
      ? has("$1m", "$2m", "1m arr", "scaling", "growth stage")
        ? "scaling"
        : has("$100k", "$200k", "$500k", "growing")
          ? "growing"
          : "early"
      : "pre-revenue";

  // A stated revenue figure sets the band by magnitude; the keyword band is
  // only the fallback when no figure was given. "$1m" in a market-size
  // sentence must not read as A$1M ARR when the founder wrote A$72k.
  const revenueBand: SVIExtractedSignals["revenueBand"] =
    !deniesRevenue && figures.revenue
      ? figures.revenue.arrAud >= 1_000_000
        ? "scaling"
        : figures.revenue.arrAud >= 100_000
          ? "growing"
          : "early"
      : keywordBand;

  // Evidence quality — G14-S36 / D4: bounded by the ORIGIN of the input, never
  // by its words. The pre-S36 ladder read "stripe" / "invoice" / "asic audit"
  // in the founder's prose as connected_source / transaction_data /
  // third_party_verified — the party making the claim was grading it.
  // Founder text is self_declared (public_url when it links somewhere we can
  // open); a founder-uploaded document is document_uploaded; anything higher
  // has to come from a connector row, the tech / repo audit overlays below,
  // or a human reviewer (lib/evidence/confidence-cap.ts).
  const isDocumentUpload = Boolean(input.fileName && /\.(pdf|doc|docx|xlsx|csv)$/i.test(input.fileName));
  const evidenceLevel: keyof typeof EVIDENCE_CONFIDENCE = isDocumentUpload
    ? cappedLevel({ requested: "document_uploaded", origin: "founder_upload" })
    : cappedLevel({ requested: "public_url", origin: "founder_text", hasUrl: textHasUrl(input.rawText) });

  // Same negation trap as revenue, one field over: "Bootstrapped, no external
  // funding" contains "funding", so the old flat list read a company that had
  // just told us it is not raising as a company that is.
  //
  // An explicit raise verb still wins over the denial, because "bootstrapped
  // so far, now raising a seed round" is one of the commonest things a founder
  // writes and both halves are true. Only a bare mention of funding or
  // investment defers to the denial.
  const deniesRaise = has(
    "no external funding", "no outside funding", "no funding",
    "no external investment", "no investment", "without funding",
    "not raising", "not fundraising", "self-funded", "self funded",
  );
  const assertsRaise = has(
    "raising", "raise", "seed round", "pre-seed round", "series a", "series b",
    "looking to raise", "open round",
  );
  const targetRaiseMentioned =
    assertsRaise || figures.ask != null || (!deniesRaise && has("funding", "investment", "series"));

  const sector = detectSector(text);

  const statedFigures: Pick<
    SVIExtractedSignals,
    | "mrrAud"
    | "arrAud"
    | "revenueMonths"
    | "revenueKind"
    | "raiseAskAud"
    | "statedCapAud"
    | "statedCapKind"
    | "pilotRevenueAud"
    | "pilotCount"
  > = {};
  if (figures.revenue && !deniesRevenue) {
    statedFigures.mrrAud = figures.revenue.mrrAud;
    statedFigures.arrAud = figures.revenue.arrAud;
    statedFigures.revenueKind = figures.revenue.kind;
    if (figures.revenue.periodMonths != null) statedFigures.revenueMonths = figures.revenue.periodMonths;
  }
  if (figures.ask) statedFigures.raiseAskAud = figures.ask.amountAud;
  if (figures.cap) {
    statedFigures.statedCapAud = figures.cap.amountAud;
    statedFigures.statedCapKind = figures.cap.kind;
  }
  if (figures.pilots) {
    statedFigures.pilotRevenueAud = figures.pilots.amountEachAud;
    if (figures.pilots.count != null) statedFigures.pilotCount = figures.pilots.count;
  }

  const signals: SVIExtractedSignals = {
    hasCoFounder:
      has("co-founder", "cofounder", "co founder", "team of", "both founders", "founding team") ||
      COFOUNDER_COUNT_RE.test(text),
    founderExperience,
    founderSectorFit: has("background in", "worked in", "experience in", "years in", "domain"),
    hasAdvisors: hasPos("advisor", "mentor", "angel", "board member"),
    marketSize,
    problemClarity,
    hasCustomerInterviews: hasPos("customer interview", "user interview", "discovery call", "survey"),
    isAIWrapper,
    hasMoat,
    hasNetworkEffect,
    hasDataAdvantage,
    hasSwitchingCosts,
    sector,
    hasProduct: hasPos("product", "app", "platform", "tool", "software", "mvp", "beta", "saas"),
    hasDemo: hasPos("demo", "prototype", "proof of concept", "poc", "live"),
    hasSourceCode: hasPos("github", "gitlab", "bitbucket", "source code", "repository", "open source"),
    hasWebsite: hasPos("website", "landing page", "domain", ".com", ".au", "online"),
    hasApp: hasPos("ios", "android", "app store", "play store", "mobile app"),
    hasRevenue: revenueBand !== "pre-revenue",
    revenueBand,
    hasCustomers: !deniesCustomers &&
      has("customer", "client", "user", "paying", "subscriber", "member"),
    hasSocialProof: hasPos("linkedin", "twitter", "instagram", "facebook", "tiktok", "youtube",
                       "social", "followers", "community", "discord", "telegram"),
    hasAnalytics: hasPos("analytics", "search console", "ga4", "mixpanel", "amplitude", "data"),
    hasCapTable: hasPos("cap table", "equity", "shares", "shareholding", "ownership", "stake"),
    hasVesting: hasPos("vesting", "cliff", "4 year", "12 month cliff"),
    hasShareholdersAgreement: hasPos("shareholders agreement", "sha", "shareholders deed"),
    hasBoardCadence: hasPos("board meeting", "board minutes", "quarterly meeting", "board cadence"),
    hasFinancialAudit: hasPos("audit", "audited", "financial audit", "big 4", "pwc", "deloitte"),
    esopAllocated: hasPos("esop", "option pool", "employee options", "eso", "share option"),
    hasPitchDeck: hasPos("pitch deck", "deck", "presentation", "slideshow"),
    hasFinancialModel: hasPos("financial model", "p&l", "revenue forecast", "financial projection", "cashflow"),
    hasDataRoom: hasPos("data room", "dataroom", "due diligence", "dd folder"),
    targetRaiseMentioned,
    raiseMentioned: targetRaiseMentioned,
    hasABN: hasPos("abn", "australian business number", "asic", "registered company"),
    hasIPProtection: hasPos("patent", "trademark", "copyright", "ip protection"),
    hasContracts: hasPos("contract", "agreement", "terms of service", "tos"),
    hasLegalDocs: hasPos("legal", "lawyer", "solicitor", "company constitution"),
    evidenceLevel,
    ...statedFigures,
  };

  // ── Evidence overlay: boost signals from uploaded/connected evidence ──────
  if (evidenceItems?.length) {
    for (const ev of evidenceItems) {
      switch (ev.evidence_type) {
        case "document":
        case "document_uploaded":
          if (ev.dimension === "ptd") { signals.hasProduct = true; signals.hasDemo = true; }
          if (ev.dimension === "iri") { signals.hasPitchDeck = true; }
          if (ev.dimension === "cgh") { signals.hasShareholdersAgreement = true; }
          if (ev.dimension === "lco") { signals.hasIPProtection = true; signals.hasContracts = true; }
          break;
        case "url":
          if (ev.dimension === "ptd") { signals.hasWebsite = true; signals.hasProduct = true; }
          break;
        case "github":
          signals.hasSourceCode = true;
          signals.hasProduct = true;
          // If GitHub evidence is in the "tre" (traction) dimension, it represents
          // commit activity — boost traction signals accordingly
          if (ev.dimension === "tre") {
            signals.hasAnalytics = true;
            signals.hasSocialProof = true;
          }
          break;
        case "analytics":
          signals.hasAnalytics = true;
          break;
        case "stripe":
          signals.hasRevenue = true; signals.hasCustomers = true;
          if (!signals.revenueBand || signals.revenueBand === "pre-revenue") {
            signals.revenueBand = "early";
          }
          break;
        default: {
          // G19-S43: an Evidence Hub row (catalogue code) moves the flags it evidences.
          const flags = HUB_CODE_SIGNALS[ev.evidence_type];
          if (flags) {
            for (const flag of flags) (signals as unknown as Record<string, unknown>)[flag] = true;
            if ((ev.evidence_type === "revenue_proof" || ev.evidence_type === "mrr_dashboard") && (!signals.revenueBand || signals.revenueBand === "pre-revenue")) signals.revenueBand = "early";
          }
        }
      }
      // Boost confidence from a connector row. The stored level is re-capped
      // as connector origin (S36) so a row can never carry the whole analysis
      // to third_party_verified; only a reviewer approval does that and it
      // lives on the row's is_verified flag, not here. Never lowers.
      if (ev.confidence_level === "connected_source" || ev.confidence_level === "transaction_data") {
        const lvl = cappedLevel({ requested: ev.confidence_level, origin: "connector" });
        if (EVIDENCE_CONFIDENCE[lvl] > EVIDENCE_CONFIDENCE[signals.evidenceLevel]) signals.evidenceLevel = lvl;
      } else if (ev.origin) {
        // G19-S43: a row that names its origin (Evidence Hub) is capped by that
        // origin — founder uploads reach document_uploaded, a reviewer-signed
        // row may reach third_party_verified. Never lowers.
        const lvl = cappedLevel({ requested: ev.confidence_level, origin: ev.origin });
        if (EVIDENCE_CONFIDENCE[lvl] > EVIDENCE_CONFIDENCE[signals.evidenceLevel]) signals.evidenceLevel = lvl;
      }
    }
  }

  // ── Tech audit overlay: auto-populate signals from deep website analysis ───
  if (techAudit) {
    // Website is live and reachable
    signals.hasWebsite = true;
    signals.hasProduct = true;

    // Upgrade evidence level — machine-verified is stronger than self-declared
    if (signals.evidenceLevel === "self_declared" || signals.evidenceLevel === "public_url") {
      signals.evidenceLevel = "connected_source";
    }

    // Product maturity signals
    const pm = techAudit.productMaturity;
    if (pm.hasSitemap && pm.sitemapPageCount >= 5) signals.hasProduct = true;
    if (pm.hasLoginForm || pm.hasDashboard) signals.hasDemo = true;
    if (pm.hasPWA) signals.hasApp = true;
    if (pm.githubLink) signals.hasSourceCode = true;

    // Traction signals from website content
    if (pm.hasTestimonials || pm.hasCustomerLogos) {
      signals.hasCustomers = true;
      signals.hasSocialProof = true;
    }
    if (pm.socialLinks.length >= 2) signals.hasSocialProof = true;

    // Analytics detected
    if (techAudit.techStack.analytics.length > 0) signals.hasAnalytics = true;

    // Payment integration detected — indicates revenue capability
    // NOTE: Payment JS on a page != confirmed revenue. We set hasProduct but
    // do NOT upgrade revenueBand automatically. Revenue needs transaction proof.
    if (techAudit.techStack.payments.length > 0) {
      signals.hasProduct = true;
    }

    // Tech moat signals
    const ts = techAudit.techStack;
    const isGenericCMS = ts.cms === "Wix" || ts.cms === "Squarespace";
    if (!isGenericCMS && ts.frameworks.length > 0) {
      // Custom-built product = stronger technical moat
      signals.hasMoat = signals.hasMoat || ts.frameworks.length >= 2;
      signals.hasSwitchingCosts = signals.hasSwitchingCosts || (pm.hasLoginForm && pm.hasDashboard);
    }

    // API sophistication = data advantage signal
    if (techAudit.evidenceLabels.some((l) => l.includes("GraphQL") || l.includes("/api/v"))) {
      signals.hasDataAdvantage = true;
    }
  }

  // ── GitHub repo audit overlay: deep codebase analysis → auto-populate signals ─
  if (repoAudit) {
    signals.hasSourceCode = true;
    signals.hasProduct = true;

    // Upgrade evidence level — machine-verified codebase analysis
    if (signals.evidenceLevel === "self_declared" || signals.evidenceLevel === "public_url") {
      signals.evidenceLevel = "connected_source";
    }

    // Architecture signals → product maturity
    const arch = repoAudit.architecture;
    if (arch.frameworks.length > 0) signals.hasProduct = true;
    if (arch.hasTypescript) signals.hasProduct = true;

    // CI/CD → demo/deployment = product is live
    if (repoAudit.cicd.hasCD) signals.hasDemo = true;

    // Testing → product quality
    if (repoAudit.testing.estimatedTestMaturity === "comprehensive" || repoAudit.testing.estimatedTestMaturity === "moderate") {
      signals.hasDemo = true;
    }

    // Activity → traction
    if (repoAudit.activity.isActivelyMaintained) {
      signals.hasSocialProof = signals.hasSocialProof || repoAudit.activity.starsCount >= 10;
    }
    if (repoAudit.activity.commitFrequencyTier === "intense" || repoAudit.activity.commitFrequencyTier === "strong") {
      signals.hasAnalytics = true;  // Strong activity = measurable traction
    }

    // Multi-contributor = team signal
    if (repoAudit.activity.contributors >= 2) {
      signals.hasCoFounder = signals.hasCoFounder || repoAudit.activity.contributors >= 2;
    }
    if (repoAudit.activity.contributors >= 3) {
      signals.hasAdvisors = true;  // 3+ contributors = team depth
    }

    // Tech moat signals from codebase analysis
    if (arch.hasMonorepo && arch.frameworks.length >= 2) {
      signals.hasMoat = true;
      signals.hasSwitchingCosts = true;
    }
    if (repoAudit.dependencies.notableLibs.some((l) =>
      l.includes("AI") || l.includes("OpenAI") || l.includes("Anthropic") || l.includes("TensorFlow") || l.includes("LangChain")
    )) {
      signals.hasDataAdvantage = true;
    }

    // Documentation → investor readiness
    if (repoAudit.documentation.hasApiDocs) {
      signals.hasProduct = true;
    }
  }

  // ── Metrics overlay: auto-set signals from real startup_metrics data ───────
  if (metrics) {
    const mrr = metrics.mrr ?? 0;
    const users = metrics.users_total ?? 0;
    const nps = metrics.nps ?? 0;

    // Revenue signals from actual MRR — connected data outranks the text.
    if (mrr > 0) {
      signals.hasRevenue = true;
      signals.mrrAud = mrr;
      signals.arrAud = metrics.arr && metrics.arr > 0 ? metrics.arr : mrr * 12;
      signals.revenueKind = "mrr";
      if (mrr > 10000 && (signals.revenueBand === "pre-revenue" || signals.revenueBand === "early" || signals.revenueBand === "growing")) {
        signals.revenueBand = "scaling";
      } else if (mrr > 1000 && (signals.revenueBand === "pre-revenue" || signals.revenueBand === "early")) {
        signals.revenueBand = "growing";
      } else if (signals.revenueBand === "pre-revenue") {
        signals.revenueBand = "early";
      }
    }

    // User signals from actual user count
    if (users > 0) {
      signals.hasCustomers = true;
    }

    // NPS signals — social proof from real customer satisfaction data
    if (nps > 0) {
      signals.hasSocialProof = true;
    }
  }

  return signals;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const clamp = (v: number, min = 0, max = Infinity) => Math.max(min, Math.min(max, v));

function calcPercentileRank(
  svi: number,
  stage: number,
): number {
  const band = SVI_BENCHMARKS[stage];
  if (!band) return 50;
  if (svi >= band.p90) return 90;
  if (svi >= band.p75) return 75;
  if (svi >= band.p50) return 50;
  if (svi >= band.p25) return 25;
  return 10;
}

// ─── S-R5 §C.7: cap table → CGH ──────────────────────────────────────────────
//
// The equity register (shareholders + esop_pool, read by
// lib/svi/cap-table-input.ts) is a fact the keyword extractor cannot see.
// When it is passed, the register overrides the "cap table referenced" /
// "vesting" / "ESOP" / "SHA" keyword flags (a register beats a mention) and
// adds two register-only signals: an ESOP pool inside the AU seed norm
// (8–20 %) and a founder majority (50–90 %). Fail-soft: omitted → CGH is the
// keyword score it always was.
export interface CapTableInput {
  /** Founders' share of fully-diluted equity, 0–100. */
  founderPct: number | null;
  /** ESOP pool share, 0–100. */
  esopPct: number | null;
  /** Investors' share, 0–100. */
  investorPct: number | null;
  /** Any holder carries a vesting schedule. */
  vestingFlag: boolean;
  /** A shareholders agreement is on file (onchain_documents / data room). */
  shaFlag: boolean;
  holders?: number;
}

/** AU seed norm for the ESOP pool (cfo-esop-scoring: +10 inside 10–20 %; the register test uses 8–20). */
export const CAP_TABLE_ESOP_NORM = { min: 8, max: 20 } as const;
export const CAP_TABLE_FOUNDER_MAJORITY = { min: 50, max: 90 } as const;

function pct(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Signals with the register facts folded in (exported for the CGH delta test). */
export function applyCapTableInput(signals: SVIExtractedSignals, capTable: CapTableInput | undefined | null): SVIExtractedSignals {
  if (!capTable) return signals;
  const esop = pct(capTable.esopPct);
  return {
    ...signals,
    hasCapTable: true,
    hasVesting: signals.hasVesting || capTable.vestingFlag === true,
    hasShareholdersAgreement: signals.hasShareholdersAgreement || capTable.shaFlag === true,
    esopAllocated: signals.esopAllocated || (esop !== null && esop > 0),
  };
}

// ─── SVI v2.2 computation ────────────────────────────────────────────────────
export function computeSVI(
  inputSignals: SVIExtractedSignals,
  weeklyDelta?: number,
  techAuditBoosts?: { ptdBoost: number; svmBoost: number; treBoost: number; lcoBoost: number },
  repoAuditBoosts?: { ptdBoost: number; svmBoost: number; ftvBoost: number; treBoost: number },
  metricsBonus?: number,
  ciBoosts?: CIBoosts,
  /**
   * Optional evidence-completeness boosts derived from `assessEvidenceQuality()`.
   * Pass in when calling computeSVI server-side with access to the evidence DB.
   * lco_pct: completeness % of LCO dimension (0-100)
   * overall_pct: overall evidence completeness % (0-100)
   * Fail-soft: if omitted, LCO is unchanged.
   */
  evidenceBoosts?: { lco_pct: number; overall_pct: number },
  /**
   * S-R5: the equity register (founder / ESOP / investor %, vesting, SHA)
   * from lib/svi/cap-table-input.ts. Overrides the CGH keyword flags and
   * adds the register-only bonuses. Fail-soft: omitted → unchanged.
   */
  capTableInput?: CapTableInput | null,
  /**
   * G14-S36 (F-6): `projects.verification_level` 0–5 when the caller has the
   * project. Scales the ladder confidence by 0.85–1.10, bounded so a
   * self_declared analysis never reads above document_uploaded. Fail-soft:
   * omitted / null → the ladder confidence, exactly as before.
   */
  verificationLevel?: number | null,
): SVIAnalysis {
  const signals = applyCapTableInput(inputSignals, capTableInput);
  const ladderConfidence = EVIDENCE_CONFIDENCE[signals.evidenceLevel] ?? 0.20;
  const verification = verificationLevel == null ? null : verificationMeta(verificationLevel);
  const confidence = verification
    ? boundedVerificationConfidence(ladderConfidence, verification.level, nextRungConfidence(signals.evidenceLevel))
    : ladderConfidence;

  // G19-S41 ledger helpers. A keyword / figure read from the founder's own
  // input is graded by the ORIGIN of that input (S36): prose = self_declared,
  // prose with a link = public_url, an uploaded file = document_uploaded. A
  // connector or audit overlay lifts the ladder above those rungs but never
  // tells us which flag it set, so text flags keep the input-origin rung.
  const declared: SviSignalSource =
    signals.evidenceLevel === "public_url" || signals.evidenceLevel === "document_uploaded" ? signals.evidenceLevel : "self_declared";
  /** Record a signal on a dimension ledger and hand the label back to the prose list. */
  const note = (ledger: SVIScoreSignal[], signal: string, points: number, source: SviSignalSource = declared, scale?: "adjustment"): string => {
    ledger.push(scale ? { signal, points, source, scale } : { signal, points, source });
    return signal;
  };

  // ── Dimension 1: FTV — Founder & Team Value (15%) ──────────────────────────
  const ftvBase = 50;
  let ftvRaw = ftvBase;
  const ftvEvidence: string[] = [];
  const ftvGaps: string[] = [];
  const ftvB: SVIScoreSignal[] = [];

  if (signals.founderExperience === "serial") {
    ftvRaw += 35; ftvEvidence.push(note(ftvB, "Serial founder with exits", 35));
  } else if (signals.founderExperience === "experienced") {
    ftvRaw += 20; ftvEvidence.push(note(ftvB, "Experienced founder (10+ years)", 20));
  } else {
    ftvGaps.push("Add founder background and track record");
  }
  if (signals.hasCoFounder) { ftvRaw += 15; ftvEvidence.push(note(ftvB, "Co-founder team", 15)); }
  else { ftvGaps.push("Consider adding a co-founder for complementary skills"); }

  if (signals.founderSectorFit) { ftvRaw += 10; ftvEvidence.push(note(ftvB, "Domain expertise in target sector", 10)); }
  else { ftvGaps.push("Highlight relevant domain experience"); }

  if (signals.hasAdvisors) { ftvRaw += 8; ftvEvidence.push(note(ftvB, "Named advisors or mentors identified", 8)); }
  else { ftvGaps.push("Add named advisors or industry mentors to strengthen credibility"); }

  // G14-S37: the structured execution rubric (founder profile, canonical).
  // Evidence + gap lines only — the four flags above already carry the
  // profile's answer, so the FTV points stay comparable with pre-S37 rows.
  if (signals.founderExecution) {
    const fe = signals.founderExecution;
    ftvEvidence.push(`Founder execution ${fe.score}/100 (rubric v${fe.rubricVersion}${fe.capped ? `, self-reported — capped at ${fe.score}` : ""})`);
    if (fe.capped) ftvGaps.push("Lift the execution cap: ask an evaluator to check references, or upload your LinkedIn PDF so the parser confirms years and employers");
  }

  // Repo audit boost for FTV (engineering team quality)
  if (repoAuditBoosts && repoAuditBoosts.ftvBoost !== 0) {
    ftvRaw += repoAuditBoosts.ftvBoost;
    if (repoAuditBoosts.ftvBoost > 0) ftvEvidence.push(note(ftvB, `Code audit: +${repoAuditBoosts.ftvBoost} (team quality, testing, CI/CD maturity)`, repoAuditBoosts.ftvBoost, "audit"));
    else ftvEvidence.push(note(ftvB, `Code audit: ${repoAuditBoosts.ftvBoost} (engineering gaps detected)`, repoAuditBoosts.ftvBoost, "audit"));
  }

  const ftvScore = clamp(ftvRaw, 0, 100);
  const ftvAdj = Math.round((ftvScore - 50) * 0.15 * confidence);

  // ── Dimension 2: MPC — Market & Problem Clarity (18%) ─────────────────────
  const mpcBase = 50;
  let mpcRaw = mpcBase;
  const mpcEvidence: string[] = [];
  const mpcGaps: string[] = [];
  const mpcB: SVIScoreSignal[] = [];

  if (signals.problemClarity === "validated") {
    mpcRaw += 25; mpcEvidence.push(note(mpcB, "Validated problem with customer proof", 25));
  } else if (signals.problemClarity === "clear") {
    mpcRaw += 10; mpcEvidence.push(note(mpcB, "Clear problem statement", 10));
    mpcGaps.push("Add customer validation proof (interviews, LOIs, surveys)");
  } else {
    mpcGaps.push("Clarify the problem being solved");
  }

  if (signals.marketSize === "large") {
    mpcRaw += 20; mpcEvidence.push(note(mpcB, "Large addressable market (billion+)", 20));
  } else if (signals.marketSize === "medium") {
    mpcRaw += 12; mpcEvidence.push(note(mpcB, "Medium addressable market (hundreds of millions)", 12));
  } else if (signals.marketSize === "small") {
    mpcRaw += 5; mpcEvidence.push(note(mpcB, "Small / niche addressable market", 5));
  } else {
    mpcGaps.push("Define total addressable market size (TAM/SAM/SOM)");
  }

  if (signals.hasCustomerInterviews) { mpcRaw += 8; mpcEvidence.push(note(mpcB, "Customer interviews documented", 8)); }
  else { mpcGaps.push("Document at least 5 customer discovery interviews"); }

  const mpcScore = clamp(mpcRaw, 0, 100);
  const mpcAdj = Math.round((mpcScore - 50) * 0.18 * confidence);

  // ── Dimension 3: PTD — Product & Technical Depth (12%) ────────────────────
  const ptdBase = 50;
  let ptdRaw = ptdBase;
  const ptdEvidence: string[] = [];
  const ptdGaps: string[] = [];
  const ptdB: SVIScoreSignal[] = [];

  if (signals.hasDemo) { ptdRaw += 20; ptdEvidence.push(note(ptdB, "Demo or prototype available", 20)); }
  else { ptdGaps.push("Create a live demo or prototype"); }

  if (signals.hasSourceCode) { ptdRaw += 15; ptdEvidence.push(note(ptdB, "Source code repository linked", 15)); }
  else { ptdGaps.push("Link GitHub/GitLab repository"); }

  if (signals.hasApp) { ptdRaw += 10; ptdEvidence.push(note(ptdB, "Mobile app present", 10)); }

  if (signals.hasWebsite) { ptdRaw += 5; ptdEvidence.push(note(ptdB, "Website or landing page present", 5)); }
  else { ptdGaps.push("Create a public website or landing page"); }

  if (signals.hasProduct) { ptdRaw += 10; ptdEvidence.push(note(ptdB, "Product described or referenced", 10)); }

  // Tech audit boost for PTD
  if (techAuditBoosts && techAuditBoosts.ptdBoost !== 0) {
    ptdRaw += techAuditBoosts.ptdBoost;
    if (techAuditBoosts.ptdBoost > 0) ptdEvidence.push(note(ptdB, `Tech audit: +${techAuditBoosts.ptdBoost} (security, performance, stack)`, techAuditBoosts.ptdBoost, "audit"));
    else ptdEvidence.push(note(ptdB, `Tech audit: ${techAuditBoosts.ptdBoost} (technical gaps detected)`, techAuditBoosts.ptdBoost, "audit"));
  }

  // Repo audit boost for PTD (architecture, CI/CD, testing, code quality)
  if (repoAuditBoosts && repoAuditBoosts.ptdBoost !== 0) {
    ptdRaw += repoAuditBoosts.ptdBoost;
    if (repoAuditBoosts.ptdBoost > 0) ptdEvidence.push(note(ptdB, `Code audit: +${repoAuditBoosts.ptdBoost} (architecture, CI/CD, testing)`, repoAuditBoosts.ptdBoost, "audit"));
    else ptdEvidence.push(note(ptdB, `Code audit: ${repoAuditBoosts.ptdBoost} (codebase gaps detected)`, repoAuditBoosts.ptdBoost, "audit"));
  }

  const ptdScore = clamp(ptdRaw, 0, 100);
  const ptdAdj = Math.round((ptdScore - 50) * 0.12 * confidence);

  // ── Dimension 4: TRE — Traction & Revenue Evidence (20%) ─────────────────
  const treBase = 30;
  let treRaw = treBase;
  const treEvidence: string[] = [];
  const treGaps: string[] = [];
  const treB: SVIScoreSignal[] = [];

  if (signals.revenueBand === "scaling") {
    treRaw = 90; treEvidence.push(note(treB, "Scaling revenue ($1M+ ARR range)", 90 - treBase));
  } else if (signals.revenueBand === "growing") {
    treRaw = 70; treEvidence.push(note(treB, "Growing revenue ($100k–$500k ARR range)", 70 - treBase));
  } else if (signals.revenueBand === "early") {
    treRaw = 50; treEvidence.push(note(treB, "Early revenue traction", 50 - treBase));
    treGaps.push("Scale to $100k ARR to lift Traction & Revenue score");
  } else {
    treGaps.push("Get first paying customer to significantly lift Traction & Revenue score");
  }

  if (signals.hasCustomers) { treRaw = Math.min(100, treRaw + 8); treEvidence.push(note(treB, "Customer proof present", 8)); }
  if (signals.hasAnalytics) { treRaw = Math.min(100, treRaw + 8); treEvidence.push(note(treB, "Analytics connected", 8)); }
  else { treGaps.push("Connect Google Analytics or Search Console"); }

  if (signals.hasSocialProof) { treRaw = Math.min(100, treRaw + 5); treEvidence.push(note(treB, "Social proof / community present", 5)); }

  // Tech audit boost for TRE
  if (techAuditBoosts && techAuditBoosts.treBoost > 0) {
    treRaw = Math.min(100, treRaw + techAuditBoosts.treBoost);
    treEvidence.push(note(treB, `Tech audit: +${techAuditBoosts.treBoost} (social/analytics/testimonials)`, techAuditBoosts.treBoost, "audit"));
  }

  // Repo audit boost for TRE (commit activity, stars, forks)
  if (repoAuditBoosts && repoAuditBoosts.treBoost > 0) {
    treRaw = Math.min(100, treRaw + repoAuditBoosts.treBoost);
    treEvidence.push(note(treB, `Code audit: +${repoAuditBoosts.treBoost} (commit activity, community traction)`, repoAuditBoosts.treBoost, "audit"));
  }

  const treScore = clamp(treRaw, 0, 100);
  const treAdj = Math.round((treScore - 50) * 0.20 * confidence);

  // ── Dimension 5: CGH — Cap Table & Governance Health (12%) ───────────────
  const cghBase = 40;
  let cghRaw = cghBase;
  const cghEvidence: string[] = [];
  const cghGaps: string[] = [];
  const cghB: SVIScoreSignal[] = [];

  const register = capTableInput ?? null;
  const regFounder = register ? pct(register.founderPct) : null;
  const regEsop = register ? pct(register.esopPct) : null;

  if (signals.hasCapTable) { cghRaw += 20; cghEvidence.push(register ? note(cghB, `Equity register on file (${register.holders ?? "?"} holders; founders ${regFounder ?? "?"} %, ESOP ${regEsop ?? 0} %, investors ${pct(register.investorPct) ?? 0} %)`, 20, "connected_source") : note(cghB, "Cap table referenced", 20)); }
  else { cghGaps.push("Create a cap table with founder equity split"); }

  if (signals.hasVesting) { cghRaw += 15; cghEvidence.push(register?.vestingFlag ? note(cghB, "Vesting schedule recorded in the register", 15, "connected_source") : note(cghB, "Vesting schedule in place", 15)); }
  else { cghGaps.push("Add founder vesting (standard: 4 years, 1 year cliff)"); }

  if (signals.hasShareholdersAgreement) { cghRaw += 15; cghEvidence.push(register?.shaFlag ? note(cghB, "Shareholders agreement on file", 15, "connected_source") : note(cghB, "Shareholders agreement referenced", 15)); }
  else { cghGaps.push("Create a shareholders agreement (SHA)"); }

  if (signals.esopAllocated) { cghRaw += 10; cghEvidence.push(regEsop !== null && regEsop > 0 ? note(cghB, `ESOP pool ${regEsop} % in the register`, 10, "connected_source") : note(cghB, "ESOP/option pool allocated", 10)); }
  else { cghGaps.push("Allocate ESOP pool (8–15% is standard AU seed)"); }

  // Register-only signals (S-R5): pool inside the AU norm, founder majority.
  if (register) {
    if (regEsop !== null && regEsop >= CAP_TABLE_ESOP_NORM.min && regEsop <= CAP_TABLE_ESOP_NORM.max) { cghRaw += 5; cghEvidence.push(note(cghB, `ESOP pool within the AU seed norm (${CAP_TABLE_ESOP_NORM.min}–${CAP_TABLE_ESOP_NORM.max} %)`, 5, "connected_source")); }
    else if (regEsop !== null && regEsop > CAP_TABLE_ESOP_NORM.max) { cghGaps.push(`ESOP pool ${regEsop} % is above the AU norm — investors will ask why`); }
    if (regFounder !== null && regFounder >= CAP_TABLE_FOUNDER_MAJORITY.min && regFounder <= CAP_TABLE_FOUNDER_MAJORITY.max) { cghRaw += 5; cghEvidence.push(note(cghB, `Founders hold ${regFounder} % — a fundable majority`, 5, "connected_source")); }
    else if (regFounder !== null && regFounder < CAP_TABLE_FOUNDER_MAJORITY.min) { cghGaps.push(`Founders hold ${regFounder} % — below 50 % before a priced round is a dilution flag`); }
  }

  if (signals.hasBoardCadence) { cghRaw += 10; cghEvidence.push(note(cghB, "Regular board cadence established", 10)); }
  else { cghGaps.push("Establish quarterly board meetings with minutes"); }

  if (signals.hasFinancialAudit) { cghRaw += 15; cghEvidence.push(note(cghB, "Financial audit completed", 15)); }

  const cghScore = clamp(cghRaw, 0, 100);
  const cghAdj = Math.round((cghScore - 50) * 0.12 * confidence);

  // ── Dimension 6: IRI — Investor Readiness Index (10%) ────────────────────
  const iriBase = 40;
  let iriRaw = iriBase;
  const iriEvidence: string[] = [];
  const iriGaps: string[] = [];
  const iriB: SVIScoreSignal[] = [];

  if (signals.hasPitchDeck) { iriRaw += 25; iriEvidence.push(note(iriB, "Pitch deck available", 25)); }
  else { iriGaps.push("Upload a pitch deck to the Evidence Vault"); }

  if (signals.hasFinancialModel) { iriRaw += 20; iriEvidence.push(note(iriB, "Financial model uploaded", 20)); }
  else { iriGaps.push("Add a financial model or revenue forecast"); }

  if (signals.hasDataRoom) { iriRaw += 25; iriEvidence.push(note(iriB, "Data room prepared", 25)); }
  else { iriGaps.push("Create a data room / due diligence folder"); }

  if (signals.targetRaiseMentioned) { iriRaw += 10; iriEvidence.push(note(iriB, "Raise target mentioned", 10)); }
  else { iriGaps.push("State your raise amount and intended use of funds"); }

  const iriScore = clamp(iriRaw, 0, 100);
  const iriAdj = Math.round((iriScore - 50) * 0.10 * confidence);

  // ── Dimension 7: LCO — Legal & Compliance (8%) ───────────────────────────
  const lcoBase = 40;
  let lcoRaw = lcoBase;
  const lcoEvidence: string[] = [];
  const lcoGaps: string[] = [];
  const lcoB: SVIScoreSignal[] = [];

  if (signals.hasABN) { lcoRaw += 20; lcoEvidence.push(note(lcoB, "ABN/ASIC registration confirmed", 20)); }
  else { lcoGaps.push("Register with ASIC and obtain ABN"); }

  if (signals.hasIPProtection) { lcoRaw += 15; lcoEvidence.push(note(lcoB, "IP protection in place (patent, trademark, copyright)", 15)); }
  else { lcoGaps.push("Consider filing a trademark or provisional patent"); }

  if (signals.hasContracts) { lcoRaw += 10; lcoEvidence.push(note(lcoB, "Contracts or ToS documented", 10)); }
  else { lcoGaps.push("Draft customer contracts or terms of service"); }

  if (signals.hasLegalDocs) { lcoRaw += 15; lcoEvidence.push(note(lcoB, "Legal documentation present", 15)); }
  else { lcoGaps.push("Engage a solicitor to draft company constitution and legal docs"); }

  // Tech audit boost for LCO (security headers = compliance maturity)
  if (techAuditBoosts && techAuditBoosts.lcoBoost > 0) {
    lcoRaw += techAuditBoosts.lcoBoost;
    lcoEvidence.push(note(lcoB, `Tech audit: +${techAuditBoosts.lcoBoost} (HTTPS + security headers)`, techAuditBoosts.lcoBoost, "audit"));
  }

  const lcoScore = clamp(lcoRaw, 0, 100);
  let lcoAdj = Math.round((lcoScore - 50) * 0.08 * confidence);

  // Evidence-completeness bonus/penalty for LCO (fail-soft if not provided)
  try {
    if (evidenceBoosts) {
      if (evidenceBoosts.lco_pct < 50) {
        lcoAdj -= 10;
        lcoGaps.push(note(lcoB, "Evidence vault: LCO documents less than 50% complete — upload legal docs to unlock full score", -10, "document_uploaded", "adjustment"));
      }
      if (evidenceBoosts.overall_pct > 75) {
        lcoAdj += 5;
        lcoEvidence.push(note(lcoB, "Evidence vault: overall completeness >75% — compliance bonus applied", 5, "document_uploaded", "adjustment"));
      }
    }
  } catch {
    // Fail soft — leave lcoAdj unchanged if evidenceBoosts causes any error
  }

  // ── Dimension 8: SVM — Strategic Vision & Moat (5%) ──────────────────────
  const svmBase = 35;
  let svmRaw = svmBase;
  const svmEvidence: string[] = [];
  const svmGaps: string[] = [];
  const svmB: SVIScoreSignal[] = [];

  if (signals.hasMoat) { svmRaw += 35; svmEvidence.push(note(svmB, "Defensible moat or competitive advantage identified", 35)); }
  else { svmGaps.push("Articulate your defensible advantage (data, network, switching cost)"); }

  if (signals.hasNetworkEffect) { svmRaw += 20; svmEvidence.push(note(svmB, "Network effect present", 20)); }

  if (signals.hasDataAdvantage) { svmRaw += 15; svmEvidence.push(note(svmB, "Proprietary data advantage identified", 15)); }

  if (signals.hasSwitchingCosts) { svmRaw += 15; svmEvidence.push(note(svmB, "Switching costs or lock-in mechanism present", 15)); }

  // Tech audit boost for SVM (custom tech stack = moat)
  if (techAuditBoosts && techAuditBoosts.svmBoost !== 0) {
    svmRaw += techAuditBoosts.svmBoost;
    if (techAuditBoosts.svmBoost > 0) svmEvidence.push(note(svmB, `Tech audit: +${techAuditBoosts.svmBoost} (custom stack, API depth)`, techAuditBoosts.svmBoost, "audit"));
    else svmEvidence.push(note(svmB, `Tech audit: ${techAuditBoosts.svmBoost} (generic CMS, low tech moat)`, techAuditBoosts.svmBoost, "audit"));
  }

  // Repo audit boost for SVM (proprietary tech, AI/ML, infrastructure)
  if (repoAuditBoosts && repoAuditBoosts.svmBoost > 0) {
    svmRaw += repoAuditBoosts.svmBoost;
    svmEvidence.push(note(svmB, `Code audit: +${repoAuditBoosts.svmBoost} (proprietary stack, notable libs, infra-as-code)`, repoAuditBoosts.svmBoost, "audit"));
  }

  const svmScore = clamp(svmRaw, 0, 100);
  const svmAdj = Math.round((svmScore - 50) * 0.05 * confidence);

  // ── Dimension 9: CI — Competitive Intelligence Boost (when website analyzed) ──
  // Adds a direct SVI bonus based on: SCI score, blue ocean score, market maturity,
  // competition level. Computed as a separate bonus (not dimension-level) to avoid
  // retroactively modifying already-clamped dimension scores.
  let ciTotalBoost = 0;
  const ciEvidence: string[] = [];

  if (ciBoosts) {
    // SCI score drives overall competitive strength (+/-10 max)
    if (ciBoosts.sciScore >= 75) {
      ciTotalBoost += 10;
      ciEvidence.push(`SCI ${ciBoosts.sciScore}/100 — exceptional competitive positioning (+10)`);
    } else if (ciBoosts.sciScore >= 55) {
      ciTotalBoost += 6;
      ciEvidence.push(`SCI ${ciBoosts.sciScore}/100 — strong competitive positioning (+6)`);
    } else if (ciBoosts.sciScore >= 40) {
      ciTotalBoost += 3;
      ciEvidence.push(`SCI ${ciBoosts.sciScore}/100 — developing competitive position (+3)`);
    } else if (ciBoosts.sciScore < 30) {
      ciTotalBoost -= 3;
      ciEvidence.push(`SCI ${ciBoosts.sciScore}/100 — weak competitive position (−3)`);
    }

    // Blue ocean score: differentiated market = higher opportunity quality (+/-8 max)
    if (ciBoosts.blueOceanScore >= 70) {
      ciTotalBoost += 8;
      ciEvidence.push(`Blue ocean ${ciBoosts.blueOceanScore}/100 — differentiated positioning (+8)`);
    } else if (ciBoosts.blueOceanScore >= 50) {
      ciTotalBoost += 4;
      ciEvidence.push(`Blue ocean ${ciBoosts.blueOceanScore}/100 — moderate differentiation (+4)`);
    }

    // Market maturity: first-mover advantage in emerging markets (+/-6 max)
    if (ciBoosts.marketMaturity === "emerging") {
      ciTotalBoost += 6;
      ciEvidence.push("Emerging market — first-mover timing advantage (+6)");
    } else if (ciBoosts.marketMaturity === "declining") {
      ciTotalBoost -= 5;
      ciEvidence.push("Declining market — structural growth headwinds (−5)");
    }

    // Competition level: low = opportunity signal; extreme = risk flag (+/-5 max)
    if (ciBoosts.competitionLevel === "low") {
      ciTotalBoost += 5;
      ciEvidence.push("Low competition environment (+5)");
    } else if (ciBoosts.competitionLevel === "extreme") {
      ciTotalBoost -= 5;
      ciEvidence.push("Hyper-competitive market — strong differentiation required (−5)");
    }

    // Apply CI evidence to the SVM sub-score display (informational, doesn't change svmScore)
    if (ciEvidence.length > 0) {
      svmEvidence.push(...ciEvidence);
    }
  }

  // ── Sector-specific adjustments ────────────────────────────────────────────
  // Different sectors have different valuation drivers — reward sector-specific
  // evidence so two ideas in different verticals get differentiated scores.
  let sectorAdj = 0;
  const sector = signals.sector;
  if (sector === "fintech" || sector === "wealthtech" || sector === "insurtech") {
    // FinTech cluster: compliance and regulatory clarity is high-value
    if (signals.hasContracts || signals.hasLegalDocs) sectorAdj += 4;
    if (signals.hasABN) sectorAdj += 3;
    if (signals.hasMoat) sectorAdj += 2;
  } else if (sector === "healthtech" || sector === "biotech") {
    // HealthTech / BioTech: clinical validation and regulatory pathway
    if (signals.hasCustomerInterviews) sectorAdj += 5;
    if (signals.hasIPProtection) sectorAdj += 4;
    if (signals.hasABN) sectorAdj += 2;
  } else if (sector === "deeptech" || sector === "spacetech") {
    // DeepTech / SpaceTech: IP and R&D are primary moat indicators
    if (signals.hasIPProtection) sectorAdj += 6;
    if (signals.hasSourceCode) sectorAdj += 3;
    if (signals.hasCoFounder) sectorAdj += 3; // Team depth critical
  } else if (sector === "marketplace") {
    // Marketplace: network effects are the primary moat
    if (signals.hasNetworkEffect) sectorAdj += 6;
    if (signals.hasCustomers) sectorAdj += 4;
  } else if (sector === "saas") {
    // SaaS: recurring revenue and data room are key
    if (signals.hasRevenue) sectorAdj += 4;
    if (signals.hasFinancialModel) sectorAdj += 3;
  } else if (sector === "ecommerce" || sector === "retailtech") {
    // eCommerce / RetailTech: customer traction and social proof
    if (signals.hasSocialProof) sectorAdj += 4;
    if (signals.hasAnalytics) sectorAdj += 3;
  } else if (sector === "edtech") {
    // EdTech: engagement and validated curriculum/content
    if (signals.hasCustomerInterviews) sectorAdj += 4;
    if (signals.hasSocialProof) sectorAdj += 3;
  } else if (sector === "legaltech") {
    // LegalTech: automation and IP moat
    if (signals.hasIPProtection) sectorAdj += 4;
    if (signals.hasContracts || signals.hasLegalDocs) sectorAdj += 3;
  } else if (sector === "proptech") {
    // PropTech: traction and market relationships
    if (signals.hasCustomers) sectorAdj += 4;
    if (signals.hasMoat) sectorAdj += 3;
  } else if (sector === "hrtech") {
    // HRTech: enterprise integrations and data
    if (signals.hasDataAdvantage) sectorAdj += 4;
    if (signals.hasRevenue) sectorAdj += 3;
  } else if (sector === "cleantech" || sector === "agtech") {
    // CleanTech / AgTech: IP and impact metrics
    if (signals.hasIPProtection) sectorAdj += 5;
    if (signals.hasCustomerInterviews) sectorAdj += 3;
  } else if (sector === "cybertech") {
    // CyberSecurity: compliance and enterprise credibility
    if (signals.hasContracts) sectorAdj += 4;
    if (signals.hasMoat) sectorAdj += 4;
  } else if (sector === "logisticstech" || sector === "constructiontech") {
    // Ops-heavy sectors: traction and customers are key
    if (signals.hasCustomers) sectorAdj += 4;
    if (signals.hasAnalytics) sectorAdj += 3;
  } else if (sector === "mediatech" || sector === "gaming") {
    // Consumer/Media: social proof and traction
    if (signals.hasSocialProof) sectorAdj += 5;
    if (signals.hasAnalytics) sectorAdj += 3;
  } else if (sector === "traveltech" || sector === "govtech" || sector === "sportstech") {
    // Domain-specific: problem validation and partnerships
    if (signals.hasCustomerInterviews) sectorAdj += 4;
    if (signals.hasMoat) sectorAdj += 3;
  }

  // ── Stage detection ─────────────────────────────────────────────────────────
  const stage = detectStage(signals);
  const stageLabel = SVI_STAGE_LABELS[stage] ?? "Concept";
  const stageBonus = STAGE_BONUSES[stage] ?? 0;

  // ── 15 Risk penalties ────────────────────────────────────────────────────────
  const riskPenalties: RiskPenalty[] = [];

  if (signals.isAIWrapper && !signals.hasMoat) {
    riskPenalties.push({
      label: "AI Wrapper Risk",
      points: 15,
      reason: "Idea appears to wrap an existing AI model without proprietary data, workflow or network moat. Very easy to replicate.",
    });
  }
  if (signals.founderExperience === "first-time" && !signals.hasCoFounder && !signals.hasAdvisors) {
    riskPenalties.push({
      label: "No Founder Background",
      points: 8,
      reason: "No founder experience, co-founder, or advisors identified. Solo first-time founders face significantly higher execution risk.",
    });
  }
  if (signals.marketSize === "unknown") {
    riskPenalties.push({
      label: "Undefined Market",
      points: 10,
      reason: "No TAM/SAM/SOM identified. Investors need market size to assess scale potential.",
    });
  }
  if (!signals.hasCapTable && !signals.hasShareholdersAgreement) {
    riskPenalties.push({
      label: "No Cap Table",
      points: 12,
      reason: "No cap table or shareholders agreement mentioned. Bad equity splits early are the #1 cause of startup failure.",
    });
  }
  if (signals.evidenceLevel === "self_declared") {
    riskPenalties.push({
      label: "Unverified Claims Only",
      points: 8,
      reason: "All information is self-declared with no external evidence. Confidence score significantly reduced.",
    });
  }
  if (!signals.hasCoFounder && stage >= 4) {
    riskPenalties.push({
      label: "Solo Founder at Growth Stage",
      points: 5,
      reason: "Solo founder operating at growth/revenue stage. Execution risk increases significantly without complementary co-founder.",
    });
  }
  if (!signals.hasLegalDocs && !signals.hasContracts) {
    riskPenalties.push({
      label: "No Legal Documents",
      points: 10,
      reason: "No legal documentation, contracts, or ToS mentioned. Operating without legal scaffolding increases liability and investor risk.",
    });
  }
  if (signals.problemClarity === "vague") {
    riskPenalties.push({
      label: "Vague Problem Statement",
      points: 8,
      reason: "The problem being solved is not clearly articulated. Investors fund clear, validated problems.",
    });
  }
  if (!signals.hasProduct && !signals.hasDemo && stage >= 1) {
    riskPenalties.push({
      label: "No Product at Validated Idea Stage",
      points: 5,
      reason: "Problem is identified but no product, demo, or prototype has been built yet.",
    });
  }
  if (!signals.hasFinancialModel && !signals.hasRevenue) {
    riskPenalties.push({
      label: "No Revenue Model",
      points: 7,
      reason: "No financial model or revenue path described. Investors need to understand how the business makes money.",
    });
  }
  if (!signals.hasCoFounder && !signals.hasCapTable && stage >= 3) {
    riskPenalties.push({
      label: "Concentrated Cap Table Risk",
      points: 8,
      reason: "Implied 100% founder ownership at traction stage with no cap table. High concentration risk deters investors.",
    });
  }
  if (!signals.hasAdvisors && stage >= 6) {
    riskPenalties.push({
      label: "No Advisors at Scale Stage",
      points: 5,
      reason: "No advisors mentioned at scale stage. Strategic advisors are critical for navigating growth challenges.",
    });
  }
  if (!signals.hasAnalytics && stage >= 3) {
    riskPenalties.push({
      label: "No Analytics at Traction Stage",
      points: 6,
      reason: "No analytics or measurement tools detected at early traction stage. Can't demonstrate or optimise growth without data.",
    });
  }
  if (!signals.hasPitchDeck && stage >= 4) {
    riskPenalties.push({
      label: "No Pitch Deck at Investor-Ready Stage",
      points: 8,
      reason: "No pitch deck found at revenue/growth stage. A pitch deck is essential to communicate value proposition to investors.",
    });
  }
  if (!signals.hasMoat && !signals.hasNetworkEffect && !signals.hasDataAdvantage) {
    riskPenalties.push({
      label: "Undefined Competitive Advantage",
      points: 6,
      reason: "No moat, network effect, or data advantage identified. Sustainable businesses require clear defensibility.",
    });
  }

  const totalPenalty = riskPenalties.reduce((s, r) => s + r.points, 0);

  // ── SVI total ───────────────────────────────────────────────────────────────
  // Each startup's SVI is fully independent and unbounded (0+ open-ended index).
  // Like Nikkei/Dow Jones, each component (startup) grows without cap; the aggregate
  // across all startups in the platform index is also unlimited.
  const netAdj = ftvAdj + mpcAdj + ptdAdj + treAdj + cghAdj + iriAdj + lcoAdj + svmAdj;
  const effectiveMetricsBonus = metricsBonus ?? 0;
  const effectiveCIBoost = ciBoosts ? ciTotalBoost : 0;
  const totalSVI = Math.round(Math.max(0, 100 + netAdj + stageBonus - totalPenalty + effectiveMetricsBonus + sectorAdj + effectiveCIBoost));
  // G19-S41: the signed report-level ledger. Every term is an integer, so the
  // only way the sum can differ from `totalSVI` is the 0 floor — recorded as
  // `floorClamp` so the fields always add up exactly.
  const unclampedTotal = 100 + netAdj + stageBonus - totalPenalty + effectiveMetricsBonus + sectorAdj + effectiveCIBoost;
  const ledger: SVILedger = {
    base: 100,
    dimAdjustments: { ftv: ftvAdj, mpc: mpcAdj, ptd: ptdAdj, tre: treAdj, cgh: cghAdj, iri: iriAdj, lco: lcoAdj, svm: svmAdj },
    stageBonus,
    riskPenalties: -totalPenalty,
    sectorAdj,
    metricsBonus: effectiveMetricsBonus,
    ciBoost: effectiveCIBoost,
    floorClamp: totalSVI - unclampedTotal,
    total: totalSVI,
  };

  const percentileRank = calcPercentileRank(totalSVI, stage);

  const subs: SVISubScore[] = [
    {
      label: "Founder & Team",
      key: "ftv",
      value: ftvScore,
      adjustment: ftvAdj,
      rationale: `${signals.founderExperience === "serial" ? "Serial founder" : signals.founderExperience === "experienced" ? "Experienced founder" : "First-time founder"}. ${signals.hasCoFounder ? "Co-founder team." : "Solo founder."} ${signals.hasAdvisors ? "Advisors identified." : "No advisors mentioned."}`,
      evidence: ftvEvidence,
      gaps: ftvGaps,
      base: ftvBase,
      breakdown: ftvB,
      assessed: ftvB.some((x) => x.points !== 0),
    },
    {
      label: "Market & Problem",
      key: "mpc",
      value: mpcScore,
      adjustment: mpcAdj,
      rationale: `Market clarity and problem validation. ${signals.problemClarity === "validated" ? "Validated with customer evidence." : signals.problemClarity === "clear" ? "Problem is clear but needs validation." : "Problem needs clarification."} Market: ${signals.marketSize}.`,
      evidence: mpcEvidence,
      gaps: mpcGaps,
      base: mpcBase,
      breakdown: mpcB,
      assessed: mpcB.some((x) => x.points !== 0),
    },
    {
      label: "Product & Technical",
      key: "ptd",
      value: ptdScore,
      adjustment: ptdAdj,
      rationale: `${signals.hasProduct ? "Product built or described." : "No product described."} ${signals.hasDemo ? "Demo or prototype available." : "No demo yet."} ${signals.hasSourceCode ? "Source code linked." : "No source code linked."}`,
      evidence: ptdEvidence,
      gaps: ptdGaps,
      base: ptdBase,
      breakdown: ptdB,
      assessed: ptdB.some((x) => x.points !== 0),
    },
    {
      label: "Traction & Revenue",
      key: "tre",
      value: treScore,
      adjustment: treAdj,
      rationale: `Revenue band: ${signals.revenueBand.replace(/-/g, " ")}. ${signals.hasCustomers ? "Customer proof present." : "No customer proof mentioned."} ${signals.hasAnalytics ? "Analytics in place." : "No analytics connected."}`,
      evidence: treEvidence,
      gaps: treGaps,
      base: treBase,
      breakdown: treB,
      assessed: treB.some((x) => x.points !== 0),
    },
    {
      label: "Cap Table & Governance",
      key: "cgh",
      value: cghScore,
      adjustment: cghAdj,
      rationale: `${signals.hasCapTable ? "Cap table present." : "No cap table mentioned."} ${signals.hasShareholdersAgreement ? "SHA confirmed." : "No SHA mentioned."} ${signals.hasVesting ? "Vesting in place." : "No vesting mentioned."}`,
      evidence: cghEvidence,
      gaps: cghGaps,
      base: cghBase,
      breakdown: cghB,
      assessed: cghB.some((x) => x.points !== 0),
    },
    {
      label: "Investor Readiness",
      key: "iri",
      value: iriScore,
      adjustment: iriAdj,
      rationale: `${signals.hasPitchDeck ? "Pitch deck present." : "No pitch deck uploaded."} ${signals.hasFinancialModel ? "Financial model available." : "No financial model."} ${signals.hasDataRoom ? "Data room prepared." : "No data room."}`,
      evidence: iriEvidence,
      gaps: iriGaps,
      base: iriBase,
      breakdown: iriB,
      assessed: iriB.some((x) => x.points !== 0),
    },
    {
      label: "Legal & Compliance",
      key: "lco",
      value: lcoScore,
      adjustment: lcoAdj,
      rationale: `${signals.hasABN ? "ABN/ASIC registered." : "No ABN/registration found."} ${signals.hasIPProtection ? "IP protection in place." : "No IP protection mentioned."} ${signals.hasContracts ? "Contracts present." : "No contracts referenced."}`,
      evidence: lcoEvidence,
      gaps: lcoGaps,
      base: lcoBase,
      breakdown: lcoB,
      assessed: lcoB.some((x) => x.points !== 0),
    },
    {
      label: "Strategic Vision & Moat",
      key: "svm",
      value: svmScore,
      adjustment: svmAdj,
      rationale: `${signals.hasMoat ? "Competitive moat identified." : "No moat identified."} ${signals.hasNetworkEffect ? "Network effect present." : ""} ${signals.hasDataAdvantage ? "Data advantage present." : ""}`.trim(),
      evidence: svmEvidence,
      gaps: svmGaps,
      base: svmBase,
      breakdown: svmB,
      assessed: svmB.some((x) => x.points !== 0),
    },
  ];

  // ── Evidence gaps (priority-ordered) ───────────────────────────────────────
  // G19-S43 / D2: every `impact` is the one lift model (lib/svi-lift.ts over
  // EVIDENCE_CATALOG) so the dashboard, the report and this list quote the
  // same "+N"; `code` names the catalogue item the gap resolves to.
  const evidenceGaps: SVIEvidenceGap[] = [];
  const gap = (priority: SVIEvidenceGap["priority"], key: EngineGapKey | "evidence_ladder", label: string, action: string, evidenceType: string): SVIEvidenceGap => ({
    priority,
    label,
    action,
    impact: engineGapLift(key),
    evidenceType,
    ...(key === "evidence_ladder" ? {} : { code: ENGINE_GAP_CODES[key] }),
  });

  if (!signals.hasRevenue) {
    evidenceGaps.push(gap("P0", "revenue_proof", "Add first revenue proof", "Connect Stripe, upload invoice, or add customer contract", "transaction_data"));
  }
  if (signals.evidenceLevel === "self_declared") {
    evidenceGaps.push(gap("P0", "evidence_ladder", "Upgrade evidence level", "Add public URL, upload documents, or connect source (GitHub, analytics, Stripe)", "public_url"));
  }
  if (!signals.hasCapTable) {
    evidenceGaps.push(gap("P0", "cap_table", "Create cap table", "Build a cap table with founder shares, vesting, and ESOP pool", "document_uploaded"));
  }
  if (!signals.hasABN) {
    evidenceGaps.push(gap("P0", "abn", "Register ABN/ASIC", "Register your company with ASIC and obtain an Australian Business Number", "document_uploaded"));
  }
  if (!signals.hasSourceCode) {
    evidenceGaps.push(gap("P1", "source_code", "Link source code repository", "Connect GitHub or GitLab to verify product progress", "connected_source"));
  }
  if (!signals.hasWebsite) {
    evidenceGaps.push(gap("P1", "website", "Create public website", "Build a landing page to prove market presence and collect leads", "public_url"));
  }
  if (!signals.hasPitchDeck) {
    evidenceGaps.push(gap("P1", "pitch_deck", "Upload pitch deck", "Upload a pitch deck to the Evidence Vault", "document_uploaded"));
  }
  if (!signals.hasIPProtection) {
    evidenceGaps.push(gap("P1", "ip", "Secure IP protection", "File a provisional patent or trademark to protect your core innovation", "document_uploaded"));
  }
  if (!signals.hasFinancialModel) {
    evidenceGaps.push(gap("P2", "financial_model", "Upload financial model", "Add a financial model (even a basic P&L forecast) to the Evidence Vault", "document_uploaded"));
  }
  if (!signals.hasAnalytics) {
    evidenceGaps.push(gap("P2", "analytics", "Connect analytics", "Connect Google Analytics or Search Console to verify traffic/traction", "connected_source"));
  }
  if (!signals.hasAdvisors) {
    evidenceGaps.push(gap("P2", "advisors", "Add named advisors", "Engage 1–2 industry advisors with relevant domain expertise and list them in your materials", "self_declared"));
  }

  // ── Next actions ────────────────────────────────────────────────────────────
  // Same lift model as the gaps above (D2): "+N SVI points" reads the catalogue.
  const nextActions: SVIAnalysis["nextActions"] = [];
  const pts = (key: EngineGapKey | "evidence_ladder") => `+${engineGapLift(key)} SVI points`;

  if (signals.isAIWrapper && !signals.hasMoat) {
    nextActions.push({
      priority: "P0",
      title: "Define your AI moat",
      detail: "Identify proprietary data, workflow, or network effect that makes your AI wrapper defensible. Without this, SVI penalises the AI wrapper risk heavily.",
      impact: pts("ai_moat"),
    });
  }
  if (!signals.hasCapTable) {
    nextActions.push({
      priority: "P0",
      title: "Build your cap table now",
      detail: "Bad equity splits early are the #1 cause of startup failure. Use BlockID's cap table starter to model founder splits, vesting, ESOP, and dilution scenarios.",
      impact: pts("cap_table"),
    });
  }
  if (signals.evidenceLevel === "self_declared") {
    nextActions.push({
      priority: "P0",
      title: "Add verifiable evidence",
      detail: "Upload documents, link your GitHub, or connect analytics to raise evidence confidence from 20% to 50%+.",
      impact: pts("evidence_ladder"),
    });
  }
  if (!signals.hasRevenue) {
    nextActions.push({
      priority: "P1",
      title: "Get your first paying customer",
      detail: "Even $1 of revenue lifts your Traction & Revenue score significantly and signals product-market fit direction.",
      impact: pts("first_customer"),
    });
  }
  if (signals.marketSize === "unknown") {
    nextActions.push({
      priority: "P1",
      title: "Define your TAM/SAM/SOM",
      detail: "Research and document your total addressable market. Include market size references in your pitch deck.",
      impact: pts("market_size"),
    });
  }
  if (!signals.hasDemo) {
    nextActions.push({
      priority: "P1",
      title: "Create a live demo or prototype",
      detail: "A working demo is the most powerful evidence you can show investors and customers.",
      impact: pts("demo"),
    });
  }
  if (!signals.hasABN) {
    nextActions.push({
      priority: "P1",
      title: "Register your company with ASIC",
      detail: "Obtain an ABN and register as a Pty Ltd to unlock legal protections, investor trust, and government grants.",
      impact: pts("abn"),
    });
  }
  if (!signals.hasPitchDeck && stage >= 2) {
    nextActions.push({
      priority: "P2",
      title: "Upload your pitch deck",
      detail: "A structured pitch deck demonstrates investor readiness and clarifies your value proposition.",
      impact: pts("pitch_deck"),
    });
  }

  // ── Summary line ────────────────────────────────────────────────────────────
  const sviLabel =
    totalSVI >= 300 ? "Exceptional"
    : totalSVI >= 200 ? "Elite"
    : totalSVI >= 170 ? "Outstanding"
    : totalSVI >= 140 ? "Strong"
    : totalSVI >= 120 ? "Above Average"
    : totalSVI >= 100 ? "Average"
    : totalSVI >= 80 ? "Below Average"
    : "Early Stage";

  // G21 P1 review: the summary names the band and the stage only — the
  // static-table `percentileRank` is an estimate without an n and is never
  // printed (score-governance § 7; the cohort result carries the published rank).
  const summary = `${sviLabel} Startup Value Index — ${stageLabel} stage. ${
    riskPenalties.length > 0
      ? `${riskPenalties.length} risk factor${riskPenalties.length > 1 ? "s" : ""} detected. `
      : ""
  }${
    evidenceGaps.filter((g) => g.priority === "P0").length > 0
      ? `${evidenceGaps.filter((g) => g.priority === "P0").length} critical evidence gap${evidenceGaps.filter((g) => g.priority === "P0").length > 1 ? "s" : ""} to address.`
      : "Evidence base is solid."
  }`;

  const dimensionScores: Record<string, number> = Object.fromEntries(
    subs.map((s) => [s.key, s.value]),
  );

  // Resolve human-readable sector label
  const sectorLabel = sector ? (SECTOR_LABELS[sector] ?? sector) : undefined;

  return {
    version: SVI_VERSION,
    totalSVI,
    baselineSVI: 100,
    netAdjustment: netAdj + stageBonus - totalPenalty + effectiveMetricsBonus + sectorAdj + effectiveCIBoost,
    confidenceMultiplier: confidence,
    subs,
    riskPenalties,
    evidenceGaps,
    nextActions: nextActions.slice(0, 5),
    signals,
    summary,
    stage,
    stageLabel,
    stageBonus,
    weeklyDelta,
    percentileRank,
    metricsBonus: effectiveMetricsBonus > 0 ? effectiveMetricsBonus : undefined,
    sector,
    sectorLabel,
    dimensionScores,
    ciBoost: effectiveCIBoost !== 0 ? effectiveCIBoost : undefined,
    sectorAdj,
    ledger,
    marketEbitdaMetrics: ciBoosts?.ebitdaMetrics,
    meta: verification ? { verification: { ...verification, ladderConfidence, effectiveConfidence: confidence } } : undefined,
  };
}

/** Confidence one rung above `level` on the evidence ladder (1.0 at the top). */
export function nextRungConfidence(level: keyof typeof EVIDENCE_CONFIDENCE): number {
  const keys = Object.keys(EVIDENCE_CONFIDENCE);
  const i = keys.indexOf(level);
  const next = i >= 0 && i + 1 < keys.length ? keys[i + 1] : keys[keys.length - 1];
  return EVIDENCE_CONFIDENCE[next] ?? 1;
}

// ─── v2.1: Funding Readiness ──────────────────────────────────────────────────

export interface FundingMilestone {
  gate: string;
  label: string;
  required: boolean;
  met: boolean;
  dimension: string;
  currentValue: number;
  targetValue: number;
  action: string;
}

export interface FundingReadiness {
  seedReady: boolean;
  seriesAReady: boolean;
  seriesBReady: boolean;
  currentGate: "pre-seed" | "seed" | "series-a" | "series-b";
  gateScore: number; // 0-100 how close to next gate
  milestones: FundingMilestone[];
}

// Gate criteria thresholds
const SEED_CRITERIA: { dimension: string; threshold: number; label: string; action: string }[] = [
  { dimension: "tre", threshold: 35, label: "Traction & Revenue ≥ 35", action: "Get first paying customers and demonstrate early traction" },
  { dimension: "ftv", threshold: 40, label: "Founder & Team ≥ 40", action: "Add co-founder or domain advisor to strengthen team credibility" },
  { dimension: "iri", threshold: 30, label: "Investor Readiness ≥ 30", action: "Upload a pitch deck and add your raise target to the data room" },
];

const SERIES_A_CRITERIA: { dimension: string; threshold: number; label: string; action: string }[] = [
  { dimension: "tre", threshold: 65, label: "Traction & Revenue ≥ 65", action: "Reach A$100k+ ARR and establish consistent MRR growth" },
  { dimension: "mpc", threshold: 60, label: "Market & Problem ≥ 60", action: "Document TAM/SAM/SOM with credible sources and validated customer interviews" },
  { dimension: "cgh", threshold: 55, label: "Cap Table & Governance ≥ 55", action: "Formalise cap table, vesting schedules, and shareholders agreement" },
  { dimension: "ftv", threshold: 55, label: "Founder & Team ≥ 55", action: "Hire key team roles and engage domain-specific advisors" },
  { dimension: "iri", threshold: 60, label: "Investor Readiness ≥ 60", action: "Build a complete data room with financial model and 3-year projections" },
];

const SERIES_B_CRITERIA: { dimension: string; threshold: number; label: string; action: string }[] = [
  { dimension: "tre", threshold: 80, label: "Traction & Revenue ≥ 80", action: "Scale to A$1M+ ARR with repeatable growth engine and low churn" },
  { dimension: "mpc", threshold: 75, label: "Market & Problem ≥ 75", action: "Demonstrate market leadership in at least one segment" },
  { dimension: "cgh", threshold: 70, label: "Cap Table & Governance ≥ 70", action: "Establish board with independent directors and audit cadence" },
  { dimension: "ftv", threshold: 65, label: "Founder & Team ≥ 65", action: "Complete C-suite with experienced operators in key functions" },
  { dimension: "iri", threshold: 70, label: "Investor Readiness ≥ 70", action: "Engage Series B advisors and prepare institutional-grade data room" },
  { dimension: "ptd", threshold: 65, label: "Product & Technical ≥ 65", action: "Achieve enterprise-grade security, uptime SLAs, and documented API" },
];

export function computeFundingReadiness(analysis: SVIAnalysis): FundingReadiness {
  const scores = analysis.dimensionScores ?? {};

  const getDim = (key: string): number => scores[key] ?? 0;

  // Evaluate gate criteria
  const seedMet = SEED_CRITERIA.every((c) => getDim(c.dimension) >= c.threshold);
  const seriesAMet = SERIES_A_CRITERIA.every((c) => getDim(c.dimension) >= c.threshold);
  const seriesBMet = SERIES_B_CRITERIA.every((c) => getDim(c.dimension) >= c.threshold);

  // Current gate = highest fully met gate
  let currentGate: FundingReadiness["currentGate"] = "pre-seed";
  if (seriesBMet) currentGate = "series-b";
  else if (seriesAMet) currentGate = "series-a";
  else if (seedMet) currentGate = "seed";

  // Next gate criteria and progress toward it
  let nextGateCriteria: typeof SEED_CRITERIA;
  let nextGateName: string;
  if (currentGate === "series-b") {
    // Already at Series B — measure how far above thresholds they are (100%)
    nextGateCriteria = SERIES_B_CRITERIA;
    nextGateName = "series-b";
  } else if (currentGate === "series-a") {
    nextGateCriteria = SERIES_B_CRITERIA;
    nextGateName = "series-b";
  } else if (currentGate === "seed") {
    nextGateCriteria = SERIES_A_CRITERIA;
    nextGateName = "series-a";
  } else {
    nextGateCriteria = SEED_CRITERIA;
    nextGateName = "seed";
  }

  const metCount = nextGateCriteria.filter((c) => getDim(c.dimension) >= c.threshold).length;
  const gateScore = Math.round((metCount / nextGateCriteria.length) * 100);

  // Build milestones — one entry per unmet criterion for the next gate
  const milestones: FundingMilestone[] = nextGateCriteria.map((c) => {
    const current = getDim(c.dimension);
    const isMet = current >= c.threshold;
    return {
      gate: nextGateName,
      label: c.label,
      required: true,
      met: isMet,
      dimension: c.dimension,
      currentValue: Math.round(current),
      targetValue: c.threshold,
      action: c.action,
    };
  });

  return {
    seedReady: seedMet,
    seriesAReady: seriesAMet,
    seriesBReady: seriesBMet,
    currentGate,
    gateScore,
    milestones,
  };
}
