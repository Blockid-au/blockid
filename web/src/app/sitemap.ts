import { isPrivateDiscoveryPath, recordedModifiedAt } from "@/lib/seo/route-index-policy";
import { allChapterSlugs } from "@/lib/guide/startup-journey";
import type { MetadataRoute } from "next";
import { getAllArticles, invalidateCache } from "@/lib/insights";
import { listPublicSlugsForSitemap } from "@/lib/business-id/list-public-slugs";
import { getPublicListings } from "@/lib/listings/listings-db";
import { listPublishedForSitemap } from "@/lib/publish/store";
import { listGrants, listPrograms } from "@/lib/funding/data";
import { AU_STATES, CAPITALS } from "@/lib/funding/seed-map";
import { capitalSlug, latestVerifiedAt } from "@/lib/funding/directory";
import { grantsStatePath } from "@/lib/funding/seo";
import { isHiddenRoute } from "@/lib/features/hidden";

export const dynamic = "force-dynamic";

const SITE_URL = "https://blockid.au";
const CALIBRATION_LANGUAGES = {
  en: `${SITE_URL}/methodology/calibration`,
  vi: `${SITE_URL}/vi/methodology/calibration`,
  "x-default": `${SITE_URL}/methodology/calibration`,
};

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  invalidateCache(); // ensure fresh read from disk (content volume)


  // Master Upgrade Plan §11.1 + §14bis D3 — public Business ID profiles.
  // Only rows with public_index=true AND verification_level >= 2 make it
  // in; L1 self-declared is not sufficient for public discovery.
  const publicSlugs = await listPublicSlugsForSitemap();

  // P1 backlog (2026-08-23) — enumerate every graded startup listing so
  // Google discovers both /reports/{ticker} (public trust-report SEO surface)
  // and /listings/{ticker} (public directory row) without waiting for
  // internal links to be crawled.
  //
  // /listings/{ticker} no longer serves this data model — the slug namespace
  // there belongs to published analyses, and a live ticker redirects to
  // /reports/{ticker}. Only the surviving surface is enumerated.
  const publicListings = await getPublicListings({ limit: 200 });
  const listingEntries: MetadataRoute.Sitemap = publicListings.map((l) => ({
    url: `${SITE_URL}/reports/${encodeURIComponent(l.ticker)}`,
    lastModified: recordedModifiedAt(l.updated_at ?? l.listed_at),
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }));

  // Published company profiles (migration 0128). This list is derived from
  // v_published_analysis, which requires analyses.public_visible = true — so
  // the moment a founder unpublishes, their URL leaves the sitemap on the
  // next fetch. De-indexing needs both halves: the page 404s AND the sitemap
  // stops advertising it.
  const publishedProfiles = await listPublishedForSitemap();
  const publishedEntries: MetadataRoute.Sitemap = publishedProfiles.map((p) => ({
    url: `${SITE_URL}/listings/${p.slug}`,
    lastModified: recordedModifiedAt(p.updatedAt),
    changeFrequency: "weekly" as const,
    priority: 0.8,
  }));
  const businessIdEntries: MetadataRoute.Sitemap = publicSlugs.flatMap((entry) => {
    // L2 = 0.6 baseline, +0.1 per level up to L5 = 0.9
    const priority = Math.min(0.9, 0.6 + (entry.verificationLevel - 2) * 0.1);
    const enUrl = `${SITE_URL}/id/${entry.slug}`;
    const viUrl = `${SITE_URL}/vi/id/${entry.slug}`;
    const languages = {
      en: enUrl,
      vi: viUrl,
      "x-default": enUrl,
    };
    return [
      {
        url: enUrl,
        lastModified: entry.lastVerifiedAt,
        changeFrequency: "weekly" as const,
        priority,
        alternates: { languages },
      },
      // Sub-T4 — VI mirror only for L2+ profiles (same gate as EN); the
      // reader-language toggle is discoverable via hreflang on both sides.
      {
        url: viUrl,
        lastModified: entry.lastVerifiedAt,
        changeFrequency: "weekly" as const,
        priority,
        alternates: { languages },
      },
    ];
  });

  // T0241 (G11) — free funding directories: /funding/grants, one page per
  // grant, /funding/programs, one page per capital (9, static) and one per
  // program. Rows come from au_grants / au_programs; both helpers degrade to
  // [] when the tables are absent, so the static index URLs still ship.
  const [grants, programs] = await Promise.all([
    listGrants({ excludeNonMatching: true }),
    listPrograms(),
  ]);
  const verifiedDate = recordedModifiedAt;
  // S8-A: index + capital pages inherit the newest `last_verified_at` of the
  // rows they list, so a refresh-cron verification bumps the parent too;
  // the state-only grants views (`?state=NSW`) self-canonicalise and are
  // enumerated as "<state> startup grants" landing pages.
  const newest = (rows: ReadonlyArray<{ last_verified_at: string | null }>) => verifiedDate(latestVerifiedAt(rows));
  const fundingAlternates = {
    languages: {
      en: `${SITE_URL}/funding`,
      vi: `${SITE_URL}/vi/funding`,
      "x-default": `${SITE_URL}/funding`,
    },
  };
  const fundingEntries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/funding`, lastModified: newest([...grants, ...programs]), changeFrequency: "daily" as const, priority: 0.9, alternates: fundingAlternates },
    { url: `${SITE_URL}/vi/funding`, lastModified: newest([...grants, ...programs]), changeFrequency: "daily" as const, priority: 0.7, alternates: fundingAlternates },
    { url: `${SITE_URL}/funding/grants`, lastModified: newest(grants), changeFrequency: "daily" as const, priority: 0.8 },
    { url: `${SITE_URL}/funding/programs`, lastModified: newest(programs), changeFrequency: "daily" as const, priority: 0.8 },
    // S7-B — public sample of the A$3 report (static, built from the seeds).
    { url: `${SITE_URL}/funding/report/demo`, changeFrequency: "monthly" as const, priority: 0.6 },
    ...AU_STATES.filter((st) => grants.some((g) => g.state === st)).map((st) => ({
      url: `${SITE_URL}${grantsStatePath(st)}`,
      lastModified: newest(grants.filter((g) => g.state === st)),
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    ...CAPITALS.map((c) => ({
      url: `${SITE_URL}/funding/programs/${capitalSlug(c)}`,
      lastModified: newest(programs.filter((p) => p.capital === c)),
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    ...grants.map((g) => ({
      url: `${SITE_URL}/funding/grants/${encodeURIComponent(g.id)}`,
      lastModified: verifiedDate(g.last_verified_at),
      changeFrequency: "weekly" as const,
      priority: g.status === "open" ? 0.7 : 0.5,
    })),
    ...programs.map((p) => ({
      url: `${SITE_URL}/funding/programs/${capitalSlug(p.capital)}/${encodeURIComponent(p.id)}`,
      lastModified: verifiedDate(p.last_verified_at),
      changeFrequency: "weekly" as const,
      priority: p.status === "open" ? 0.6 : 0.4,
    })),
  ];

  // Dynamic insight articles — recent (last 30d) get weekly crawl + higher priority
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const insightEntries: MetadataRoute.Sitemap = getAllArticles().map((a) => {
    const isRecent = new Date(a.publishedAt) >= thirtyDaysAgo;
    const keywordBoost = a.keywords.length >= 4 ? 0.05 : 0;
    return {
      url: `${SITE_URL}/insights/${a.slug}`,
      lastModified: new Date(a.updatedAt ?? a.publishedAt),
      changeFrequency: isRecent ? ("weekly" as const) : ("monthly" as const),
      priority: isRecent ? Math.min(0.9, 0.8 + keywordBoost) : Math.min(0.8, 0.7 + keywordBoost),
    };
  });

  return [
    {
      url: `${SITE_URL}/`,
      changeFrequency: "weekly",
      priority: 1,
      alternates: {
        languages: {
          en: `${SITE_URL}/`,
          vi: `${SITE_URL}/vi`,
          "x-default": `${SITE_URL}/`,
        },
      },
    },
    // Vietnamese-Australian founder cohort (T-1400)
    {
      url: `${SITE_URL}/vi`,
      changeFrequency: "weekly",
      priority: 0.9,
      alternates: {
        languages: {
          en: `${SITE_URL}/`,
          vi: `${SITE_URL}/vi`,
          "x-default": `${SITE_URL}/`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/pricing`,
      changeFrequency: "weekly",
      priority: 0.8,
      alternates: {
        languages: {
          en: `${SITE_URL}/pricing`,
          vi: `${SITE_URL}/vi/pricing`,
          "x-default": `${SITE_URL}/pricing`,
        },
      },
    },
    // Release QA-1 #5 — /index, /index/*, /svi all 301 → /startup-index, the
    // one canonical Startup Value Index URL (the page declares the same
    // canonical). Only that URL is advertised to search engines.
    {
      url: `${SITE_URL}/startup-index`,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${SITE_URL}/demo`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    // Wave 25 Phase B — public sample TBR (anonymous preview of the 10-page
    // business report). High priority: this is a key sign-up funnel entry.
    {
      url: `${SITE_URL}/sample-business-report`,
      changeFrequency: "monthly",
      priority: 0.9,
    },
    {
      url: `${SITE_URL}/tools`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/benchmarks`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/guides/valuation-methods`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/dilution`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/safe-calculator`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/esop-checklist`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/financial-projections`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/idea-valuation`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/idea-clarify`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${SITE_URL}/tools/idea-lab`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    // B1 Task 1 & 4 — /one-click-report is the primary A$3 revenue product;
    // Google should crawl it daily and rank it as the highest-priority page.
    {
      url: `${SITE_URL}/one-click-report`,
      changeFrequency: "daily",
      priority: 1.0,
    },
    {
      url: `${SITE_URL}/tools/cap-table`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/equity-split`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/term-sheet`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/data-room`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/funding-plan`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/cofounder-match`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/asic`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/esic`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/tools/rnd-tax`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/pricing`,
      changeFrequency: "weekly",
      priority: 0.9,
      alternates: {
        languages: {
          en: `${SITE_URL}/pricing`,
          vi: `${SITE_URL}/vi/pricing`,
          "x-default": `${SITE_URL}/pricing`,
        },
      },
    },
    // G17 D4 (2026-09-19) — the intro page and the sample gallery that
    // re-home the depth the homepage used to carry.
    {
      url: `${SITE_URL}/product`,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${SITE_URL}/samples`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/solutions`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    // Workstream D2 (2026-09-07) — /features surfaces 8 previously
    // under-promised capabilities (cohort percentile, per-investor
    // tracked links, ATO tax invoice, dividend engine, 17 free tools,
    // 12-chapter guide, evidence completeness, LP anonymisation).
    {
      url: `${SITE_URL}/features`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/developers`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    // B1 Task 4 — legacy `/for/{founder,investor,accelerator}` entries removed.
    // Those URLs now emit a 301 (see next.config.ts) to `/solutions/*`, so we
    // don't advertise the source in the sitemap (avoids duplicate-content
    // signals and keeps Google's canonical clean). `/for/advisor` 301s to
    // `/solutions/advisor` since 2026-09-10 (T0274).
    // v3 persona landings under /solutions/* — Master Upgrade Plan §7.1
    // (Stage-3 sub-B3). Legacy /for/founder now 301s to /solutions/founder
    // via next.config.ts; we keep the sitemap entry to give Google a fresh
    // canonical target during transition.
    {
      url: `${SITE_URL}/solutions/founder`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/founder`,
          vi: `${SITE_URL}/vi/solutions/founder`,
          "x-default": `${SITE_URL}/solutions/founder`,
        },
      },
    },
    // Sub-T4 (§7.7) — VI mirror of the Founder persona page.
    {
      url: `${SITE_URL}/vi/solutions/founder`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/founder`,
          vi: `${SITE_URL}/vi/solutions/founder`,
          "x-default": `${SITE_URL}/solutions/founder`,
        },
      },
    },
    {
      url: `${SITE_URL}/solutions/vn-sme`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/vn-sme`,
          vi: `${SITE_URL}/vi/solutions/vn-sme`,
          "x-default": `${SITE_URL}/solutions/vn-sme`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/solutions/vn-sme`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/vn-sme`,
          vi: `${SITE_URL}/vi/solutions/vn-sme`,
          "x-default": `${SITE_URL}/solutions/vn-sme`,
        },
      },
    },
    {
      url: `${SITE_URL}/solutions/investor`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/investor`,
          vi: `${SITE_URL}/vi/solutions/investor`,
          "x-default": `${SITE_URL}/solutions/investor`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/solutions/investor`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/investor`,
          vi: `${SITE_URL}/vi/solutions/investor`,
          "x-default": `${SITE_URL}/solutions/investor`,
        },
      },
    },
    {
      url: `${SITE_URL}/solutions/accelerator`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/accelerator`,
          vi: `${SITE_URL}/vi/solutions/accelerator`,
          "x-default": `${SITE_URL}/solutions/accelerator`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/solutions/accelerator`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/accelerator`,
          vi: `${SITE_URL}/vi/solutions/accelerator`,
          "x-default": `${SITE_URL}/solutions/accelerator`,
        },
      },
    },
    // G25 (2026-09-21) — /pilot + /vi/pilot are gone (301 → the programs
    // page); no sitemap / hreflang row for either.
    // T0274 (2026-09-10) — /solutions/advisor is a real page now (Firm A$149);
    // /for/advisor 301s here.
    {
      url: `${SITE_URL}/solutions/advisor`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/advisor`,
          vi: `${SITE_URL}/vi/solutions/advisor`,
          "x-default": `${SITE_URL}/solutions/advisor`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/solutions/advisor`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/solutions/advisor`,
          vi: `${SITE_URL}/vi/solutions/advisor`,
          "x-default": `${SITE_URL}/solutions/advisor`,
        },
      },
    },
    // T0274 part 2 (2026-09-10) — BlockID vs ChatGPT vs a valuer. `/compare`
    // has a VI mirror; the two alias routes are English-only.
    {
      url: `${SITE_URL}/compare`,
      changeFrequency: "monthly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/compare`,
          vi: `${SITE_URL}/vi/compare`,
          "x-default": `${SITE_URL}/compare`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/compare`,
      changeFrequency: "monthly",
      priority: 0.6,
      alternates: {
        languages: {
          en: `${SITE_URL}/compare`,
          vi: `${SITE_URL}/vi/compare`,
          "x-default": `${SITE_URL}/compare`,
        },
      },
    },
    {
      url: `${SITE_URL}/compare/chatgpt`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/compare/valuers`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    // Business ID explainer (D3 — public, indexable)
    {
      url: `${SITE_URL}/business-id`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/business-id`,
          vi: `${SITE_URL}/vi/business-id`,
          "x-default": `${SITE_URL}/business-id`,
        },
      },
    },
    // Sub-T3 — VI mirror of the /business-id explainer.
    {
      url: `${SITE_URL}/vi/business-id`,
      changeFrequency: "weekly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/business-id`,
          vi: `${SITE_URL}/vi/business-id`,
          "x-default": `${SITE_URL}/business-id`,
        },
      },
    },
    // Insights / blog
    {
      url: `${SITE_URL}/insights`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    // AU Startup Index — public directory (T-1300 first scaffold, Goal 5C).
    // Per-listing `/listings/[ticker]` URLs will be sourced from
    // `getPublicListings()` in a future task (T-1305) once listings begin to
    // populate; for now we ship the /index entry so Google discovers the
    // top-level directory URL.
    {
      url: `${SITE_URL}/listings`,
      changeFrequency: "weekly",
      priority: 0.85,
    },
    // Public transparency + docs surfaces
    {
      url: `${SITE_URL}/roadmap`,
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${SITE_URL}/changelog`,
      changeFrequency: "weekly",
      priority: 0.6,
    },
    // G8-P8 — founder-facing "What unlocks when" (phase × plan matrix +
    // phase exit criteria, generated from the nav catalogue + gate engine).
    {
      url: `${SITE_URL}/docs/unlocks`,
      changeFrequency: "monthly",
      priority: 0.5,
    },
    // G22-C — the Institutional API contract rendered in-app from
    // docs/api/institutional.md (was a GitHub link on /developers/api).
    {
      url: `${SITE_URL}/docs/api/institutional`,
      changeFrequency: "monthly",
      priority: 0.5,
    },
    {
      url: `${SITE_URL}/status`,
      changeFrequency: "daily",
      priority: 0.5,
    },
    {
      url: `${SITE_URL}/security-audit`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/legal/terms`,
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${SITE_URL}/legal/privacy`,
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${SITE_URL}/legal/ai`,
      changeFrequency: "monthly",
      priority: 0.4,
    },
    {
      url: `${SITE_URL}/legal/disclaimers`,
      changeFrequency: "yearly",
      priority: 0.3,
    },
    // The free analyser. `/score` (the historical shareable link) 301s to
    // `/analyze?tier=free` since Block 2 (2026-09-08), so the sitemap lists
    // the destination — a sitemap must only carry URLs that answer 200
    // (release QA-1 #3; `sitemap.test.ts` pins that no redirect source is
    // listed).
    {
      url: `${SITE_URL}/analyze`,
      changeFrequency: "daily",
      priority: 0.9,
    },
    // Release QA-1 #3 (2026-09-12): the Wave 33b `/live`, `/company`,
    // `/api-pricing` and `/founding-50` entries were removed — none ever had
    // a `page.tsx` and all four 404'd in the release crawl. Each now 301s to
    // its nearest live page in next.config.ts; `sitemap.test.ts` asserts
    // every static entry resolves to a real route.
    // Static pages
    {
      url: `${SITE_URL}/about`,
      changeFrequency: "monthly",
      priority: 0.5,
    },
    {
      url: `${SITE_URL}/showcase`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/team`,
      changeFrequency: "monthly",
      priority: 0.5,
    },
    {
      // S-IA5: /investors → /about/invest (301); the old URL is not listed.
      url: `${SITE_URL}/about/invest`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/contact`,
      changeFrequency: "monthly",
      priority: 0.4,
    },
    // T0275 (2026-09-10) — `/privacy` now 301s to `/legal/privacy`, and
    // QA-3 (2026-09-12) — `/terms` now 301s to `/legal/terms`; both targets
    // are already listed above, so advertising the sources would duplicate.
    // P1 backlog (2026-08-23) — routes discovered by the audit that were
    // reachable via internal links but never advertised. Added here so
    // Google Search Console reports full coverage.
    {
      url: `${SITE_URL}/investor`,
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${SITE_URL}/how-it-works`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    // G14-S39 — public SVI backtest / calibration page (weekly JSON refresh).
    {
      url: `${SITE_URL}/methodology/calibration`,
      changeFrequency: "weekly",
      priority: 0.6,
      alternates: { languages: CALIBRATION_LANGUAGES },
    },
    {
      url: `${SITE_URL}/vi/methodology/calibration`,
      changeFrequency: "weekly",
      priority: 0.5,
      alternates: { languages: CALIBRATION_LANGUAGES },
    },
    // G42-C — indexable, self-canonical pages the site links to that were
    // never advertised.
    ...["/docs", "/guide", "/guide/scn", ...allChapterSlugs().map((s) => `/guide/${s}`), "/guides/features", "/dataset", "/startup-index/listings", "/developers/api"].map((p) => ({
      url: `${SITE_URL}${p}`,
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
    // G21 P0-D — score governance (institutional readers), with a VI mirror.
    {
      url: `${SITE_URL}/methodology/governance`,
      changeFrequency: "monthly",
      priority: 0.6,
      alternates: {
        languages: {
          en: `${SITE_URL}/methodology/governance`,
          vi: `${SITE_URL}/vi/methodology/governance`,
          "x-default": `${SITE_URL}/methodology/governance`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/methodology/governance`,
      changeFrequency: "monthly",
      priority: 0.5,
      alternates: {
        languages: {
          en: `${SITE_URL}/methodology/governance`,
          vi: `${SITE_URL}/vi/methodology/governance`,
          "x-default": `${SITE_URL}/methodology/governance`,
        },
      },
    },
    // G21 P3-C — SVI version history (what changed, effect on comparability), with a VI mirror.
    {
      url: `${SITE_URL}/methodology/versions`,
      changeFrequency: "monthly",
      priority: 0.5,
      alternates: {
        languages: {
          en: `${SITE_URL}/methodology/versions`,
          vi: `${SITE_URL}/vi/methodology/versions`,
          "x-default": `${SITE_URL}/methodology/versions`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/methodology/versions`,
      changeFrequency: "monthly",
      priority: 0.4,
      alternates: {
        languages: {
          en: `${SITE_URL}/methodology/versions`,
          vi: `${SITE_URL}/vi/methodology/versions`,
          "x-default": `${SITE_URL}/methodology/versions`,
        },
      },
    },
    // G14-S36 — public scoring & verification methodology, with a VI mirror.
    {
      url: `${SITE_URL}/methodology`,
      changeFrequency: "monthly",
      priority: 0.7,
      alternates: {
        languages: {
          en: `${SITE_URL}/methodology`,
          vi: `${SITE_URL}/vi/methodology`,
          "x-default": `${SITE_URL}/methodology`,
        },
      },
    },
    {
      url: `${SITE_URL}/vi/methodology`,
      changeFrequency: "monthly",
      priority: 0.6,
      alternates: {
        languages: {
          en: `${SITE_URL}/methodology`,
          vi: `${SITE_URL}/vi/methodology`,
          "x-default": `${SITE_URL}/methodology`,
        },
      },
    },
    // `/idea-lab` and `/idea-clarify` are noindex redirect aliases of the
    // `/tools/*` twins listed above — only the canonical tool URLs are
    // advertised (release QA-1 #13 sweep).
    {
      url: `${SITE_URL}/sample`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/tbr/demo`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/showcase/atlassian`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/showcase/canva`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/showcase/xero`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/showcase/safetyculture`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/showcase/airwallex`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/showcase/culture-amp`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    // /showcase/sprocketbay is `robots: { index: false }` (sample data) and
    // is deliberately NOT listed — a noindex URL in the sitemap is a
    // contradictory signal (release QA-1 #13).
    {
      url: `${SITE_URL}/showcase/blockid`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    // G19-S46: BlockID's own Trusted Business Report (weekly self-report).
    {
      url: `${SITE_URL}/showcase/blockid/report`,
      changeFrequency: "weekly",
      priority: 0.6,
    },
    // Dynamic insight articles (deduplicated — manifest.json can have repeated slugs)
    ...insightEntries,
    // Dynamic public Business ID profiles (§11.1 / §14bis D3)
    ...businessIdEntries,
    // Per-ticker trust-report SEO surfaces (P1 backlog 2026-08-23)
    ...listingEntries,
    // Founder-published company profiles at /listings/{slug} (0128)
    ...publishedEntries,
    // Free funding directories — grants, programs, capitals (T0241)
    ...fundingEntries,
  ].reduce<MetadataRoute.Sitemap>((acc, entry) => {
    // Deduplicate by URL — manifest can produce the same slug twice
    const e = entry as MetadataRoute.Sitemap[number];
    // G20-F1: a hidden feature's public URL is never advertised (its page
    // answers the "not offered" card with noindex).
    if (isPrivateDiscoveryPath(e.url.slice(SITE_URL.length)) || isHiddenRoute(e.url.slice(SITE_URL.length))) return acc;
    if (!acc.some((a) => a.url === e.url)) acc.push(e);
    return acc;
  }, []);
}
