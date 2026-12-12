// G35 Pricing v5 P3 — review-before-pay UI (tier picker, gate, unlock rail).
//
// Pins: the tier shows name, included bullets, price, "One-off, inc. GST.";
// the Pay button names the price; G37 D33 — Full A$9.99 is the only public
// tier, no upgrades, Verified only while its queue is open; flag off → the A$3
// gate / rail render exactly as before.

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buildPaygOffer, type PaygOfferEnabled } from "@/lib/pricing/payg-offer";
import { PAYG_CONFIG_DEFAULTS } from "@/lib/pricing/v5-payg";
import { PaygTierPicker, checkoutBodyFor, defaultChoiceIndex, paygChoices } from "./payg-tier-picker";
import { ReportPaywallGate } from "./ReportPaywallGate";
import { TbrUnlockRail, tbrUnlockHeadline, tbrUnlockPaygFromOffer } from "@/components/tbr/v2/unlock-rail";
import { reportOrderPath } from "@/lib/paywall/report-delivery";

const ON = { ...PAYG_CONFIG_DEFAULTS, payg_enabled: true };
const BIZ = "11111111-2222-4333-8444-555555555555";

function offer(orders: Array<Record<string, unknown>> = [], openVerified = 0, verifiedMaxOpen = 0): PaygOfferEnabled {
  const o = buildPaygOffer({ config: { ...ON, payg_verified_max_open: verifiedMaxOpen }, orders, openVerifiedCount: openVerified });
  if (!o.enabled) throw new Error("expected enabled");
  return o;
}

const QUOTE = { credits: 200, estimatedWords: 6000, model: "sonnet" as const, depth: "standard" as const, sections: 10 };

describe("paygChoices / defaultChoiceIndex / checkoutBodyFor", () => {
  it("G37 D33: no ownership → Full only (Verified hidden while the queue is closed), pre-selected", () => {
    const choices = paygChoices(offer());
    expect(choices.map((c) => c.offer.sku)).toEqual(["report_full"]);
    expect(choices[0].offer).toMatchObject({ priceLabel: "A$9.99" });
    expect(choices[defaultChoiceIndex(choices)].offer.sku).toBe("report_full");
  });

  it("G37 D33: a Snapshot owner is offered no upgrade — Full stays the only choice", () => {
    const choices = paygChoices(offer([{ id: "s1", status: "READY", product_sku: "report_snapshot" }]));
    expect(choices.every((c) => c.kind === "tier")).toBe(true);
    expect(choices.map((c) => c.offer.sku)).toEqual(["report_full"]);
  });

  it("Verified joins the list only while payg_verified_max_open > 0", () => {
    const choices = paygChoices(offer([], 0, 5));
    expect(choices.map((c) => c.offer.sku)).toEqual(["report_full", "report_verified"]);
    expect(choices[defaultChoiceIndex(choices)].offer.sku).toBe("report_full");
  });

  it("onlyTiers narrows the list (evaluator offers Full only)", () => {
    expect(paygChoices(offer([], 0, 5), ["full"]).map((c) => c.offer.sku)).toEqual(["report_full"]);
  });

  it("the request body names the tier — never a price", () => {
    const [full] = paygChoices(offer());
    expect(checkoutBodyFor(full, BIZ, "g4")).toEqual({ businessId: BIZ, firstTouch: "g4", tier: "full" });
  });
});

describe("<PaygTierPicker>", () => {
  it("renders name, price, one-off GST note and included bullets for Full, and an explicit Pay button", () => {
    const html = renderToStaticMarkup(<PaygTierPicker offer={offer()} businessId={BIZ} surface="test" creditBalance={0} />);
    for (const s of ["Full report", "A$9.99", "One-off, inc. GST."]) {
      expect(html).toContain(s);
    }
    expect(html).not.toMatch(/Snapshot report|Verified report|A\$19|A\$49|A\$149/);
    expect(html).toContain('data-testid="payg-pay"');
    expect(html).toContain("Confirm &amp; Pay A$9.99");
    // Full has a credits price; the balance is too low → the credits button is disabled.
    expect(html).toContain("Use 10 credits");
    expect(html).toMatch(/data-testid="payg-redeem"[^>]*disabled|disabled=""[^>]*data-testid="payg-redeem"/);
  });

  it("shows Verified as unavailable with the reason when its review queue is full", () => {
    const html = renderToStaticMarkup(<PaygTierPicker offer={offer([], 5, 5)} businessId={BIZ} surface="test" />);
    expect(html).toContain("Verified report");
    expect(html).toContain("fully booked");
  });

  it("evaluator deal flow: card only (no credits button), Pay button still explicit", () => {
    const html = renderToStaticMarkup(<PaygTierPicker offer={offer()} businessId={BIZ} surface="evaluator_dealflow" creditBalance={500} evaluationId="e-1" allowCredits={false} />);
    expect(html).toContain("Confirm &amp; Pay A$9.99");
    expect(html).not.toContain('data-testid="payg-redeem"');
    expect(html).not.toContain("credits instead of a card");
  });
});

