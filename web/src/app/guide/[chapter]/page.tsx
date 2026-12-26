/**
 * /guide/[chapter] — Track B B2 + B3 + B4 marketing surface for the 12-chapter
 * startup journey guide (chapters 1–4 shipped in B2, 5–8 in B3, 9–12 in B4).
 *
 * Server component. Reads the chapter body from the pure content lib at
 * web/src/lib/guide/startup-journey.ts and renders EN or VI copy based on the
 * blockid_lang cookie. generateStaticParams keeps this on the static-first
 * path; force-dynamic is intentionally NOT set so Next can cache the render.
 */

import type { Metadata } from "next";
import { brandedOrAbsolute, fitDescription, pageMetadata } from "@/lib/seo/page-meta";
import Link from "next/link";
import { notFound } from "next/navigation";
import { NavV2 } from "@/components/landing/nav-v2";
import { Footer } from "@/components/marketing/footer";
import { PageTracker } from "@/components/analytics/page-tracker";
import { ChapterProgressRibbon } from "@/components/guide/chapter-progress-ribbon";
import { AbnLookupPanel } from "@/components/guide/abn-lookup-panel";
import { AbsLookupPanel } from "@/components/guide/abs-lookup-panel";
import { LandingPagePreviewPanel } from "@/components/guide/landing-page-preview-panel";
import { Ga4PlanPanel } from "@/components/guide/ga4-plan-panel";
import {
  allChapterSlugs,
  getAdjacentChapters,
  getChapter,
  type Chapter,
  type ChapterSlug,
} from "@/lib/guide/startup-journey";
import { getLocale, type Locale } from "@/lib/i18n";
import { HOMEPAGE_HERO } from "@/lib/marketing/homepage-hero";

const SITE_URL = "https://blockid.au";

interface RouteParams {
  chapter: string;
}

