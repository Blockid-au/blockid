import { describe, expect, it } from "vitest";
import { PRICE_NOTICE_MIN_DAYS, priceNoticeKey, priceNoticeLeadTimeOk, renderPriceChangeNotice } from "./price-change-notice";

const NOW = Date.UTC(2027, 0, 1) / 1000;
const DAY = 86_400;

describe("price-change notice (Terms cl. 4 — 30 days' notice)", () => {
  it("requires at least 30 full days of lead time", () => {
    expect(PRICE_NOTICE_MIN_DAYS).toBe(30);
    expect(priceNoticeLeadTimeOk(NOW + 30 * DAY, NOW)).toBe(true);
    expect(priceNoticeLeadTimeOk(NOW + 30 * DAY - 1, NOW)).toBe(false);
    expect(priceNoticeLeadTimeOk(Number.NaN, NOW)).toBe(false);
  });

  it("keys one notice per plan and effective date", () => {
    expect(priceNoticeKey("investor_angel", Date.UTC(2027, 2, 1) / 1000)).toBe("price_change_investor_angel_2027-03-01");
  });

  it("an increase names old and new price, the date, and how to avoid the new price", () => {
    const n = renderPriceChangeNotice({
      name: "Eva",
      planName: "Scout",
      oldCents: 7_900,
      newCents: 8_900,
      interval: "month",
      effectiveFromSec: Date.UTC(2027, 2, 1, 3) / 1000,
    });
    expect(n.subject).toBe("Price change: BlockID Scout will be A$89 per month (inc. GST) from 1 March 2027");
    expect(n.text).toContain("from A$79 per month to A$89 per month (both including GST)");
    expect(n.text).toContain("cancel online before 1 March 2027");
    expect(n.text).toContain("never be charged the new price");
    expect(n.html).toContain("https://blockid.au/workspace/billing");
  });

  it("a decrease says nothing is needed", () => {
    const n = renderPriceChangeNotice({ name: "Eva", planName: "Scout", oldCents: 8_900, newCents: 7_900, interval: "year", effectiveFromSec: NOW + 40 * DAY });
    expect(n.text).toContain("the lower price applies automatically");
    expect(n.text).not.toContain("never be charged");
  });

  it("escapes names in HTML", () => {
    const n = renderPriceChangeNotice({ name: "<b>x</b>", planName: "Scout", oldCents: 1, newCents: 2, interval: "month", effectiveFromSec: NOW + 40 * DAY });
    expect(n.html).not.toContain("<b>x</b>");
  });
});
