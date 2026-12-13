// G37-B — competitor comparison table for `chapter:mpc`.
//
// Truth rules (SOT §8): a competitor NAME comes from one of four places and
// the row says which —
//   public_source  a page BlockID fetched (web research path) names it in a verbatim
//                  quote (`facts.competitors`) → verified, with the source
//                  URL; funding / valuation / pricing only as quoted
//   official_site  the DeepInfra knowledge call proposed it and BlockID
//                  fetched its homepage, which writes the brand in its
//                  title / og:site_name / h1 (`knowledge.competitors`) →
//                  verified, the homepage is the source
//   founder_input  the name is written in the business's own submission
//                  → unverified ("named in your submission")
//   ai_identified  model knowledge (knowledge call or the GATHER research
//                  agent) without a matching homepage → unverified
//                  ("AI-identified, unverified"), no URL
// Model market-size figures travel as `marketEstimates`, labelled unverified.
// Positioning / strengths / weaknesses are analysis (the research agent's
// qualitative read), never measured facts: any line carrying a figure is
// dropped so no price, count or amount is ever invented. Pricing is kept
// only from a verified public quote. No row at all → `rows: []` + a next
// action, rendered as "No verified competitors found — next action: …".
//
// Pure, client-safe.

import type { MarketResearchResult } from "@/lib/research/market-research-contract";
import type { CompetitorComparison, CompetitorOrigin, CompetitorRow } from "./schema";

export const COMPETITOR_ROWS_MAX = 6;

export interface AiCompetitor {
  name: string;
  note?: string;
  strengths?: string[];
  weaknesses?: string[];
}

export interface CompetitorComparisonInput {
  marketResearch?: MarketResearchResult | null;
  /** `gatherResults.competitiveResearch` (ADK positioning agent) — model-only, unverified. */
  competitiveResearch?: Record<string, unknown> | null;
  /** The business's own name — never listed as its own competitor. */
  startupName?: string | null;
  /** The business's submitted text (deck / form) — only used to see whether a name is written there. */
  submittedText?: string | null;
  locale?: string | null;
}

const CONTROL = /[\x00-\x1f\x7f]/g;
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function cleanLine(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (!t || /\d/.test(t)) return null; // analysis lines never carry a figure (no invented metrics)
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (t.length < 2 || t.length > 80 || /https?:|@|[{}<>]/.test(t)) return null;
  return t;
}

function aiCompetitors(research: Record<string, unknown> | null | undefined): AiCompetitor[] {
  const list = research && Array.isArray(research.competitors) ? (research.competitors as unknown[]) : [];
  return list.flatMap((c) => {
    if (!c || typeof c !== "object") return [];
    const r = c as Record<string, unknown>;
    const name = cleanName(r.name);
    if (!name) return [];
    const arr = (v: unknown) => (Array.isArray(v) ? v : []);
    return [{ name, note: typeof r.note === "string" ? r.note : undefined, strengths: arr(r.strengths) as string[], weaknesses: arr(r.weaknesses) as string[] }];
  });
}

/** Whole-word, case-insensitive mention of a name in the submission. */
function namedIn(text: string, name: string): boolean {
  const n = norm(name);
  if (n.length < 3) return false;
  return ` ${norm(text)} `.includes(` ${n} `);
}

const ORIGIN_RANK: Record<CompetitorOrigin, number> = { public_source: 0, official_site: 1, founder_input: 2, ai_identified: 3 };

export function competitorNextAction(locale: string | null | undefined, status: CompetitorComparison["researchStatus"]): string {
  if (locale === "vi") {
    return status === "unavailable" || status === "not_run"
      ? "Nghiên cứu thị trường công khai chưa chạy được lần này — thêm 3 đối thủ chính kèm đường link công khai (trang giá, bài báo) ở mục Thị trường rồi chạy lại báo cáo."
      : "Thêm 3 đối thủ hoặc giải pháp thay thế chính kèm đường link công khai (trang giá, bài báo, hồ sơ công ty) ở mục Thị trường rồi chạy lại báo cáo.";
  }
  return status === "unavailable" || status === "not_run"
    ? "Public market research could not run for this report — add your 3 main competitors with a public link each (pricing page, press article) under Market, then re-run the report."
    : "Add your 3 main competitors or alternatives with a public link each (pricing page, press article, company profile) under Market, then re-run the report.";
}