describe("checkoutBodyFor — evaluator", () => {
  it("adds evaluationId so the server authorises the evaluator by the evaluations row", () => {
    const [full] = paygChoices(offer());
    expect(checkoutBodyFor(full, BIZ, undefined, "e-1")).toEqual({ businessId: BIZ, evaluationId: "e-1", tier: "full" });
    expect(checkoutBodyFor(full, BIZ)).not.toHaveProperty("evaluationId");
  });
});

describe("<ReportPaywallGate> — flag on vs off", () => {
  it("flag off (payg absent / disabled) → the A$3 confirm dialog, unchanged", () => {
    const html = renderToStaticMarkup(
      <ReportPaywallGate businessId={BIZ} quote={QUOTE} creditBalance={0} hasSubscription={false} open onClose={() => {}} payg={{ enabled: false }} />,
    );
    expect(html).toContain("Generate this Trusted Business Report");
    expect(html).toContain("Confirm &amp; Pay A$3");
    expect(html).not.toContain("payg-tier-picker");
  });

  it("flag on (G37 Full only) → 'Review your report' with the picker; several tiers → 'Choose your report'", () => {
    const many = renderToStaticMarkup(
      <ReportPaywallGate businessId={BIZ} quote={QUOTE} creditBalance={0} hasSubscription={false} open onClose={() => {}} payg={offer([], 0, 5)} />,
    );
    expect(many).toContain("Choose your report");
    const html = renderToStaticMarkup(
      <ReportPaywallGate businessId={BIZ} quote={QUOTE} creditBalance={0} hasSubscription={false} open onClose={() => {}} payg={offer()} />,
    );
    expect(html).toContain('data-payg="on"');
    expect(html).toContain("Review your report");
    expect(html).not.toContain("Every tier");
    expect(html).toContain('data-testid="payg-tier-picker"');
    expect(html).not.toContain("Confirm &amp; Pay A$3");
  });
});

describe("<TbrUnlockRail> — Pricing v5 (G37 Full only)", () => {
  it("tbrUnlockPaygFromOffer: null when off; Full price and no upgrade when on (even for a Snapshot owner)", () => {
    expect(tbrUnlockPaygFromOffer({ enabled: false })).toBeNull();
    expect(tbrUnlockPaygFromOffer(offer())).toEqual({ fromPriceLabel: "A$9.99", upgrade: null, snapshotOrderId: null });
    expect(tbrUnlockPaygFromOffer(offer([{ id: "s1", status: "READY", product_sku: "report_snapshot" }]), "s1")).toEqual({
      fromPriceLabel: "A$9.99",
      upgrade: null,
      snapshotOrderId: "s1",
    });
  });

  it("buy mode with payg → Full Business Report headline and 'Review and pay'", () => {
    const payg = tbrUnlockPaygFromOffer(offer());
    const html = renderToStaticMarkup(<TbrUnlockRail mode="buy" chapterCount={8} payg={payg} />);
    expect(html).toContain('data-tbr-payg="on"');
    expect(html).toContain(tbrUnlockHeadline("buy", "en", "ready", payg));
    expect(html).toContain("Get the Full Business Report — A$9.99, one-off");
    expect(html).toContain("Review and pay");
    expect(html).not.toMatch(/Snapshot, Full or Verified|A\$3\b/);
  });

  it("a Snapshot owner keeps a link to the Snapshot they own, no move-up offer", () => {
    const payg = tbrUnlockPaygFromOffer(offer([{ id: "s1", status: "READY", product_sku: "report_snapshot" }]), "s1");
    const html = renderToStaticMarkup(<TbrUnlockRail mode="buy" chapterCount={8} payg={payg} />);
    expect(html).not.toContain("Move up to Full");
    expect(html).toContain(`href="${reportOrderPath("s1")}"`);
  });

  it("no payg → today's A$3 rail", () => {
    const html = renderToStaticMarkup(<TbrUnlockRail mode="buy" chapterCount={8} />);
    expect(html).toContain(tbrUnlockHeadline("buy"));
    expect(html).toContain("A$3");
    expect(html).not.toContain("data-tbr-payg");
  });
});
