import Link from "next/link";

export interface RelatedLink {
  href: string;
  label: string;
}

/**
 * RelatedLinks — a plain row of internal links (G42-C). It exists for pages
 * the sitemap advertises but no other page linked to (the VI mirrors, the
 * comparison twins, the guides): a crawler reaches a page through links, and
 * a sitemap-only URL is the last one it spends crawl budget on.
 */
export function RelatedLinks({ label, links, lang, className = "" }: { label: string; links: readonly RelatedLink[]; lang?: "en" | "vi"; className?: string }) {
  return (
    <nav aria-label={label} lang={lang} data-testid="related-links" className={`text-sm text-secondary ${className}`}>
      <span className="font-semibold text-primary">{label}:</span>{" "}
      {links.map((l, i) => (
        <span key={l.href}>
          {i > 0 ? " · " : ""}
          <Link href={l.href} className="text-action underline-offset-2 hover:underline">
            {l.label}
          </Link>
        </span>
      ))}
    </nav>
  );
}

export default RelatedLinks;
