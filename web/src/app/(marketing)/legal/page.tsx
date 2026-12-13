/**
 * /legal — index of BlockID.au legal documents.
 *
 * The workspace footer and other surfaces link to a bare `/legal` path. The
 * individual documents already live under `/legal/[doc]` (terms, privacy,
 * disclaimers) and `/legal/acceptable-use`. This page lists them so the link
 * never 404s and lets crawlers discover the full set.
 */

import type { Metadata } from "next";
import { LEGAL_ENTITY, statutoryLine } from "@/lib/site/legal-entity";
import { pageMetadata } from "@/lib/seo/page-meta";
import { Bot, FileText, Lock, ScrollText, ShieldAlert, Users, type LucideIcon } from "lucide-react";
import { MarketingShell } from "@/components/marketing/marketing-shell";
import { CtaBand, FeatureGrid, PageHero, Section } from "@/components/marketing/template";

export const metadata: Metadata = pageMetadata({
  title: "Legal — terms, privacy and disclaimers",
  description: "BlockID.au legal documents — Terms of Service, Privacy Policy, AI Transparency Statement, Acceptable Use Policy, and canonical disclaimers.",
  path: "/legal",
});

interface LegalDoc {
  href: string;
  title: string;
  body: string;
}

const DOCS: LegalDoc[] = [
  {
    href: "/legal/terms",
    title: "Terms of Service",
    body: `${LEGAL_ENTITY.operator} Terms of Service governing use of the BlockID.au platform.`,
  },
  {
    href: "/legal/privacy",
    title: "Privacy Policy",
    body: `How ${LEGAL_ENTITY.operator} collects, holds, uses, and discloses personal information under the Privacy Act 1988 (Cth).`,
  },
  {
    href: "/legal/ai",
    title: "AI Transparency Statement",
    body: "What the AI on BlockID does and does not do, how a person can review any result, the checks we run, and the Australian law and guidance we follow.",
  },
  {
    href: "/legal/acceptable-use",
    title: "Acceptable Use Policy",
    body: "Rules that apply to every user of BlockID.au, including reseller admins in sandbox workspaces.",
  },
  {
    href: "/legal/disclaimers",
    title: "Legal disclaimers",
    body: "Canonical disclaimers surfaced across BlockID.au — advice, wholesale, equity offer, share issuance, trial, and more.",
  },
  {
    href: "/legal/mentor-access-policy",
    title: "Mentor Access Policy",
    body: "What mentors see when a founder shares access, how long consent lasts, and how founders revoke access at any time.",
  },
];

const DOC_ICONS: Record<string, LucideIcon> = {
  "/legal/terms": ScrollText,
  "/legal/privacy": Lock,
  "/legal/acceptable-use": ShieldAlert,
  "/legal/disclaimers": FileText,
  "/legal/ai": Bot,
  "/legal/mentor-access-policy": Users,
};

export default function LegalIndexPage() {
  return (
    <MarketingShell>
      <PageHero
        eyebrow="Legal"
        title="Legal documents"
        sub={`The authoritative ${LEGAL_ENTITY.operator} policies that govern how BlockID.au is used.`}
        align="start"
      />

      <Section id="documents" ariaLabel="Legal documents" tone="sunken">
        <FeatureGrid
          columns={2}
          ariaLabel="Legal documents"
          items={DOCS.map((d) => ({ icon: DOC_ICONS[d.href] ?? FileText, title: d.title, body: d.body, href: d.href, cta: "Read" }))}
        />
      </Section>

      <CtaBand
        title="Questions about our legal position?"
        sub={`${statutoryLine()}.`}
        primary={{ href: "/contact?topic=legal", label: "Contact legal", ctaId: "legal_final_contact" }}
        secondary={{ href: "/legal/acceptable-use", label: "Acceptable use" }}
      />
    </MarketingShell>
  );
}
