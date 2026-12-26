import { OG_IMAGE } from "@/lib/seo/page-meta";
import type { Metadata } from "next";
import { NavV2 } from "@/components/landing/nav-v2";
import { Footer } from "@/components/marketing/footer";
import { RndTaxCalculator } from "./rnd-tax-calculator";

const TITLE = "R&D Tax Incentive calculator — free tool";
const DESCRIPTION = "Calculate your estimated R&D Tax Incentive benefit for Australian startups. 43.5% refundable offset for small businesses, 38.5% for larger companies. Free.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "R&D tax incentive calculator australia",
    "research development tax offset",
    "43.5 percent tax offset",
    "R&D tax refund calculator",
    "startup R&D tax benefit australia",
    "ATO R&D tax incentive",
  ],
  openGraph: {
    images: [OG_IMAGE],
    title: TITLE,
    description: DESCRIPTION,
    type: "website",
    url: "https://blockid.au/tools/rnd-tax",
    siteName: "BlockID",
    locale: "en_AU",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: {
    canonical: "https://blockid.au/tools/rnd-tax",
  },
};

export default function RndTaxPage() {
  return (
    <>
      <NavV2 />
      <main id="main" className="flex-1 pt-10 md:pt-16 pb-24">
        <div className="mx-auto max-w-3xl px-6">
          <header className="max-w-3xl">
            <p className="text-xs uppercase tracking-[0.2em] text-gold-600 font-medium">
              Free tool · No login · AU compliance
            </p>
            <h1 className="mt-3 text-4xl md:text-5xl font-semibold tracking-tight text-ink-800">
              Claim your 43.5% R&D refund — know your cash impact first
            </h1>
            <p className="mt-4 text-base md:text-lg leading-relaxed text-ink-600">
              AU founders leave R&D refunds unclaimed or under-scoped. Get your
              defensible AUD figure before lodging — enter your turnover and R&D
              spend to see your estimated tax offset, net benefit, and potential
              runway impact.
            </p>
          </header>
          <div className="mt-10">
            <RndTaxCalculator />
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
