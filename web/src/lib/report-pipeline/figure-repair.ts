// figure-repair — G41: a model sometimes puts the AUD prefix on numbers that
// are not money ("A$78% gross margin", "runway is A$7 months", "A$40 paying
// clinics", "A18 clinics"; Hy4-flash, 2 of 7 trial reports on 2026-12-24).
// The reviser fixes those it sees, but sections past the auditor cap reached
// the reader. This runs on every model answer, before anything parses it.
//
// Only the prefix is ever removed; no digit changes. A percentage or an
// English duration can never carry a currency. A counted noun loses the
// prefix only when the prompt's own data holds that bare number and never
// holds it as money. LaTeX math delimiters ("A$40$ clinics", "20%$") lose the
// closing sign first. Pure.

const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;
const RANGE = String.raw`${NUM}(?:\s?[–-]\s?${NUM})?`;
/** The closing `$` of a LaTeX span: right after a figure and not opening the next amount. */
const MATH_CLOSE_RE = /(\d\s?%?)\$(?!\s?\d)/g;
const MONEY_PERCENT_RE = new RegExp(String.raw`(?<![A-Za-z])A?\$\s?(${RANGE}\s?%)`, "g");
const MONEY_DURATION_RE = new RegExp(String.raw`(?<![A-Za-z])A?\$\s?(${RANGE}[ -](?:minutes|hours|days|weeks|months|years)\b)`, "g");
const COUNT_NOUN = String.raw`(?:(?:paying|paid|active|new|independent|pilot|trial|australian|physiotherapy|small)\s+){0,2}(?:clinics|customers|clients|users|subscribers|companies|businesses|startups|employees|staff|people|patients|members|partners|schools|stores|sites|teams|pilots|phòng khám|khách hàng|người dùng|nhân viên|doanh nghiệp|công ty|clinic trả phí|phút|giờ|ngày|tuần|tháng|năm)`;
const MONEY_COUNT_RE = new RegExp(String.raw`A\$\s?(${NUM})(?=\s+${COUNT_NOUN}(?![\p{L}\p{M}]))`, "giu");
const LETTER_COUNT_RE = new RegExp(String.raw`(?<![\p{L}\p{N}$])A(\d{1,4})(?=\s+${COUNT_NOUN}(?![\p{L}\p{M}]))`, "gu");

/** "A$78/100" is a score; so is "median A$65" / "SVI A$75" when the data holds the bare number only. */
const MONEY_OUT_OF_100_RE = /(?<![A-Za-z])A?\$\s?(\d{1,3}\s?\/\s?100)(?!\d)/g;
const MONEY_SCORE_RE = /(?<=(?:median|trung vị|p25|p50|p75|SVI|score|điểm)\s(?:(?:of|is|at|tổng thể|là)\s)?)A\$\s?(\d{1,3})(?![\d,.]\d|\d|\s?(?:k|m|bn|million|billion|triệu|tỷ|nghìn)(?![\p{L}\p{N}]))/giu;

/** True when `source` holds `num` as a plain number and never right after a currency sign / code. */
function isBareCountIn(source: string, num: string): boolean {
  const n = num.replace(/[.]/g, "\\.");
  const bare = new RegExp(String.raw`(?<![\d.,$A-Za-z])${n}(?![\d%]|[.,]\d)`);
  const money = new RegExp(String.raw`(?:\$|AUD|USD)\s?${n}(?!\d|[.,]\d)`, "i");
  return bare.test(source) && !money.test(source);
}

/** Remove a currency prefix from numbers that are not money. `source` = the data the model was given. */
export function repairFigures(text: string, source: string): string {
  if (!/(?:A|\$)\s?\d|\d\s?%?\$/.test(text)) return text;
  const count = (match: string, num: string) => (isBareCountIn(source, num) ? num : match);
  return text
    .replace(MATH_CLOSE_RE, "$1")
    .replace(MONEY_PERCENT_RE, "$1")
    .replace(MONEY_DURATION_RE, "$1")
    .replace(MONEY_OUT_OF_100_RE, "$1")
    .replace(MONEY_SCORE_RE, count)
    .replace(MONEY_COUNT_RE, count)
    .replace(LETTER_COUNT_RE, count);
}
