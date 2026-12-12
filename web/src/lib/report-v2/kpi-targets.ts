// G37-B — KPI & 30 / 60 / 90-day targets for the 90-day improvement plan.
//
// Deterministic (no model call): one KPI per dimension the plan works on,
// plus revenue, from a fixed catalogue tiered by stage. Truth rules
// (SOT §8):
//   - `current` is a MEASURED value from this document only (the revenue
//     the CFO model ran on, with its provenance; a dimension score). No
//     measured value → `current: null`, rendered "No data yet — collect via …".
//   - every target is a recommendation: `basis` "suggested" (stage default,
//     no baseline), "from_current" (stepped from the measured value at the
//     stage growth rate) or "plan_lift" (score + the plan steps' lift).
//   - nothing here is presented as a fact about the business.
//
// Pure, client-safe.

import { DIM_ORDER, type DimKey } from "@/lib/report-pipeline/dimension-owners";
import { isValuationAvailable, type KpiTarget, type KpiUnit, type ReportV2 } from "./schema";

export const KPI_TARGETS_MAX = 7;
const KPI_TARGETS_MIN = 5;

type Tier = "early" | "seed" | "growth";
type L = "en" | "vi";
type Txt = Record<L, string>;

interface KpiDef {
  id: string;
  dim: DimKey;
  unit: KpiUnit;
  name: Txt;
  how: Txt;
  why: Txt;
  collect: Txt;
  /** Suggested 30 / 60 / 90-day targets by stage tier (cumulative where a count). */
  targets: Record<Tier, [number, number, number]>;
}

