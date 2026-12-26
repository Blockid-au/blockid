import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_DYNAMIC_ROUTES, classifyTraffic, countryFromHeaders, deviceFromUa, langFromHeaders, normalisePath, normaliseRefHost, normaliseUtm } from "./traffic-class";
import { sydneyDay, visitSessionId } from "./visit-session";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const h = (o: Record<string, string> = {}) => new Headers({ "user-agent": CHROME, "cf-connecting-ip": "203.0.113.9", ...o });

describe("classifyTraffic", () => {
  it("an ordinary browser is human", () => {
    expect(classifyTraffic(h())).toEqual({ traffic: "human", bot_reason: null });
    for (const ua of [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 21) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Telegram-Android/11.4.2 (Google Pixel 8; Android 14; SDK 34; HIGH)",
    ]) {
      expect(classifyTraffic(h({ "user-agent": ua })).traffic, ua).toBe("human");
    }
  });

  it.each([
    ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "automation_ua"],
    ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)", "automation_ua"],
    [CHROME.replace("Chrome/", "HeadlessChrome/"), "headless"],
    ["curl/8.5.0", "automation_ua"],
    ["SomethingElse/1.0", "not_a_browser"],
    ["", "no_ua"],
  ])("%s is a bot", (ua, reason) => {
    expect(classifyTraffic(h({ "user-agent": ua }))).toEqual({ traffic: "bot", bot_reason: reason });
  });

  it("a browser that says it is driven by a script is a bot", () => {
    expect(classifyTraffic(h(), { webdriver: true })).toEqual({ traffic: "bot", bot_reason: "webdriver" });
  });

  it("our own tools, staff and direct-to-origin requests are internal — even when automated", () => {
    expect(classifyTraffic(h({ "user-agent": `${CHROME} BlockID-E2E/1.0` }), { webdriver: true })).toEqual({ traffic: "internal", bot_reason: "own_ua" });
    expect(classifyTraffic(h({ "user-agent": "BlockID-LiveQA/1.0" })).traffic).toBe("internal");
    expect(classifyTraffic(h(), { actor: { email: "Someone@BlockID.au" } }).bot_reason).toBe("staff_account");
    expect(classifyTraffic(h(), { actor: { role: "admin", email: "x@example.com" } }).traffic).toBe("internal");
    expect(classifyTraffic(h({ cookie: "a=b; blockid_qa=1" })).bot_reason).toBe("qa_marker");
    expect(classifyTraffic(new Headers({ "user-agent": CHROME })).bot_reason).toBe("no_client_ip");
    expect(classifyTraffic(h({ "cf-connecting-ip": "10.0.0.4" })).bot_reason).toBe("internal_ip");
  });

  it("a customer whose address only contains our name is not staff", () => {
    expect(classifyTraffic(h(), { actor: { email: "me@blockid.au.example.com", role: "user" } }).traffic).toBe("human");
  });
});

describe("what a row may hold", () => {
  it.each([
    ["/", "/"],
    ["/pricing/?utm_source=x#top", "/pricing"],
    ["/tbr/Ab3kd9sKq2", "/tbr/[id]"],
    ["/tbr/demo", "/tbr/demo"],
    ["/s/dr/tok_123", "/s/dr/[id]"],
    ["/startup/acme-robotics/team", "/startup/[id]/team"],
    ["/vi/analyze/3f1c1c1e-1111-4111-8111-111111111111", "/vi/analyze/[id]"],
    ["/insights/what-is-esic", "/insights/what-is-esic"],
    ["/reset/someone@example.com", "/reset/[id]"],
    ["/x/61412345678", "/x/[id]"],
  ])("%s → %s", (raw, out) => expect(normalisePath(raw)).toBe(out));

  it("refuses what is not a path", () => {
    for (const v of [null, 3, "", "https://evil.example/x"]) expect(normalisePath(v)).toBeNull();
  });

  it("every dynamic page route is either redacted or listed as public content", () => {
    const app = join(process.cwd(), "src", "app");
    const routes: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name));
        else if (/^page\.tsx?$/.test(e.name)) routes.push("/" + relative(app, dir).split("/").filter((s) => !/^\(.*\)$/.test(s)).join("/"));
      }
    };
    walk(app);
    const dynamic = routes.filter((r) => r.includes("[")).map((r) => r.replace(/^\/(vi|es|ja)(?=\/)/, ""));
    expect(dynamic.length).toBeGreaterThan(20);
    const leaks = dynamic.filter((r) => {
      if (PUBLIC_DYNAMIC_ROUTES.has(r)) return false;
      const probe = r.replace(/\[+[^\]]+\]+/g, "acmepty");
      return normalisePath(probe)!.includes("acmepty");
    });
    expect(leaks, "add the route to PRIVATE_SEGMENTS or PUBLIC_DYNAMIC_ROUTES in traffic-class.ts").toEqual([]);
  });

  it("referrer is a host of another site; campaign labels cannot carry an address or a phone number", () => {
    expect(normaliseRefHost("www.Google.com", "blockid.au")).toBe("google.com");
    for (const v of ["blockid.au", "www.blockid.au", "a b", "https://x.com/path", null]) expect(normaliseRefHost(v, "blockid.au")).toBeNull();
    expect(normaliseUtm("LinkedIn Post")).toBe("linkedin post");
    for (const v of ["me@example.com", "0412 345 678", "<b>", null]) expect(normaliseUtm(v)).toBeNull();
  });

  it("device, country, language", () => {
    expect(deviceFromUa("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe("tablet");
    expect(deviceFromUa("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile")).toBe("mobile");
    expect(deviceFromUa(CHROME)).toBe("desktop");
    expect(countryFromHeaders(h({ "cf-ipcountry": "AU" }))).toBe("AU");
    expect(countryFromHeaders(h({ "cf-ipcountry": "XX" }))).toBeNull();
    expect(langFromHeaders(h({ "accept-language": "en-AU,en;q=0.9" }))).toBe("en-au");
  });
});

describe("visitSessionId", () => {
  beforeEach(() => vi.stubEnv("IP_HASH_SALT", "test-salt"));
  afterEach(() => vi.unstubAllEnvs());
  const noon = new Date("2026-12-26T01:00:00Z");

  it("is stable within a Sydney day and unrelated the next day", () => {
    const a = visitSessionId(h(), noon);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(visitSessionId(h(), new Date("2026-12-26T12:59:00Z"))).toBe(a); // 23:59 in Sydney
    expect(visitSessionId(h(), new Date("2026-12-26T13:01:00Z"))).not.toBe(a); // 00:01
    expect(visitSessionId(h({ "cf-connecting-ip": "203.0.113.10" }), noon)).not.toBe(a);
    expect(sydneyDay(new Date("2026-12-26T13:01:00Z"))).toBe("2026-12-27");
  });

  it("is absent under Global Privacy Control, Do Not Track, or no address", () => {
    expect(visitSessionId(h({ "sec-gpc": "1" }), noon)).toBeNull();
    expect(visitSessionId(h({ dnt: "1" }), noon)).toBeNull();
    expect(visitSessionId(new Headers({ "user-agent": CHROME }), noon)).toBeNull();
  });
});
