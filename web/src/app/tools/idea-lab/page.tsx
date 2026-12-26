import { OG_IMAGE } from "@/lib/seo/page-meta";
import type { Metadata } from "next";
import { NavV2 } from "@/components/landing/nav-v2";
import { Footer } from "@/components/marketing/footer";
import { IdeaLabTool } from "./idea-lab-tool";

const TITLE = "AI Idea Lab — startup angles for AU founders";
const DESCRIPTION = "Pick a sector, describe a broad problem area, and generate 10 concrete startup angles, 5 non-obvious opportunities and 3 real Australian competitors. Free to try.";
const CANONICAL = "https://blockid.au/tools/idea-lab";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "startup idea generator",
    "startup ideas australia",
    "sector startup angles",
    "AI idea lab",
    "founder brainstorm tool",
    "australian startup opportunities",
    "startup competitor research",
  ],
  openGraph: {
    images: [OG_IMAGE],
    title: TITLE,
    description: DESCRIPTION,
    type: "website",
    url: CANONICAL,
    siteName: "BlockID",
    locale: "en_AU",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: {
    canonical: CANONICAL,
  },
};

export default function IdeaLabPage() {
  return (
    <>
      <NavV2 />
      <main id="main" className="flex-1 pt-10 md:pt-16 pb-24">
        <div className="mx-auto max-w-5xl px-6">
          <header className="max-w-3xl">
            <p className="text-xs uppercase tracking-[0.2em] text-gold-600 font-medium">
              R&amp;D · Founder tool · Sector-aware
            </p>
            <h1 className="mt-3 text-4xl md:text-5xl font-semibold tracking-tight text-ink-800">
              Generate 10 fundable startup angles in your sector — benchmarked against AU comps
            </h1>
            <p className="mt-4 text-base md:text-lg leading-relaxed text-ink-600">
              Blank-page paralysis kills more startups than bad ideas. Move from
              vague theme to fundable brief in minutes — pick a sector, get 10
              concrete angles, 5 non-obvious opportunities and 3 real Australian
              competitors, then send any idea straight into the Startup Value
              Index to score it.
            </p>
          </header>

          <section className="mt-10 rounded-2xl border border-surface-200 bg-white p-6 md:p-10 shadow-sm">
            <IdeaLabTool />
          </section>

          <p className="mt-6 text-[11px] leading-relaxed text-ink-500">
            Ideas provided for exploration only. Not investment advice.
          </p>
        </div>
      </main>
      <Footer />
    </>
  );
}
