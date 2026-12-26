import { describe, expect, it } from "vitest";
import { HOMEPAGE_HERO } from "@/lib/marketing/homepage-hero";
import { isVietnamese } from "./is-vietnamese";

describe("isVietnamese (G42-E)", () => {
  const flat = (o: object): string[] => Object.values(o).flatMap((v) => (typeof v === "string" ? [v] : flat(v)));

  it("recognises every line of the Vietnamese hero and none of the English one", () => {
    for (const s of flat(HOMEPAGE_HERO.vi)) expect(isVietnamese(s), s).toBe(true);
    for (const s of flat(HOMEPAGE_HERO.en)) expect(isVietnamese(s), s).toBe(false);
  });
  it("copes with English product names, decomposed accents and non-text", () => {
    expect(isVietnamese("Chỉ cần một báo cáo? Full Business Report A$9.99, thanh toán một lần")).toBe(true);
    expect(isVietnamese("Hiểu rõ doanh nghiệp".normalize("NFD"))).toBe(true);
    expect(isVietnamese("A$9.99")).toBe(false);
    expect(isVietnamese("")).toBe(false);
  });
  it("still translates an English sentence that mentions a Vietnamese name", () => {
    expect(isVietnamese("Founded in Sydney by Nguyễn An to help small cafes roster staff")).toBe(false);
  });
});
