// G42-C — chips that lead to a robots-disallowed filter combination are
// nofollow; the landing pages (base, state-only grants) stay followable.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FilterChips } from "./filter-chips";
import { filterLinkProps, isFilterCrawlTrap } from "@/lib/seo/route-index-policy";

const anchors = (html: string) => (html.match(/<a [^>]*>/g) ?? []).map((a) => ({ href: /href="([^"]*)"/.exec(a)![1].replace(/&amp;/g, "&"), nofollow: a.includes('rel="nofollow"') }));

describe("FilterChips crawl policy", () => {
  it("nofollows exactly the crawl-trap hrefs", () => {
    const html = renderToStaticMarkup(
      <FilterChips
        base="/funding/grants"
        current={{ state: "NSW", type: null }}
        groups={[
          { param: "state", label: "State", options: [{ value: "NSW", label: "NSW" }, { value: "VIC", label: "VIC" }] },
          { param: "type", label: "Type", options: [{ value: "grant", label: "Grant" }] },
        ]}
      />,
    );
    const links = anchors(html);
    expect(links.find((l) => l.href === "/funding/grants?state=VIC")?.nofollow).toBe(false);
    expect(links.find((l) => l.href === "/funding/grants")?.nofollow).toBe(false);
    expect(links.find((l) => l.href.includes("type=grant"))?.nofollow).toBe(true);
    for (const l of links) expect(l.nofollow, l.href).toBe(isFilterCrawlTrap(l.href));
  });

  it("classifies directory URLs", () => {
    expect(isFilterCrawlTrap("/startup-index/listings?page=2")).toBe(false);
    expect(isFilterCrawlTrap("/startup-index/listings?page=2&sort=delta")).toBe(true);
    expect(isFilterCrawlTrap("/funding?utm_source=x")).toBe(false);
    expect(isFilterCrawlTrap("/pricing?stage=1")).toBe(false);
    expect(filterLinkProps("/funding?grant=esic")).toEqual({ href: "/funding?grant=esic", rel: "nofollow", prefetch: false });
  });
});