const DEFS: KpiDef[] = [
  {
    id: "paying_customers", dim: "tre", unit: "count",
    name: { en: "Paying customers", vi: "Khách hàng trả tiền" },
    how: { en: "Count of customers with at least one paid invoice or active subscription at month end.", vi: "Số khách hàng có ít nhất một hoá đơn đã thanh toán hoặc gói đang hoạt động vào cuối tháng." },
    why: { en: "Paid customers are the first revenue evidence an investor accepts.", vi: "Khách hàng trả tiền là bằng chứng doanh thu đầu tiên nhà đầu tư chấp nhận." },
    collect: { en: "connect Stripe or Xero, or upload invoices", vi: "kết nối Stripe hoặc Xero, hoặc tải hoá đơn lên" },
    targets: { early: [1, 3, 5], seed: [5, 10, 20], growth: [20, 35, 50] },
  },
  {
    id: "discovery_interviews", dim: "mpc", unit: "count",
    name: { en: "Customer discovery interviews (cumulative)", vi: "Phỏng vấn khám phá khách hàng (luỹ kế)" },
    how: { en: "Interviews with target buyers logged with date, role and the problem they confirmed.", vi: "Các buổi phỏng vấn người mua mục tiêu, ghi ngày, vai trò và vấn đề họ xác nhận." },
    why: { en: "Documented demand is the evidence behind market pull.", vi: "Nhu cầu có ghi chép là bằng chứng cho sức hút thị trường." },
    collect: { en: "upload your interview log under Market", vi: "tải nhật ký phỏng vấn lên ở mục Thị trường" },
    targets: { early: [10, 20, 30], seed: [10, 20, 30], growth: [10, 20, 30] },
  },
  {
    id: "visitor_signup_conversion", dim: "mpc", unit: "percent",
    name: { en: "Website visitor → sign-up conversion", vi: "Tỷ lệ khách truy cập → đăng ký" },
    how: { en: "Sign-ups ÷ unique visitors over the last 30 days (GA4).", vi: "Số đăng ký ÷ số khách truy cập duy nhất trong 30 ngày gần nhất (GA4)." },
    why: { en: "Conversion shows whether the positioning lands with the market.", vi: "Tỷ lệ chuyển đổi cho thấy định vị có thuyết phục thị trường hay không." },
    collect: { en: "connect Google Analytics (GA4)", vi: "kết nối Google Analytics (GA4)" },
    targets: { early: [1.5, 2, 2.5], seed: [2, 2.5, 3], growth: [2.5, 3, 3.5] },
  },
  {
    id: "active_users", dim: "ptd", unit: "count",
    name: { en: "Weekly active users", vi: "Người dùng hoạt động hằng tuần" },
    how: { en: "Distinct users who completed the core action in the last 7 days (product analytics).", vi: "Số người dùng riêng biệt đã thực hiện thao tác chính trong 7 ngày qua (phân tích sản phẩm)." },
    why: { en: "Repeat usage is the product-depth signal behind retention.", vi: "Mức sử dụng lặp lại là tín hiệu chiều sâu sản phẩm đứng sau tỷ lệ giữ chân." },
    collect: { en: "connect GA4 or upload a product-analytics export", vi: "kết nối GA4 hoặc tải lên bản xuất phân tích sản phẩm" },
    targets: { early: [5, 15, 30], seed: [30, 60, 100], growth: [100, 150, 200] },
  },
  {
    id: "key_hires", dim: "ftv", unit: "count",
    name: { en: "Key hires or advisors signed (cumulative)", vi: "Nhân sự chủ chốt hoặc cố vấn đã ký (luỹ kế)" },
    how: { en: "Signed employment or advisor agreements for roles the plan names.", vi: "Hợp đồng lao động hoặc cố vấn đã ký cho các vai trò kế hoạch nêu." },
    why: { en: "Closing the team gap the report names raises founder-team value.", vi: "Lấp khoảng trống đội ngũ báo cáo nêu giúp tăng giá trị đội ngũ sáng lập." },
    collect: { en: "add the team's LinkedIn profiles and signed agreements", vi: "thêm hồ sơ LinkedIn của đội ngũ và các hợp đồng đã ký" },
    targets: { early: [1, 1, 2], seed: [1, 2, 3], growth: [2, 4, 6] },
  },
  {
    id: "cash_runway", dim: "cgh", unit: "months",
    name: { en: "Cash runway", vi: "Thời gian hoạt động còn lại (runway)" },
    how: { en: "Cash at bank ÷ average net monthly burn over the last 3 months.", vi: "Tiền mặt ngân hàng ÷ mức đốt tiền ròng bình quân 3 tháng gần nhất." },
    why: { en: "Investors screen for at least a year of runway after a round.", vi: "Nhà đầu tư thường yêu cầu tối thiểu một năm runway sau vòng gọi vốn." },
    collect: { en: "upload monthly management accounts or connect Xero", vi: "tải báo cáo quản trị hằng tháng hoặc kết nối Xero" },
    targets: { early: [9, 12, 12], seed: [12, 12, 15], growth: [18, 18, 18] },
  },
  {
    id: "data_room_documents", dim: "iri", unit: "count",
    name: { en: "Data-room documents ready (cumulative)", vi: "Tài liệu data room đã sẵn sàng (luỹ kế)" },
    how: { en: "Current documents in the data room: deck, financial model, cap table, constitution, key contracts…", vi: "Tài liệu hiện hành trong data room: deck, mô hình tài chính, cap table, điều lệ, hợp đồng chính…" },
    why: { en: "A complete data room shortens diligence and lifts investor readiness.", vi: "Data room đầy đủ rút ngắn thẩm định và tăng mức sẵn sàng gọi vốn." },
    collect: { en: "upload documents to the data room", vi: "tải tài liệu lên data room" },
    targets: { early: [3, 6, 8], seed: [5, 8, 12], growth: [8, 12, 15] },
  },
  {
    id: "compliance_basics", dim: "lco", unit: "count",
    name: { en: "Compliance basics closed (of 5)", vi: "Hạng mục tuân thủ cơ bản đã hoàn tất (trên 5)" },
    how: { en: "ABN/ACN registered, IP assigned to the company, privacy policy, founder agreement, ESOP documents.", vi: "Đăng ký ABN/ACN, chuyển giao IP cho công ty, chính sách quyền riêng tư, thoả thuận sáng lập, tài liệu ESOP." },
    why: { en: "Open legal basics are diligence blockers.", vi: "Các hạng mục pháp lý cơ bản còn mở là điểm chặn khi thẩm định." },
    collect: { en: "verify your ABN and upload the signed documents", vi: "xác minh ABN và tải lên các tài liệu đã ký" },
    targets: { early: [2, 4, 5], seed: [3, 4, 5], growth: [4, 5, 5] },
  },
  {
    id: "moat_evidence", dim: "svm", unit: "count",
    name: { en: "Moat evidence items (cumulative)", vi: "Bằng chứng lợi thế bền vững (luỹ kế)" },
    how: { en: "Filed IP, exclusive partnerships, proprietary data sets or switching-cost proof, each with a document.", vi: "IP đã nộp, hợp tác độc quyền, bộ dữ liệu độc quyền hoặc bằng chứng chi phí chuyển đổi, mỗi mục kèm tài liệu." },
    why: { en: "A documented moat turns the strategy claim into evidence.", vi: "Lợi thế có tài liệu biến tuyên bố chiến lược thành bằng chứng." },
    collect: { en: "upload IP filings or partnership agreements", vi: "tải lên hồ sơ IP hoặc thoả thuận hợp tác" },
    targets: { early: [1, 1, 2], seed: [1, 2, 3], growth: [2, 3, 4] },
  },
];

