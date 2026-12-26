import { describe, expect, it } from "vitest";
import { resolveClientLocale } from "./client-locale";

const at = (pathname: string, remembered: string | null = null, cookie: string | null = null) => resolveClientLocale({ pathname, remembered, cookie });

describe("resolveClientLocale (G42-E)", () => {
  it("a /vi page is Vietnamese and the tab remembers it", () => {
    expect(at("/vi")).toEqual({ locale: "vi", remember: "vi" });
    expect(at("/vi/pricing")).toEqual({ locale: "vi", remember: "vi" });
  });
  it("pages without a /vi mirror stay Vietnamese in that tab, and English otherwise", () => {
    expect(at("/analyze", "vi")).toEqual({ locale: "vi", remember: "vi" });
    expect(at("/analyze")).toEqual({ locale: "en", remember: null });
  });
  it("the English home ends it", () => {
    expect(at("/", "vi")).toEqual({ locale: "en", remember: null });
  });
  it("an explicit choice always wins and clears the tab memory", () => {
    expect(at("/vi", "vi", "en")).toEqual({ locale: "en", remember: null });
    expect(at("/pricing", null, "vi")).toEqual({ locale: "vi", remember: null });
    expect(at("/analyze", "vi", "xx").locale).toBe("vi");
  });
});
