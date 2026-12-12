// G35 Pricing v5 P3 — the review-before-pay offer (plan §6.4.1 / D28 / D29).

import { describe, expect, it } from "vitest";
import {
  PAYG_BILLING_NOTE,
  VERIFIED_FULL_MESSAGE,
  buildPaygOffer,
  highestOwnedOrder,
  paygDeliveryText,
  paygTierLabel,
  priceLabelCents,
  resolveUpgradeSource,
  verifiedCapacityLeft,
} from "./payg-offer";
import { PAYG_CONFIG_DEFAULTS } from "./v5-payg";

const ON = { ...PAYG_CONFIG_DEFAULTS, payg_enabled: true };

describe("buildPaygOffer", () => {
  it("flag off → { enabled: false } (the A$3 surfaces render unchanged)", () => {
    expect(buildPaygOffer({ config: PAYG_CONFIG_DEFAULTS, orders: [], openVerifiedCount: 0 })).toEqual({ enabled: false });
    expect(buildPaygOffer({ config: null, orders: [], openVerifiedCount: 0 })).toEqual({ enabled: false });
  });

  it("G37 D33: flag on → ONE public tier, Full A$9.99, 10 credits, ~5 minutes; no Snapshot, no upgrades", () => {
    const offer = buildPaygOffer({ config: ON, orders: [], openVerifiedCount: 0 });
    if (!offer.enabled) throw new Error("expected enabled");
    expect(offer.billingNote).toBe(PAYG_BILLING_NOTE);
    expect(offer.billingNote).toBe("One-off, inc. GST.");
    expect(offer.tiers.map((t) => [t.tier, t.sku, t.amountCents, t.priceLabel, t.creditCost])).toEqual([
      ["full", "report_full", 999, "A$9.99", 10],
    ]);
    expect(offer.tiers[0].delivery).toBe("About 5 minutes, at most 10");
    expect(offer.tiers.every((t) => t.available && t.included.length >= 4)).toBe(true);
    expect(offer.upgrades).toEqual([]);
    expect(offer.owned).toBeNull();
  });

  it("display prices come from platform_config (charged amount stays the Stripe Price)", () => {
    const offer = buildPaygOffer({ config: { ...ON, payg_full_cents: 5500 }, orders: [], openVerifiedCount: 0 });
    if (!offer.enabled) throw new Error("expected enabled");
    expect(offer.tiers[0]).toMatchObject({ tier: "full", amountCents: 5500, priceLabel: "A$55" });
  });

  it("Verified is listed only while payg_verified_max_open > 0 (D29 capacity on top)", () => {
    const open = buildPaygOffer({ config: { ...ON, payg_verified_max_open: 5, verified_sla_business_days: 3 }, orders: [], openVerifiedCount: 0 });
    if (!open.enabled) throw new Error("expected enabled");
    expect(open.tiers.map((t) => t.tier)).toEqual(["full", "verified"]);
    expect(open.tiers[1]).toMatchObject({ available: true, delivery: "Within 3 business days (team review)" });
    const busy = buildPaygOffer({ config: { ...ON, payg_verified_max_open: 5 }, orders: [], openVerifiedCount: 5 });
    if (!busy.enabled) throw new Error("expected enabled");
    expect(busy.tiers[1]).toMatchObject({ available: false, unavailableReason: VERIFIED_FULL_MESSAGE });
    const zero = buildPaygOffer({ config: { ...ON, payg_verified_max_open: 0 }, orders: [], openVerifiedCount: 0 });
    if (!zero.enabled) throw new Error("expected enabled");
    expect(zero.tiers.map((t) => t.tier)).toEqual(["full"]);
    expect(verifiedCapacityLeft({ payg_verified_max_open: 5 }, 4)).toBe(true);
    expect(verifiedCapacityLeft({ payg_verified_max_open: 5 }, Number.POSITIVE_INFINITY)).toBe(false);
    expect(verifiedCapacityLeft(ON, 0)).toBe(false); // default cap 0
  });

  it("G37 D33: no upgrade is offered, even to a delivered Snapshot or Full owner", () => {
    const offer = buildPaygOffer({
      config: { ...ON, payg_verified_max_open: 5 },
      orders: [{ id: "snap-1", status: "READY", product_sku: "report_snapshot" }, { id: "a3", status: "READY", product_sku: "sku_trust_report_5aud" }],
      openVerifiedCount: 0,
    });
    if (!offer.enabled) throw new Error("expected enabled");
    expect(offer.upgrades).toEqual([]);
    expect(offer.owned).toEqual({ orderId: "a3", tier: "full", status: "READY" });
  });
});

describe("resolveUpgradeSource (server truth for the checkout)", () => {
  it("codes: no path / not owned / already higher / in progress / ok", () => {
    expect(resolveUpgradeSource([], "verified")).toMatchObject({ ok: false, code: "no_upgrade_path" });
    expect(resolveUpgradeSource([], "snapshot")).toMatchObject({ ok: false, code: "not_owned" });
    expect(resolveUpgradeSource([{ id: "x", status: "REFUNDED", product_sku: "report_snapshot" }], "snapshot")).toMatchObject({ ok: false, code: "not_owned" });
    expect(resolveUpgradeSource([{ id: "f", status: "READY", product_sku: "report_full" }], "snapshot")).toMatchObject({ ok: false, code: "already_higher" });
    expect(resolveUpgradeSource([{ id: "s", status: "PAID", product_sku: "report_snapshot" }], "snapshot")).toMatchObject({ ok: false, code: "in_progress" });
    expect(resolveUpgradeSource([{ id: "s", status: "SHARED", product_sku: "report_snapshot" }], "snapshot")).toEqual({ ok: true, orderId: "s", sku: "upgrade_snapshot_full", to: "full" });
  });

  it("Funding / unknown SKUs never count as an owned report", () => {
    expect(highestOwnedOrder([{ id: "m", status: "READY", product_sku: "report_funding" }, { id: "z", status: "READY", product_sku: "bogus" }])).toBeNull();
  });
});

describe("labels", () => {
  it("tier label, delivery and price formatting", () => {
    expect(paygTierLabel("verified")).toBe("Verified report");
    expect(paygDeliveryText("verified", 1)).toBe("Within 1 business day (team review)");
    expect(paygDeliveryText("verified", 0)).toBe("Within 2 business days (team review)");
    expect(paygDeliveryText("full", 2)).toBe("About 5 minutes, at most 10");
    expect(priceLabelCents(1900)).toBe("A$19");
    expect(priceLabelCents(1950)).toBe("A$19.50");
  });
});
