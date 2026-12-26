/** Shared discovery exclusions, not authorization. Public profile publishers
 * still decide visibility in their database-backed sitemap loaders. */
export const PRIVATE_PAGE_ROBOTS = { index: false, follow: false } as const;
const PRIVATE_ROOTS = new Set(["auth", "onboarding", "admin", "workspace", "dashboard", "checkout", "reseller", "apply", "invites", "unsubscribe", "nps", "s", "verify", "compliance", "innovator"]);
export const PUBLIC_DEMO_ROBOTS_ALLOW = ["/tbr/demo$", "/tbr/demo?", "/tbr/demo/"];
/**
 * G42-C — filter / sort combinations of the public directories. Every one
 * canonicalises to its base page, but the chips combine into thousands of
 * URLs: 57,714 of 68k non-RSC crawls of these paths in 15 days of nginx logs
 * were query variants, half of them declared bots. Crawlable on purpose (no
 * rule): `/funding/grants?state=NSW` (its own landing page, in the sitemap),
 * `/startup-index/listings?page=2` and any `utm_*` query.
 */
export const FILTER_CRAWL_DISALLOW = [
  ...["type", "stage", "status"].map((k) => `/funding/grants?*${k}=`),
  ...["capital", "type", "stage", "status"].map((k) => `/funding/programs?*${k}=`),
  ...["program", "grant", "capital"].map((k) => `/funding?*${k}=`),
  ...["sector", "stage", "sort", "order", "public_only", "revenue_only"].map((k) => `/startup-index/listings?*${k}=`),
];
const FILTER_CRAWL_RES = FILTER_CRAWL_DISALLOW.map((p) => {
  const [path, key] = p.split("?*");
  return { path, key: key.replace(/=$/, "") };
});
/** True when robots.txt disallows this directory URL as a filter combination. */
export function isFilterCrawlTrap(href: string): boolean {
  const [path, query = ""] = href.split("#", 1)[0].split("?", 2);
  if (!query) return false;
  const params = new URLSearchParams(query);
  return FILTER_CRAWL_RES.some((r) => r.path === path && params.has(r.key));
}
/** Link props for a directory href: a crawl-trap URL is nofollow and not prefetched. */
export function filterLinkProps(href: string): { href: string; rel?: "nofollow"; prefetch?: false } {
  return isFilterCrawlTrap(href) ? { href, rel: "nofollow", prefetch: false } : { href };
}
export function isPrivateDiscoveryPath(path: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
  const parts = pathname.split("/").filter(Boolean);
  if (["vi", "es", "ja"].includes(parts[0])) parts.shift();
  if (PRIVATE_ROOTS.has(parts[0])) return true;
  if (parts[0] === "analyze" && parts.length > 1) return true;
  if (parts[0] === "tbr") return parts[1] !== "demo";
  if (parts[0] === "funding" && parts[1] === "report" && parts.length > 2) return parts[2] !== "demo";
  return false;
}
/** Omit unknown timestamps rather than claiming every request modified content. */
export function recordedModifiedAt(value: string | Date | null | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}
