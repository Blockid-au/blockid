// G42-C — Next replaces (never merges) a page's `openGraph`, so a page that
// writes its own object without `images` ships a link preview with no card.
// 46 public pages did (the live crawl of 2026-12-25). Static-source guard:
// every `openGraph: { … }` literal under src/app names its images, spreads
// another object, or sits in a segment with its own opengraph-image file.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(__dirname, "..", "..", "app");
/** Unlisted capability links — noindex, no public card wanted. */
const EXEMPT = new Set(["s/i/[token]/page.tsx"]);

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

function openGraphBlocks(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/openGraph: \{/g)) {
    let i = m.index + m[0].length;
    for (let depth = 1; depth > 0 && i < src.length; i++) depth += src[i] === "{" ? 1 : src[i] === "}" ? -1 : 0;
    out.push(src.slice(m.index, i));
  }
  return out;
}

describe("every page-level openGraph object carries an image", () => {
  it("no block without images", () => {
    const bad = files(APP)
      .filter((f) => !EXEMPT.has(relative(APP, f)) && !existsSync(join(dirname(f), "opengraph-image.tsx")))
      .filter((f) => openGraphBlocks(readFileSync(f, "utf8")).some((b) => !/\bimages\b/.test(b) && !b.includes("...")))
      .map((f) => relative(APP, f));
    expect(bad).toEqual([]);
  });
});
