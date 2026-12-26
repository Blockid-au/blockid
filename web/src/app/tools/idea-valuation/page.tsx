import { OG_IMAGE } from "@/lib/seo/page-meta";
import type { Metadata } from "next";
import { Suspense } from "react";
import { NavV2 } from "@/components/landing/nav-v2";
import { Footer } from "@/components/marketing/footer";
import { PageTracker } from "@/components/analytics/page-tracker";
import { IdeaValuationTool } from "./idea-valuation-tool";

const TITLE = "Idea valuation — free startup calculator";
const DESCRIPTION = "Estimate your Australian startup's pre-money valuation at the idea stage. Berkus + Scorecard methods, AUD-native, completely free. Built for AU founders.";

const FAQ_ITEMS: ReadonlyArray<{ title: string; body: string }> = [
  {
    title: "How is the number calculated?",
    body: "Five Berkus pillars — sound idea, prototype, team, strategic relationships, product rollout — each capped at AUD $500k. We then apply a 0.5x – 1.5x Scorecard multiplier from market size, moat and competition density.",
  },
  {
    title: "Why so wide a band?",
    body: "Idea-stage valuations aren't calculated, they're negotiated. The ±35% band is honest: until you have paying customers and a first lead investor, your number is a story, not a spreadsheet.",
  },
  {
    title: "How does my valuation compare?",
    body: "See how AU peers are valued at the same stage. Our free Benchmarks page shows MRR, ARR, burn rate and SVI score percentiles for 2,700+ Australian startups by stage.",
  },
];

const FAQ_SCHEMA = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ_ITEMS.map((f) => ({
    "@type": "Question",
    name: f.title,
    acceptedAnswer: { "@type": "Answer", text: f.body },
  })),
};

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "idea stage valuation calculator",
    "pre-incorporation valuation australia",
    "berkus method calculator",
    "scorecard method valuation",
    "startup pre-money calculator australia",
  ],
  openGraph: {
    images: [OG_IMAGE],
    title: TITLE,
    description: DESCRIPTION,
    type: "website",
    url: "https://blockid.au/tools/idea-valuation",
    siteName: "BlockID",
    locale: "en_AU",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: {
    canonical: "https://blockid.au/tools/idea-valuation",
  },
};

export default function IdeaValuationPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(FAQ_SCHEMA) }}
      />
      <PageTracker page="tools/idea-valuation" tool="idea-valuation" />
      <NavV2 />
      <main id="main" className="flex-1 pt-10 md:pt-16 pb-24">
        <div className="mx-auto max-w-6xl px-6">
          <header className="max-w-3xl">
            <p className="text-xs uppercase tracking-[0.2em] text-gold-600 font-medium">
              Free tool · No login · AU-tuned
            </p>
            <h1 className="mt-3 text-4xl md:text-5xl font-semibold tracking-tight text-ink-800">
              Know your pre-money valuation in 60 seconds — before you talk to investors
            </h1>
            <p className="mt-4 text-base md:text-lg leading-relaxed text-ink-600">
              Idea-stage founders guess a number and lose leverage in the first
              meeting. Get your defensible range first — hybrid Berkus + Scorecard
              method, tuned for the Australian seed market.
            </p>
          </header>
          <div className="mt-10">
            <Suspense fallback={null}>
              <IdeaValuationTool />
            </Suspense>
          </div>
          <section className="mt-16 grid md:grid-cols-3 gap-6">
            {FAQ_ITEMS.map((b) => (
              <article
                key={b.title}
                className="rounded-2xl border border-surface-200 bg-white p-6 shadow-sm"
              >
                <h2 className="text-base font-semibold text-ink-800">
                  {b.title}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-ink-600">
                  {b.body}
                </p>
              </article>
            ))}
          </section>
        </div>
      </main>
      <Footer />
    </>
  );
}
