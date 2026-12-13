// full-report-offer — the ONE description of the one-off Full Business Report
// (G37, founder 12/12/2026; docs/plans/g37-one-time-full-report-2026-12-12.md
// D31–D33, Lane A item 4).
//
// Every surface that sells the A$9.99 report — the /analyze review-before-pay
// dialog, the /pricing card, the success page — reads its words from here,
// so "what is inside", "how long", "how many pages" and the refund line can
// never drift between them.
//
//   * `fullReportContents(locale)` — what the 16 sections give the buyer.
//   * `estimateInputCompleteness(input)` — a 0–100 completeness score from
//     what the buyer handed over (typed description length + the business
//     facts it mentions, a website, a pitch deck) mapped onto the measured
//     10–25 page range (12/12/2026: median 6,893 words ≈ 23 pages for a
//     well-described business; a thin one-liner still gets every section).
//   * `fullReportReviewCopy(locale)` — the review dialog's strings, EN + VI.
//
// Pure and isomorphic (no I/O), safe in "use client".

export type OfferLocale = "en" | "vi";

/** Product name on every buyer-facing surface (receipts say "Full report"). */
export const FULL_REPORT_PRODUCT_NAME = "Full Business Report";

/** Measured generation time (12/12/2026: p50 256 s, p95 335 s, max 337 s). */
export const FULL_REPORT_WAIT_MINUTES = Object.freeze({ typical: 5, max: 10 });

/** The page range the founder promised (D31: "10–25 pages by how complete the description is"). */
export const FULL_REPORT_PAGES = Object.freeze({ min: 10, max: 25 });

const CONTENTS: Readonly<Record<OfferLocale, readonly string[]>> = Object.freeze({
  en: Object.freeze([
    "Startup Value Index score — all 8 dimensions scored and explained",
    "Valuation in A$ as at today, with the methods behind it",
    "Risk matrix — likelihood × impact, with what to do about each risk",
    "Competitor and alternatives comparison",
    "KPI targets for the next 30, 60 and 90 days",
    "A 90-day action plan, step by step",
    "Australian comparables, evidence register and questions to ask next",
    "On the web and as a PDF e-mailed to you",
  ]),
  vi: Object.freeze([
    "Chỉ số Startup Value Index — chấm điểm và giải thích đủ 8 chiều",
    "Định giá bằng A$ tại thời điểm hôm nay, kèm phương pháp tính",
    "Ma trận rủi ro — khả năng × mức ảnh hưởng, kèm cách xử lý từng rủi ro",
    "So sánh với đối thủ và các giải pháp thay thế",
    "Mục tiêu KPI cho 30, 60 và 90 ngày tới",
    "Kế hoạch hành động 90 ngày, từng bước",
    "Công ty so sánh tại Úc, sổ bằng chứng và các câu hỏi nên hỏi tiếp",
    "Xem trên web và nhận bản PDF qua e-mail",
  ]),
});

/** What the Full Business Report contains (16 sections), in the buyer's language. */
export function fullReportContents(locale: OfferLocale = "en"): readonly string[] {
  return CONTENTS[locale] ?? CONTENTS.en;
}

// ─── Input completeness → estimated pages ────────────────────────────────────

export interface InputCompletenessInput {
  /** The typed description (or the text the visitor pasted). */
  description?: string | null;
  /** A website URL the report will read. */
  websiteUrl?: string | null;
  /** A pitch deck / document is attached. */
  hasPitchDeck?: boolean;
}

export type CompletenessTip = "website" | "deck" | "detail";

export interface InputCompleteness {
  /** 0–100. */
  score: number;
  /** Estimated pages, FULL_REPORT_PAGES.min … max. */
  pages: number;
  /** basic < 40 ≤ good < 70 ≤ rich. */
  level: "basic" | "good" | "rich";
  /** What would make the report deeper, most useful first. */
  tips: CompletenessTip[];
}

