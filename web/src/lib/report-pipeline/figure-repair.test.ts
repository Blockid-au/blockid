import { describe, expect, it } from "vitest";
import { repairFigures } from "./figure-repair";

const SOURCE = "40 paying clinics, A$9,200 MRR. No-shows fell from 12% to 7% across 18 clinics. 8,400 active Australian businesses. Median 65, p75 80. SVI 75. Median raise A$50. Gross margin 78%. Runway 7 months. 6 hours a week. A$500 plan. 500 users.";

describe("G41 figure repair", () => {
  it.each([
    ["A$78% gross margin", "78% gross margin"],
    ["runway is A$7 months, burn A$14,000", "runway is 7 months, burn A$14,000"],
    ["spend A$6 hours a week", "spend 6 hours a week"],
    ["A$9,200 MRR from A$40 paying clinics", "A$9,200 MRR from 40 paying clinics"],
    ["từ A$12% xuống A$7% trên A18 clinics", "từ 12% xuống 7% trên 18 clinics"],
    ["A$40 phòng khám trả phí", "40 phòng khám trả phí"],
    ["from 12%$ to 7% across A$18$ clinics", "from 12% to 7% across 18 clinics"],
    ["A$8,400$ active Australian businesses", "8,400 active Australian businesses"],
    ["margin $78%$ here", "margin 78% here"],
    ["TRE A$78/100, above the median A$65 and below p75 A$80", "TRE 78/100, above the median 65 and below p75 80"],
    ["SVI tổng thể A$75 cho thấy", "SVI tổng thể 75 cho thấy"],
    ["raising A$750,000$ now", "raising A$750,000 now"],
    ["retained A$60–80%, held A$1–10 years", "retained 60–80%, held 1–10 years"],
    ["tốn A$6 giờ mỗi tuần, runway A$7 tháng", "tốn 6 giờ mỗi tuần, runway 7 tháng"],
  ])("repairs %s", (input, want) => {
    expect(repairFigures(input, SOURCE)).toBe(want);
  });

  it.each([
    "A$9,200 MRR and A$230 per clinic per month",
    "A$5,100 tháng Sáu lên A$9,200 tháng Mười Một",
    "CAC A$640 mỗi clinic",
    "A$250–A$550 per class",
    "median A$50 per seat",
    "median A$65k ARR and median A$1.2m",
    "about 5 $20 vouchers",
    "A$500 users pay", // 500 is also money in the source: leave it
    "A$77 clinics", // 77 is not a count in the source: leave it for the critic
    "A$1.2 million over 3 years",
    "Series A 18 clinics",
    '{"evidence_id":"71f3b58a-0523-4067-8a5f-49a14d361656","score":50}',
  ])("leaves %s", (input) => {
    expect(repairFigures(input, SOURCE)).toBe(input);
  });
});
