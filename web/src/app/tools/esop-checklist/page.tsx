import { OG_IMAGE } from "@/lib/seo/page-meta";
import type { Metadata } from "next";
import { EsopChecklistClient } from "./esop-checklist-client";
import { NavV2 } from "@/components/landing/nav-v2";
import { Footer } from "@/components/marketing/footer";
import { PageTracker } from "@/components/analytics/page-tracker";

const TITLE = "ESOP legal checklist for Australian startups 2026";
const DESCRIPTION = "Free interactive ESOP legal checklist for AU founders — pre-implementation, plan documentation, ESS tax rules, ASIC compliance, employee communication and more.";
const CANONICAL = "https://blockid.au/tools/esop-checklist";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "esop australia startup",
    "employee share option plan australia",
    "esop legal checklist",
    "ess part 7a",
    "startup equity australia 2026",
    "option pool australian startups",
    "esop vesting schedule australia",
    "antler esop requirements",
    "asic esop compliance",
    "esop tax compliance australia",
  ],
  openGraph: {
    images: [OG_IMAGE],
    title: TITLE,
    description: DESCRIPTION,
    type: "website",
    url: CANONICAL,
  },
  alternates: { canonical: CANONICAL },
};

export default function EsopChecklistPage() {
  return (
    <>
      <PageTracker page="esop-checklist" />
      <NavV2 />
      <main className="min-h-screen bg-gradient-to-b from-surface-50 to-white">
        <EsopChecklistClient />
      </main>
      <Footer />
    </>
  );
}
