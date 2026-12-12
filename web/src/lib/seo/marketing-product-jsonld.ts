// The `Product` JSON-LD the (marketing) layout emits on every marketing page
// (B2 Task 8). G37 (D33): with `platform_config.payg_enabled` on, the offer
// is ONE `Offer` — the Full Business Report at the PaygView Full display
// price (A$9.99); with the flag off the block is exactly the pre-v5 single
// `Offer`. Pure — the layout reads the view.

import { LEGACY_REPORT_CENTS, type PaygView } from "@/lib/pricing/payg-copy";

const SITE_URL = "https://blockid.au";

/** "19.00" — schema.org price text. */
function priceText(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function marketingProductJsonLd(view: PaygView): Record<string, unknown> {
  const base = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Trusted Business Report — Startup Value Index by BlockID",
    // 2026-09-09: this described the guest report as an "Investor Trust
    // Report" containing a "cap-table snapshot". The Trusted Business Report
    // is the guest SKU (re-priced from A$5.50 on 2026-09-10), and a guest
    // checkout has no account and therefore no cap table to snapshot.
    // Structured data is what Google reads, so a stale claim here outlives
    // the page copy that carried it. This lists what the report contains.
    description:
      "The full Trusted Business Report for Australian founders, from a pitch deck or a website URL. Startup Value Index score across 8 dimensions, an AUD valuation range with the methods behind it, a prioritised action list and a 90-day plan — emailed as a PDF, no account required.",
    brand: { "@type": "Brand", name: "BlockID.au" },
    url: `${SITE_URL}/one-click-report`,
    image: `${SITE_URL}/opengraph-image`,
  };

  if (!view.enabled) {
    return {
      ...base,
      offers: {
        "@type": "Offer",
        price: priceText(LEGACY_REPORT_CENTS),
        priceCurrency: "AUD",
        availability: "https://schema.org/InStock",
        url: `${SITE_URL}/one-click-report`,
        priceValidUntil: "2027-12-31",
      },
    };
  }

  // G37 D33 (founder 12/12/2026): one public offer — the Full Business
  // Report, one-off, at the view's Full display price (A$9.99 at launch).
  return {
    ...base,
    name: "Full Business Report — Startup Value Index by BlockID",
    description:
      "The Full Business Report on an Australian startup, from a typed description, a pitch deck or a website URL: all 16 sections — the 8 SVI dimensions scored and explained, a risk matrix, a valuation in AUD as at the day you read it, a competitor comparison, KPI targets and a 90-day plan — on the web and e-mailed as a PDF, usually in about 5 minutes. AUD, GST-inclusive, one-off.",
    offers: {
      "@type": "Offer",
      price: priceText(view.fullCents),
      priceCurrency: "AUD",
      availability: "https://schema.org/InStock",
      url: `${SITE_URL}/analyze?tier=paid`,
      priceValidUntil: "2027-12-31",
    },
  };
}