const MRR_TEXT = {
  name: { en: "Monthly recurring revenue (MRR)", vi: "Doanh thu định kỳ hằng tháng (MRR)" },
  how: { en: "Active subscriptions / recurring invoices at month end, in A$ ex GST.", vi: "Tổng gói đăng ký / hoá đơn định kỳ đang hoạt động vào cuối tháng, A$ chưa GST." },
  why: (pct: number): Txt => ({
    en: `Suggested: ${pct}% month-on-month growth from the revenue this report ran on — a typical bar at this stage.`,
    vi: `Gợi ý: tăng ${pct}%/tháng từ mức doanh thu báo cáo này sử dụng — mức thường gặp ở giai đoạn này.`,
  }),
} as const;

const SOURCE_LABEL: Record<string, Txt> = {
  connector: { en: "Connected revenue source", vi: "Nguồn doanh thu đã kết nối" },
  document: { en: "Uploaded financial document", vi: "Tài liệu tài chính đã tải lên" },
  founder_stated: { en: "Founder-stated (unverified)", vi: "Nhà sáng lập tự khai (chưa xác minh)" },
};

const STAGE_GROWTH: Record<Tier, number> = { early: 15, seed: 10, growth: 6 };

function tierOf(stage: number): Tier {
  return stage <= 2 ? "early" : stage <= 4 ? "seed" : "growth";
}

function roundMoney(v: number): number {
  return v >= 10_000 ? Math.round(v / 100) * 100 : Math.round(v / 10) * 10;
}

interface PlanStepLite { title: string; dim: DimKey; day: 30 | 60 | 90; lift: number }

function planSteps(report: ReportV2): PlanStepLite[] {
  const steps = report.actionPlan.steps.map((s) => ({ title: s.title, dim: s.dimension, day: s.day, lift: Number.isFinite(s.expectedLift) ? s.expectedLift : 0 }));
  if (steps.length) return steps;
  return report.dimensions
    .filter((ch) => ch.nextAction.title.trim())
    .map((ch) => ({ title: ch.nextAction.title, dim: ch.dim, day: ch.nextAction.window === "90d" ? 90 : 30, lift: Number.isFinite(ch.nextAction.expectedLift) ? ch.nextAction.expectedLift : 0 }) as PlanStepLite);
}

/** The KPI table for a report. Deterministic; never throws. */
export function buildKpiTargets(report: ReportV2): KpiTarget[] {
  const l: L = report.locale === "vi" ? "vi" : "en";
  const tier = tierOf(report.cover.stage ?? 0);
  const steps = planSteps(report);
  const stepFor = (dim: DimKey) => steps.find((s) => s.dim === dim)?.title;
  const out: KpiTarget[] = [];

  // 1. Revenue: MRR stepped from the measured figure, else paying customers.
  const v = report.valuation;
  const inputs = isValuationAvailable(v) ? v.inputs : undefined;
  if (inputs && inputs.revenueSource !== "none" && inputs.mrrAud > 0) {
    const g = STAGE_GROWTH[tier];
    const m = inputs.mrrAud;
    const at = (n: number) => roundMoney(m * Math.pow(1 + g / 100, n));
    out.push({
      id: "mrr", kpi: MRR_TEXT.name[l], dimension: "tre", unit: "aud",
      current: { value: Math.round(m), unit: "aud", source: SOURCE_LABEL[inputs.revenueSource]?.[l] ?? inputs.revenueSource },
      target30: at(1), target60: at(2), target90: at(3), basis: "from_current",
      howToMeasure: MRR_TEXT.how[l], rationale: MRR_TEXT.why(g)[l],
      ...(stepFor("tre") ? { linkedStep: stepFor("tre") } : {}),
    });
  }

  const fromDef = (d: KpiDef): KpiTarget => {
    const [t30, t60, t90] = d.targets[tier];
    const step = stepFor(d.dim);
    return {
      id: d.id, kpi: d.name[l], dimension: d.dim, unit: d.unit, current: null,
      target30: t30, target60: t60, target90: t90, basis: "suggested",
      howToMeasure: d.how[l], rationale: d.why[l], collectVia: d.collect[l],
      ...(step ? { linkedStep: step } : {}),
    };
  };
  const defFor = (dim: DimKey): KpiDef | undefined => {
    if (dim === "mpc") return DEFS.find((d) => d.id === (tier === "early" ? "discovery_interviews" : "visitor_signup_conversion"));
    if (dim === "tre") return out.some((k) => k.id === "mrr") ? undefined : DEFS.find((d) => d.id === "paying_customers");
    return DEFS.find((d) => d.dim === dim);
  };
  const add = (dim: DimKey) => {
    const d = defFor(dim);
    if (d && !out.some((k) => k.id === d.id) && out.length < KPI_TARGETS_MAX - 1) out.push(fromDef(d));
  };

  add("tre");
  // 2. One KPI per dimension the plan works on (plan order), then the defaults.
  for (const s of steps) add(s.dim);
  for (const dim of ["mpc", "iri", "ptd", "cgh", ...DIM_ORDER] as DimKey[]) {
    if (out.length >= KPI_TARGETS_MIN) break;
    add(dim);
  }

  // 3. The dimension score the plan lifts most: measured score + the steps' lift by window.
  const liftByDim = new Map<DimKey, number>();
  for (const s of steps) liftByDim.set(s.dim, (liftByDim.get(s.dim) ?? 0) + Math.max(0, s.lift));
  const top = [...liftByDim.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0]?.[0];
  const ch = top ? report.dimensions.find((d) => d.dim === top) : undefined;
  if (ch && ch.band !== "pending") {
    const by = (day: number) => steps.filter((s) => s.dim === ch.dim && s.day <= day).reduce((a, s) => a + Math.max(0, s.lift), 0);
    const cap = (n: number) => Math.min(100, Math.round(ch.score + n));
    const title = l === "vi" ? ch.titleVi || ch.title : ch.title;
    out.push({
      id: `svi_${ch.dim}`, kpi: l === "vi" ? `Điểm ${title}` : `${title} score`, dimension: ch.dim, unit: "points",
      current: { value: Math.round(ch.score), unit: "points", source: l === "vi" ? "Điểm trong báo cáo này" : "Score in this report" },
      target30: cap(by(30)), target60: cap(by(60)), target90: cap(by(90)), basis: "plan_lift",
      howToMeasure: l === "vi" ? "Chạy lại báo cáo sau khi thêm bằng chứng; điểm chương được tính lại." : "Re-run the report after adding the evidence; the chapter score is recomputed.",
      rationale: l === "vi" ? "Mục tiêu = điểm hiện tại + mức tăng dự kiến của các bước trong kế hoạch 90 ngày." : "Target = current score + the expected lift of the 90-day plan steps in this dimension.",
      ...(stepFor(ch.dim) ? { linkedStep: stepFor(ch.dim) } : {}),
    });
  }
  return out.slice(0, KPI_TARGETS_MAX);
}