export function generateStaticParams(): RouteParams[] {
  return allChapterSlugs().map((slug) => ({ chapter: slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<RouteParams>;
}): Promise<Metadata> {
  const { chapter } = await params;
  const c = getChapter(chapter);
  if (!c) return {};
  const url = `${SITE_URL}/guide/${c.slug}`;
  const title = brandedOrAbsolute(`${c.title.en} — Startup Journey`);
  const description = fitDescription([c.summary.en], { min: 70, max: 160 });
  return {
    title,
    description,
    keywords: [
      "startup journey guide",
      "founder playbook",
      c.phaseLabel.en.toLowerCase(),
      "blockid guide",
    ],
    ...pageMetadata({ title, description, path: url, ogType: "article" }),
  };
}

function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-700">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

function ChapterBody({ c, locale }: { c: Chapter; locale: Locale }) {
  const t = (v: { en: string; vi: string }) => (locale === "vi" ? v.vi : v.en);
  const list = (v: { en: string[]; vi: string[] }) =>
    locale === "vi" ? v.vi : v.en;
  return (
    <>
      <p className="text-lg text-slate-700">{t(c.summary)}</p>

      <section className="mt-10">
        <h2 className="text-xl font-semibold text-primary">
          {locale === "vi" ? "Founder làm gì" : "What the founder does"}
        </h2>
        <p className="mt-3 text-sm text-slate-700">
          {t(c.founderAction)}
        </p>
      </section>

      <section className="mt-10">
        <h2 className="text-xl font-semibold text-primary">
          {locale === "vi" ? "Agents được kích hoạt" : "Agents invoked"}
        </h2>
        <Bullets items={list(c.agentsInvoked)} />
      </section>

      <section className="mt-10">
        <h2 className="text-xl font-semibold text-primary">
          {locale === "vi"
            ? "Đầu ra kỳ vọng & cách đọc"
            : "Expected outputs & how to interpret"}
        </h2>
        <Bullets items={list(c.expectedOutputs)} />
      </section>

      <section className="mt-10">
        <h2 className="text-xl font-semibold text-primary">
          {locale === "vi" ? "Bẫy thường gặp" : "Common pitfalls"}
        </h2>
        <Bullets items={list(c.commonPitfalls)} />
      </section>

      {c.sections?.map((s) => (
        <section key={s.id} className="mt-10">
          <h2 className="text-xl font-semibold text-primary">
            {t(s.heading)}
          </h2>
          <Bullets items={list(s.body)} />
        </section>
      ))}

      {c.slug === "01-vision" ? (
        <AbnLookupPanel locale={locale} variant="marketing" />
      ) : null}

      {c.slug === "03-market-research" ? (
        <AbsLookupPanel locale={locale} variant="marketing" />
      ) : null}

      {c.slug === "04-mvp" ? (
        <LandingPagePreviewPanel locale={locale} variant="marketing" />
      ) : null}

      {c.slug === "07-growth" ? (
        <Ga4PlanPanel locale={locale} variant="marketing" />
      ) : null}

      {c.qualifyingTests ? (
        <section className="mt-10 rounded-lg border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-xl font-semibold text-amber-900">
            {locale === "vi"
              ? "Checklist điều kiện Div 83A"
              : "Div 83A qualifying-tests checklist"}
          </h2>
          <p className="mt-2 text-xs text-amber-800">
            {locale === "vi"
              ? "Thông tin chung. Không phải tư vấn pháp lý hay thuế. Xác nhận đủ điều kiện với đại lý thuế đã đăng ký."
              : "General information only. Not legal or tax advice. Confirm eligibility with a registered tax agent."}
          </p>
          <Bullets items={list(c.qualifyingTests)} />
        </section>
      ) : null}

      <section className="mt-10 rounded-lg border border-emerald-200 bg-emerald-50 p-6">
        <h2 className="text-base font-semibold text-emerald-900">
          {locale === "vi"
            ? "Trên workspace showcase của BlockID.au"
            : "On BlockID.au's showcase workspace"}
        </h2>
        <p className="mt-2 text-sm text-emerald-800">
          {t(c.showcaseExample)}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href="/showcase/blockid"
            className="rounded-md border border-emerald-600 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
          >
            {locale === "vi" ? "Xem showcase" : "View the showcase"}
          </Link>
          <Link
            href="/sample"
            className="rounded-md border border-emerald-600 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
          >
            {locale === "vi" ? "Thư viện báo cáo" : "Browse the report library"}
          </Link>
        </div>
      </section>

      <section className="mt-10 rounded-lg border border-line-subtle bg-white p-6">
        <p className="text-sm font-semibold text-primary">
          {locale === "vi" ? "Bước tiếp theo" : "Next step"}
        </p>
        <p className="mt-2 text-sm text-slate-700">{t(c.cta)}</p>
        <Link
          href="/analyze"
          data-cta-id="guide_chapter_analyse"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-action px-5 text-sm font-semibold text-on-action transition hover:bg-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy focus-visible:ring-offset-2"
        >
          {HOMEPAGE_HERO[locale].submit}
        </Link>
      </section>
    </>
  );
}

function ChapterNav({
  slug,
  locale,
}: {
  slug: ChapterSlug;
  locale: Locale;
}) {
  const { previous, next } = getAdjacentChapters(slug);
  const t = (v: { en: string; vi: string }) => (locale === "vi" ? v.vi : v.en);
  return (
    <nav className="mt-12 grid gap-4 border-t border-line-subtle pt-8 md:grid-cols-2">
      {previous ? (
        <Link
          href={`/guide/${previous.slug}`}
          className="rounded-lg border border-line-subtle p-4 text-left transition hover:border-emerald-400"
        >
          <span className="text-xs uppercase tracking-wide text-muted">
            {locale === "vi" ? "Chương trước" : "Previous"}
          </span>
          <p className="mt-1 text-sm font-semibold text-primary">
            {t(previous.title)}
          </p>
        </Link>
      ) : (
        <div />
      )}
      {next ? (
        <Link
          href={`/guide/${next.slug}`}
          className="rounded-lg border border-line-subtle p-4 text-right transition hover:border-emerald-400"
        >
          <span className="text-xs uppercase tracking-wide text-muted">
            {locale === "vi" ? "Chương sau" : "Next"}
          </span>
          <p className="mt-1 text-sm font-semibold text-primary">
            {t(next.title)}
          </p>
        </Link>
      ) : (
        <div className="rounded-lg border border-dashed border-line p-4 text-right text-sm text-muted">
          {locale === "vi"
            ? "Bạn đã đến chương cuối. Sau thoái vốn, mở workspace mới ở Chương 1 hoặc chuyển sang vai đại lý."
            : "You've reached the final chapter. After exit, open a new workspace at Chapter 1 or move into the reseller/accelerator role."}
        </div>
      )}
    </nav>
  );
}

export default async function GuideChapterPage({
  params,
}: {
  params: Promise<RouteParams>;
}) {
  const { chapter } = await params;
  const c = getChapter(chapter);
  if (!c) notFound();
  const locale = await getLocale();
  const t = (v: { en: string; vi: string }) => (locale === "vi" ? v.vi : v.en);
  return (
    <>
      <PageTracker page="guide-chapter" chapter={c.phase} locale={locale} />
      <NavV2 />
      <main className="mx-auto max-w-3xl px-4 py-12 md:py-16">
        <ChapterProgressRibbon phase={c.phase} locale={locale} variant="marketing" />
        <header className="mb-10">
          <p className="text-sm font-medium uppercase tracking-wide text-bull">
            {locale === "vi"
              ? `Phase ${c.phase} · ${c.phaseLabel.vi}`
              : `Phase ${c.phase} · ${c.phaseLabel.en}`}
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-primary md:text-4xl">
            {t(c.title)}
          </h1>
        </header>
        <ChapterBody c={c} locale={locale} />
        <ChapterNav slug={c.slug} locale={locale} />
      </main>
      <Footer />
    </>
  );
}
