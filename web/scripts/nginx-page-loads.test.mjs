// G42-B — the nginx page-load counter: classes, what is a page load, other
// hosts skipped, rotated .gz files, and no address or token in the output.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { classifyUa, maskPath, parsePageLoad } from "./lib/nginx-traffic-core.mjs";
import { logFiles, main, NOTE } from "./nginx-page-loads.mjs";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const line = ({ p = "/", ua = CHROME, status = 200, method = "GET", timed = true, day = "20" } = {}) =>
  `203.0.113.9 - - [${day}/Dec/2026:01:02:03 +0000] "${method} ${p} HTTP/1.1" ${status} 100 "-" "${ua}"${timed ? " 0.010 0.011" : ""}`;

describe("classifyUa", () => {
  it("own tools, declared bots, human-looking", () => {
    expect(classifyUa(`${CHROME} BlockID-LiveQA/1.0`)).toBe("own");
    expect(classifyUa("BlockID-LinkCheck/1.0")).toBe("own");
    for (const ua of ["-", "", "curl/8.14.1", "node", "Mozilla/5.0 (compatible; DotBot/1.2)", `${CHROME} (compatible; meta-webindexer/1.1)`, "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0)"]) {
      expect(classifyUa(ua), ua).toBe("bot");
    }
    expect(classifyUa(CHROME)).toBe("human");
  });
});

describe("parsePageLoad", () => {
  it("counts 200 GET pages of blockid.au only", () => {
    expect(parsePageLoad(line({ p: "/pricing?x=1" }))).toEqual({ day: "2026-12-20", kind: "human", path: "/pricing" });
    expect(parsePageLoad(line({ timed: false }))).toEqual({ skipped: "other_host" });
    for (const o of [{ p: "/api/x" }, { p: "/_next/static/a.js" }, { p: "/robots.txt" }, { p: "/pricing?_rsc=1ab" }, { p: "/opengraph-image" }, { status: 404 }, { method: "POST" }]) {
      expect(parsePageLoad(line(o)), JSON.stringify(o)).toEqual({ skipped: "not_a_page_load" });
    }
    expect(parsePageLoad("garbage")).toBeNull();
  });
  it("masks ids, share tokens and addresses", () => {
    expect(maskPath("/tbr/WJM57gf49KKf")).toBe("/tbr/[id]");
    expect(maskPath("/s/abCdEfGhIjKl")).toBe("/s/[id]");
    expect(maskPath("/x/a%40b.io")).toBe("/x/[id]");
    expect(maskPath("/funding/grants")).toBe("/funding/grants");
  });
});

describe("main", () => {
  it("reads rotations, prints aggregates only, and states that visitors cannot be counted", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ngx-"));
    const log = path.join(dir, "access.log");
    writeFileSync(log, `${line()}\n${line({ ua: "curl/8" })}\n`);
    writeFileSync(`${log}.2.gz`, gzipSync(`${line({ day: "18", p: "/tbr/WJM57gf49KKf" })}\n`));
    writeFileSync(path.join(dir, "other.access.log"), `${line()}\n`);
    expect(logFiles(log)).toHaveLength(2);
    const out = [];
    const s = await main(["--log", log], (x) => out.push(x));
    expect(s.days).toEqual([{ day: "2026-12-18", human: 1, bot: 0, own: 0 }, { day: "2026-12-20", human: 1, bot: 1, own: 0 }]);
    const text = out.join("\n");
    expect(text).toContain(NOTE);
    expect(text).toMatch(/visitors cannot be counted/);
    expect(text).not.toMatch(/203\.0\.113|WJM57/);
  });
  it("fails on an unreadable or missing log instead of reporting a quiet day", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ngx-"));
    await expect(main(["--log", path.join(dir, "access.log")])).rejects.toThrow("no log found");
    writeFileSync(path.join(dir, "access.log.1.gz"), "not gzip");
    await expect(main(["--log", path.join(dir, "access.log")])).rejects.toThrow();
  });
});
