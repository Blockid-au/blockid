import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/consent", () => ({ recordMarketingConsent: vi.fn() }));

import { recordCheckoutFollowUpConsent } from "./checkout-consent";

const order = { id: "g-1", email: " Buyer@Example.com ", user_id: null };

describe("recordCheckoutFollowUpConsent (G37 D36)", () => {
  it("records nothing when the box was not ticked", async () => {
    const record = vi.fn();
    expect(await recordCheckoutFollowUpConsent({ metadata: { scope: "guest_analysis" }, order }, { record })).toBe("not_requested");
    expect(record).not.toHaveBeenCalled();
  });

  it("records the v3 checkout wording for the buyer's address with method report_checkout", async () => {
    const record = vi.fn(async () => true);
    const out = await recordCheckoutFollowUpConsent({ metadata: { follow_up_consent: "2026-12-12.v3" }, order: { ...order, user_id: "u-9" } }, { record });
    expect(out).toBe("recorded");
    expect(record).toHaveBeenCalledWith({
      email: "buyer@example.com",
      userId: "u-9",
      granted: true,
      method: "report_checkout",
      version: "2026-12-12.v3",
      detail: { interest: "report", guest_order_id: "g-1" },
    });
  });

  it("an unknown version falls back to the checkout wording; a write failure never throws", async () => {
    const record = vi.fn(async () => {
      throw new Error("db");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await recordCheckoutFollowUpConsent({ metadata: { follow_up_consent: "x" }, order }, { record })).toBe("failed");
    expect(record.mock.calls[0][0]).toMatchObject({ version: "2026-12-12.v3" });
  });
});
