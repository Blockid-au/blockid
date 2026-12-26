import { OG_IMAGE } from "@/lib/seo/page-meta";
import type { Metadata } from "next";
import { NavV2 } from "@/components/landing/nav-v2";
import { Footer } from "@/components/marketing/footer";
import { ApiDocs } from "./api-docs";

const TITLE = "API Docs — BlockID Developer Platform";
const DESCRIPTION =
  "Integrate startup intelligence into your workflow with the BlockID API. SVI analysis, investor-ready scoring, and term sheet analysis endpoints.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "BlockID API",
    "startup API australia",
    "SVI API",
    "investor ready score API",
    "startup intelligence API",
    "term sheet analysis API",
  ],
  openGraph: {
    images: [OG_IMAGE],
    title: TITLE,
    description: DESCRIPTION,
    type: "website",
    url: "https://blockid.au/developers",
    siteName: "BlockID",
    locale: "en_AU",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
  alternates: {
    canonical: "https://blockid.au/developers",
  },
};

export default function DevelopersPage() {
  return (
    <>
      <NavV2 />
      <main id="main" className="flex-1 pt-10 md:pt-16 pb-24">
        <ApiDocs />
      </main>
      <Footer />
    </>
  );
}