/** Formatted KPI value ("A$12,400", "2.5%", "12 months", "30", "62 pts"). */
export function formatKpiValue(value: number, unit: KpiUnit, locale: string | null | undefined = "en"): string {
  const n = (x: number, digits = 0) => x.toLocaleString(locale === "vi" ? "vi-VN" : "en-AU", { maximumFractionDigits: digits });
  if (unit === "aud") return `A$${n(value)}`;
  if (unit === "percent") return `${n(value, 1)}%`;
  if (unit === "months") return locale === "vi" ? `${n(value)} tháng` : `${n(value)} months`;
  if (unit === "points") return locale === "vi" ? `${n(value)} điểm` : `${n(value)} pts`;
  return n(value);
}

/** Labels shared by the web, PDF and DOCX renders. */
export function kpiStrings(locale: string | null | undefined) {
  const vi = locale === "vi";
  return {
    title: vi ? "KPI & mục tiêu 30/60/90 ngày" : "KPIs & 30/60/90-day targets",
    caption: vi
      ? "KPI theo dõi kế hoạch 90 ngày. Giá trị hiện tại chỉ lấy từ dữ liệu đã đo trong báo cáo này; mục tiêu là đề xuất, không phải số liệu đã đo."
      : "KPIs that track the 90-day plan. Current values come only from data measured in this report; targets are suggestions, not measured figures.",
    thKpi: vi ? "KPI" : "KPI",
    thCurrent: vi ? "Hiện tại" : "Current",
    th30: vi ? "30 ngày" : "30 days",
    th60: vi ? "60 ngày" : "60 days",
    th90: vi ? "90 ngày" : "90 days",
    thHow: vi ? "Cách đo" : "How to measure",
    noData: (via: string | undefined) => (vi ? `Chưa có dữ liệu — thu thập bằng cách ${via ?? "thêm bằng chứng"}` : `No data yet — collect via: ${via ?? "add evidence"}`),
    basis: { suggested: vi ? "Mục tiêu gợi ý" : "Suggested target", from_current: vi ? "Gợi ý từ giá trị hiện tại" : "Suggested, from current", plan_lift: vi ? "Theo mức tăng của kế hoạch" : "From the plan's lift" } as Record<KpiTarget["basis"], string>,
    tracks: (step: string) => (vi ? `Theo dõi: ${step}` : `Tracks: ${step}`),
  };
}