/** Build the table. Never throws; never invents a name, price or figure. */
export function buildCompetitorComparison(input: CompetitorComparisonInput): CompetitorComparison {
  const mr = input.marketResearch ?? null;
  const researchStatus: CompetitorComparison["researchStatus"] = mr ? mr.status : "not_run";
  const self = input.startupName ? norm(input.startupName) : null;
  const submitted = input.submittedText ?? "";
  const rows: CompetitorRow[] = [];
  const seen = new Map<string, CompetitorRow>();
  const isSelf = (name: string) => self !== null && self.length > 0 && norm(name) === self;

  // 1. Verified: named in a fetched public page (verbatim quote).
  if (mr && mr.status === "found") {
    const fetched = new Set(mr.sources.map((s) => s.url));
    for (const f of mr.facts.competitors) {
      const name = cleanName(f.name);
      if (!name || isSelf(name) || seen.has(norm(name)) || !fetched.has(f.url) || !/^https:\/\//.test(f.url)) continue;
      const row: CompetitorRow = {
        name,
        positioning: null,
        pricing: typeof f.pricing === "string" && f.pricing.trim() ? f.pricing.trim().slice(0, 80) : null,
        strengths: [],
        weaknesses: [],
        sourceUrl: f.url,
        verified: true,
        origin: "public_source",
        funding: [f.funding, f.valuation].filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(" · ").slice(0, 80) || null,
        quote: f.quote.slice(0, 600),
      };
      seen.set(norm(name), row);
      rows.push(row);
    }
  }

  // 2. Knowledge call: homepage-verified rows, then the rest as model knowledge (no URL).
  const knowledgeRows: AiCompetitor[] = [];
  for (const k of mr?.knowledge?.competitors ?? []) {
    const name = cleanName(k.name);
    if (!name || isSelf(name)) continue;
    if (k.verified && k.homepage && /^https:\/\//.test(k.homepage) && !seen.has(norm(name))) {
      const row: CompetitorRow = {
        name, positioning: cleanLine(k.positioning, 240), pricing: null,
        strengths: k.strengths.map((x) => cleanLine(x, 160)).filter((x): x is string => !!x).slice(0, 3),
        weaknesses: k.weaknesses.map((x) => cleanLine(x, 160)).filter((x): x is string => !!x).slice(0, 3),
        sourceUrl: k.homepage, verified: true, origin: "official_site",
      };
      seen.set(norm(name), row);
      rows.push(row);
    } else knowledgeRows.push({ name, note: k.positioning ?? undefined, strengths: k.strengths, weaknesses: k.weaknesses });
  }

  // 3. Model knowledge + the research agent's list: enriches a verified row, else an unverified row.
  for (const c of [...knowledgeRows, ...aiCompetitors(input.competitiveResearch)]) {
    if (isSelf(c.name)) continue;
    const positioning = cleanLine(c.note, 240);
    const strengths = (c.strengths ?? []).map((x) => cleanLine(x, 160)).filter((x): x is string => !!x).slice(0, 3);
    const weaknesses = (c.weaknesses ?? []).map((x) => cleanLine(x, 160)).filter((x): x is string => !!x).slice(0, 3);
    const existing = seen.get(norm(c.name));
    if (existing) {
      existing.positioning = existing.positioning ?? positioning;
      if (!existing.strengths.length) existing.strengths = strengths;
      if (!existing.weaknesses.length) existing.weaknesses = weaknesses;
      continue;
    }
    const origin: CompetitorOrigin = submitted && namedIn(submitted, c.name) ? "founder_input" : "ai_identified";
    const row: CompetitorRow = { name: c.name, positioning, pricing: null, strengths, weaknesses, sourceUrl: null, verified: false, origin };
    seen.set(norm(c.name), row);
    rows.push(row);
  }

  const ordered = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => ORIGIN_RANK[a.r.origin] - ORIGIN_RANK[b.r.origin] || a.i - b.i)
    .map((x) => x.r)
    .slice(0, COMPETITOR_ROWS_MAX);
  const anyVerified = ordered.some((r) => r.verified);
  const marketEstimates = (mr?.knowledge?.marketSize ?? []).slice(0, 3).map((m) => ({ value: m.value, unit: m.unit, currency: m.currency, year: m.year, geography: m.geography }));
  return {
    rows: ordered, researchStatus, nextAction: anyVerified ? null : competitorNextAction(input.locale, researchStatus),
    ...(marketEstimates.length ? { marketEstimates } : {}),
  };
}

