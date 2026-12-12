import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GuestOrderProgressView, POLL_GIVE_UP_MS, guestOrderPhase } from "./guest-order-progress";

describe("guestOrderPhase (G37 success-page hand-off)", () => {
  it("keeps confirming until the webhook marks the order paid", () => {
    expect(guestOrderPhase(null, 0)).toBe("confirming");
    expect(guestOrderPhase({ status: "pending", verified: true }, 1000)).toBe("confirming");
    expect(guestOrderPhase({ status: "paid", verified: true }, 1000)).toBe("starting");
    expect(guestOrderPhase({ status: "analyzing", verified: true, reportUrl: null }, 1000)).toBe("starting");
  });

  it("redirects only a verified session with a signed /analyze link", () => {
    expect(guestOrderPhase({ status: "analyzing", verified: true, reportUrl: "/analyze/x?t=1.s" }, 0)).toBe("redirect");
    expect(guestOrderPhase({ status: "analyzing", verified: true, reportUrl: "https://evil.example/" }, 0)).toBe("starting");
    expect(guestOrderPhase({ status: "analyzing", verified: false }, 0)).toBe("email");
  });

  it("surfaces refunds and failures, and gives up after the budget", () => {
    expect(guestOrderPhase({ status: "refunded", verified: true, refunded: true }, 0)).toBe("refunded");
    expect(guestOrderPhase({ status: "failed", verified: true }, 0)).toBe("failed");
    expect(guestOrderPhase({ status: "paid", verified: true }, POLL_GIVE_UP_MS)).toBe("email");
    expect(guestOrderPhase({ status: "delivered", verified: true }, 0)).toBe("email");
  });
});

describe("GuestOrderProgressView", () => {
  it("shows the ETA while waiting", () => {
    const html = renderToStaticMarkup(<GuestOrderProgressView phase="starting" />);
    expect(html).toContain('data-phase="starting"');
    expect(html).toContain("about 5 minutes, at most 10");
    expect(html).toContain('role="status"');
  });

  it("tells a refunded buyer they were refunded, without an ETA", () => {
    const html = renderToStaticMarkup(<GuestOrderProgressView phase="refunded" />);
    expect(html).toContain("you have been refunded");
    expect(html).not.toContain("Estimated wait");
  });
});