/**
 * Business facts a description can carry. Each one found adds detail the
 * chapters can use (customers → traction, revenue → valuation, team → team
 * chapter, market → market size, competitors → comparison, price → model).
 */
const FACT_PATTERNS: readonly RegExp[] = [
  /\b(customers?|users?|clients?|subscribers?|pilots?|khách hàng|người dùng)\b/iu,
  /\b(revenue|mrr|arr|sales|turnover|profit|doanh thu|lợi nhuận)\b|\$\s?\d/iu,
  /\b(team|founders?|co-?founders?|cto|ceo|engineers?|đội ngũ|nhà sáng lập)\b/iu,
  /\b(market|tam|sam|industry|sector|segment|thị trường|ngành)\b/iu,
  /\b(competitors?|competition|alternatives?|versus|vs\.?|đối thủ|cạnh tranh)\b/iu,
  /\b(pric(?:e|es|ing)|subscription|per month|\/mo|fee|giá|thuê bao)\b/iu,
];

const WORD_TIERS: ReadonlyArray<readonly [number, number]> = [
  [400, 45],
  [150, 38],
  [50, 28],
  [20, 18],
  [8, 10],
];

function wordCount(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/u).length : 0;
}

function isHttpUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const u = new URL(value.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * How complete the buyer's input is, and the page count it should produce.
 * Weights: description length up to 45, business facts it mentions up to 15
 * (2.5 each), a website 30, a pitch deck 40 — capped at 100. A deck alone
 * lands mid-range; a deck + website or a long, fact-rich description lands
 * near the top. Deterministic; pinned by full-report-offer.test.ts.
 */
export function estimateInputCompleteness(input: InputCompletenessInput): InputCompleteness {
  const text = (input.description ?? "").trim();
  // A URL typed into the description box counts as the website, not as words.
  const textIsUrl = isHttpUrl(text) && !/\s/u.test(text);
  const words = textIsUrl ? 0 : wordCount(text);
  const hasWebsite = isHttpUrl(input.websiteUrl) || textIsUrl;
  const hasDeck = input.hasPitchDeck === true;

  let score = 0;
  for (const [min, pts] of WORD_TIERS) {
    if (words >= min) {
      score += pts;
      break;
    }
  }
  if (!textIsUrl && text) {
    const facts = FACT_PATTERNS.filter((re) => re.test(text)).length;
    score += facts * 2.5;
  }
  if (hasWebsite) score += 30;
  if (hasDeck) score += 40;
  score = Math.max(0, Math.min(100, Math.round(score)));

  const { min, max } = FULL_REPORT_PAGES;
  const pages = Math.round(min + ((max - min) * score) / 100);
  const level = score >= 70 ? "rich" : score >= 40 ? "good" : "basic";

  const tips: CompletenessTip[] = [];
  if (!hasDeck) tips.push("deck");
  if (!hasWebsite) tips.push("website");
  if (!hasDeck && !hasWebsite && words < 150) tips.push("detail");
  return { score, pages, level, tips: score >= 85 ? [] : tips };
}

// ─── Review-before-pay copy (EN + VI) ────────────────────────────────────────

export interface FullReportReviewCopy {
  title: string;
  productName: string;
  priceSuffix: string;
  insideHeading: string;
  /** `{pages}` filled by the dialog. */
  pagesLine: string;
  pagesRange: string;
  completenessLabel: string;
  levels: Record<InputCompleteness["level"], string>;
  tip: string;
  tipEdit: string;
  waitHeading: string;
  waitLine: string;
  emailLabel: string;
  emailLocked: string;
  /** Delivery is part of the purchase — stated as text, never a checkbox (G37 UI review). */
  deliveryNote: string;
  /** "By paying you agree to the {terms} (refunds: clause 3A)." — `{terms}` is the link. */
  termsLine: string;
  termsLink: string;
  refund: string;
  /** `{price}` filled by the dialog. */
  pay: string;
  paying: string;
  footnote: string;
  close: string;
  errors: { email: string; generic: string };
}

const REVIEW_COPY: Readonly<Record<OfferLocale, FullReportReviewCopy>> = Object.freeze({
  en: {
    title: "Review your order",
    productName: FULL_REPORT_PRODUCT_NAME,
    priceSuffix: "inc. GST · one-off",
    insideHeading: "What's inside — all 16 sections",
    pagesLine: "Estimated length: about {pages} pages",
    pagesRange: "10–25 pages, depending on how much you give us",
    completenessLabel: "Input completeness",
    levels: { basic: "Basic", good: "Good", rich: "Rich" },
    tip: "Add your website or pitch deck for a deeper report.",
    tipEdit: "Add more detail",
    waitHeading: "Estimated wait",
    waitLine: `About ${FULL_REPORT_WAIT_MINUTES.typical} minutes, at most ${FULL_REPORT_WAIT_MINUTES.max}. You can watch it being written, live.`,
    emailLabel: "Your report is e-mailed to",
    emailLocked: "Your account e-mail — the report is saved to your account too.",
    deliveryNote: "The report is e-mailed to this address as part of your purchase.",
    termsLine: "By paying you agree to the {terms} (refunds: clause 3A).",
    termsLink: "Terms",
    refund: "If we can't generate your report, you're refunded automatically. Once it is delivered it is non-refundable, except where the Australian Consumer Law requires.",
    pay: "Pay {price}",
    paying: "Opening secure checkout…",
    footnote: "Card payment by Stripe · GST tax invoice included · Not financial advice.",
    close: "Close",
    errors: {
      email: "Enter a valid e-mail so we can send your report.",
      generic: "Something went wrong. Try again.",
    },
  },
  vi: {
    title: "Xem lại đơn hàng",
    productName: FULL_REPORT_PRODUCT_NAME,
    priceSuffix: "đã gồm GST · trả một lần",
    insideHeading: "Nội dung — đủ 16 phần",
    pagesLine: "Độ dài ước tính: khoảng {pages} trang",
    pagesRange: "10–25 trang, tuỳ lượng thông tin bạn cung cấp",
    completenessLabel: "Mức đầy đủ của thông tin",
    levels: { basic: "Cơ bản", good: "Khá", rich: "Đầy đủ" },
    tip: "Thêm website hoặc pitch deck để report sâu hơn.",
    tipEdit: "Bổ sung thông tin",
    waitHeading: "Thời gian chờ ước tính",
    waitLine: `Khoảng ${FULL_REPORT_WAIT_MINUTES.typical} phút, tối đa ${FULL_REPORT_WAIT_MINUTES.max} phút. Bạn có thể xem report được viết trực tiếp.`,
    emailLabel: "Report được gửi tới e-mail",
    emailLocked: "E-mail tài khoản của bạn — report cũng được lưu vào tài khoản.",
    deliveryNote: "Report được gửi tới địa chỉ này qua e-mail — đây là một phần của đơn hàng.",
    termsLine: "Khi thanh toán, bạn đồng ý với {terms} (hoàn tiền: điều 3A).",
    termsLink: "Điều khoản",
    refund: "Nếu chúng tôi không tạo được report, bạn được hoàn tiền tự động. Sau khi đã giao, report không hoàn tiền, trừ khi Luật Người tiêu dùng Úc yêu cầu.",
    pay: "Thanh toán {price}",
    paying: "Đang mở trang thanh toán…",
    footnote: "Thanh toán thẻ qua Stripe · Có hoá đơn thuế GST · Không phải tư vấn tài chính.",
    close: "Đóng",
    errors: {
      email: "Nhập e-mail hợp lệ để chúng tôi gửi report.",
      generic: "Đã có lỗi. Vui lòng thử lại.",
    },
  },
});

export function fullReportReviewCopy(locale: OfferLocale = "en"): FullReportReviewCopy {
  return REVIEW_COPY[locale] ?? REVIEW_COPY.en;
}