/** Row label for the origin column ("Verified source" / "Named in your submission" / "AI-identified, unverified"). */
export function competitorOriginLabel(origin: CompetitorOrigin, locale: string | null | undefined = "en"): string {
  if (locale === "vi") return origin === "public_source" ? "Có nguồn công khai" : origin === "official_site" ? "Đã kiểm tra trang chủ chính thức" : origin === "founder_input" ? "Nêu trong hồ sơ của bạn (chưa xác minh)" : "AI xác định, chưa xác minh";
  return origin === "public_source" ? "Public source" : origin === "official_site" ? "Official site checked" : origin === "founder_input" ? "Named in your submission (unverified)" : "AI-identified, unverified";
}

/** "A$30 billion · Australia · 2023" — a model market-size estimate (always printed with `marketEstimateLabel`). */
export function marketEstimateText(m: NonNullable<CompetitorComparison["marketEstimates"]>[number]): string {
  const sym = m.currency === "AUD" ? "A$" : m.currency === "USD" ? "US$" : m.currency ? `${m.currency} ` : "";
  const fig = `${sym}${m.value.toLocaleString("en-AU", { maximumFractionDigits: 2 })}${m.unit ? ` ${m.unit}` : ""}`;
  return [fig, m.geography, m.year !== null ? String(m.year) : null].filter(Boolean).join(" · ");
}

/** Labels shared by the web, PDF and DOCX renders. */
export function competitorStrings(locale: string | null | undefined) {
  const vi = locale === "vi";
  return {
    title: vi ? "So sánh đối thủ & giải pháp thay thế" : "Competitor & alternative comparison",
    caption: vi
      ? "Đối thủ chỉ được đánh dấu đã xác minh khi BlockID đã đọc một trang công khai nêu tên họ — bài báo hoặc chính trang chủ của họ. Định vị, điểm mạnh và điểm yếu là nhận định phân tích, không phải số liệu đo được; giá chỉ hiển thị khi nguồn công khai ghi nguyên văn."
      : "A competitor is marked verified only when BlockID read a public page that names it — a press source or its own homepage. Positioning, strengths and weaknesses are analysis, not measured facts; a price is shown only when a public source states it verbatim.",
    thName: vi ? "Đối thủ" : "Competitor",
    thPositioning: vi ? "Định vị" : "Positioning",
    thPricing: vi ? "Giá (công khai)" : "Pricing (public)",
    thStrengths: vi ? "Điểm mạnh" : "Strengths",
    thWeaknesses: vi ? "Điểm yếu" : "Weaknesses",
    thSource: vi ? "Nguồn" : "Source",
    notPublic: vi ? "Không có nguồn công khai" : "Not publicly sourced",
    none: vi ? "Chưa có" : "—",
    sourceLink: vi ? "Xem nguồn" : "View source",
    empty: vi ? "Không tìm thấy đối thủ đã xác minh." : "No verified competitors found.",
    nextAction: vi ? "Việc tiếp theo" : "Next action",
    marketEstimateLabel: vi ? "Quy mô thị trường — ước tính từ kiến thức mô hình AI, chưa xác minh, không dùng để định giá" : "Market size — AI model estimate, unverified, not used in the valuation",
  };
}
