// G42-C: production runs on Google Cloud us-central1 (Privacy clause 5), so no
// page, e-mail or PDF may say that customer data is stored in Australia.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../..");
const CLAIM =
  /\bAU\s+data\s+residency\b|data residency in Australia|(?:stored|hosted)\s+(?:on servers\s+)?in\s+(?:the\s+)?Austral|Australian[- ]hosted|hosted with Australian|lưu trữ tại Úc/i;

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sources(p);
    else if (/\.(tsx?|json|md)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) yield p;
  }
}

/** Comments may explain why the claim is gone; only shipped text counts. */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("hosting claims", () => {
  it("never says customer data is stored in Australia", () => {
    const hits = [...sources(SRC)].filter((p) => CLAIM.test(strip(readFileSync(p, "utf8")))).map((p) => p.slice(SRC.length + 1));
    expect(hits).toEqual([]);
  }, 30_000);
});
