import { describe, expect, it } from "vitest";
import type { SubscriptionCharge } from "./subscription-charge";
import { reminderDue, renderSubscriptionReminder } from "./subscription-reminders";

const DAY = 86_400;
const NOW = 1_800_000_000;

function charge(over: Partial<SubscriptionCharge>): SubscriptionCharge {
  return {
    amountCents: 149_000,
    currency: "aud",
    interval: "year",
    intervalCount: 1,
    periodEnd: NOW + 30 * DAY,
    startDate: NOW - 335 * DAY,
    cancelAtPeriodEnd: false,
    status: "active",
    ...over,
  };
}

describe("reminderDue (G38 — ACL s48E preparation)", () => {
  it("annual: due ~30 days before renewal, once per renewal", () => {
    const due = reminderDue(charge({}), [], NOW);
    expect(due).toEqual({ kind: "annual_renewal", key: `renewal_reminder_${NOW + 30 * DAY}` });
    expect(reminderDue(charge({}), [{ event: due!.key }], NOW)).toBeNull();
    expect(reminderDue(charge({ periodEnd: NOW + 45 * DAY }), [], NOW)).toBeNull();
    expect(reminderDue(charge({ periodEnd: NOW + 10 * DAY }), [], NOW)).toBeNull();
  });

  it("monthly: due every 182 days since start or the last periodic reminder", () => {
    const m = charge({ interval: "month", amountCents: 14_900, startDate: NOW - 200 * DAY });
    expect(reminderDue(m, [], NOW)?.kind).toBe("periodic");
    const recent = [{ event: "subscription_periodic_reminder", at: new Date((NOW - 20 * DAY) * 1000).toISOString() }];
    expect(reminderDue(m, recent, NOW)).toBeNull();
    expect(reminderDue(charge({ interval: "month", startDate: NOW - 100 * DAY }), [], NOW)).toBeNull();
  });

  it("never reminds a cancelling, trialing or unknown subscription", () => {
    expect(reminderDue(charge({ cancelAtPeriodEnd: true }), [], NOW)).toBeNull();
    expect(reminderDue(charge({ status: "trialing" }), [], NOW)).toBeNull();
    expect(reminderDue(null, [], NOW)).toBeNull();
  });
});

describe("renderSubscriptionReminder", () => {
  it("annual: names plan, date, exact amount, online cancellation, no reason, refund link", () => {
    const { subject, html } = renderSubscriptionReminder({ kind: "annual_renewal", name: "Eva <x>", planName: "Firm", charge: charge({}) });
    expect(subject).toMatch(/^Your BlockID Firm plan renews on .+ for A\$1490 \(inc\. GST\)$/);
    expect(html).toContain("renews automatically on");
    expect(html).toContain("cancel online any time before");
    expect(html).toContain("no reason needed and no notice period");
    expect(html).toContain("https://blockid.au/workspace/billing");
    expect(html).toContain("legal/terms#refunds");
    expect(html).toContain("Eva &lt;x&gt;");
  });

  it("periodic: says it is a regular reminder of an ongoing monthly subscription", () => {
    const { subject, html } = renderSubscriptionReminder({ kind: "periodic", name: "Eva", planName: "Scout", charge: charge({ interval: "month", amountCents: 7_900 }) });
    expect(subject).toBe("Reminder: your BlockID Scout subscription renews every month");
    expect(html).toContain("renews automatically every month for A$79 (inc. GST)");
  });
});
