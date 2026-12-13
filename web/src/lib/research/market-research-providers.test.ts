import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileMarketResearchCache } from "./market-research-providers";
import { emptyMarketResearch } from "./market-research-contract";

const NOW = Date.parse("2026-09-26T02:00:00Z");
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

describe("file cache", () => {
  it("owner-only files, 7-day expiry, schema-validated reads", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "mr-cache-")), "cache"); dirs.push(join(dir, ".."));
    const cache = createFileMarketResearchCache(dir);
    const key = "a".repeat(64);
    const value = emptyMarketResearch({ status: "no_facts", reasons: [], researchedAt: new Date(NOW).toISOString(), scope: { company: null, websiteHost: null, sector: "Fintech", country: "Australia", stage: null } });
    await cache.set(key, value, NOW, 7 * 86_400_000);
    expect((await cache.get(key, NOW + 1000))?.status).toBe("no_facts");
    expect(await cache.get(key, NOW + 7 * 86_400_000 + 1)).toBeNull();
    expect(await cache.get("../etc/passwd", NOW)).toBeNull();
    const files = await readdir(dir);
    expect(files).toEqual([`${key}.json`]);
  });
});
