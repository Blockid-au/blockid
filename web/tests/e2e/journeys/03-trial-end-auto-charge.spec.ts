/**
 * Journey 03 — Trial ends → auto-charge.
 *
 * Uses qa-founder-4 (trial_last_day). Fast-forwards the mock clock to T+7d,
 * fires subscription.updated (trialing→active) + invoice.paid, then asserts
 * the first invoice appears.
 */

import { test, expect } from "@playwright/test";
import { loginAs } from "../fixtures/accounts";
import { advanceTrialClock } from "../fixtures/stripe";

test.describe("Journey 03 — trial-end auto-charge", () => {
  test("qa-founder-4 converts from trial to active with first invoice", async ({ page }) => {
    const account = await loginAs(page, "qa-founder-4@blockid.au");

    await advanceTrialClock({ userId: account.email, days: 7 });

    await page.goto("/workspace/billing");
    await expect(page.getByTestId("current-plan-chip")).toContainText(/active|paid/i, {
      timeout: 15_000,
    });

    // First invoice row
    await expect(page.locator("table tr", { hasText: /paid|A\$/i }).first()).toBeVisible();
  });
});
