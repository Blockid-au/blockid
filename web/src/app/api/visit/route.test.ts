import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emit = vi.fn();
const link = vi.fn();
const user = vi.fn(async (): Promise<unknown> => null);
vi.mock("@/lib/analytics/server", () => ({ WEB_SOURCE: "web", emitEventSafe: (e: unknown) => emit(e) }));
vi.mock("@/lib/analytics/identity", async (orig) => ({ ...(await orig<typeof import("@/lib/analytics/identity")>()), linkIdentity: async (l: unknown) => link(l) }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => user() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => null }));

import { GET, MAX_BODY_BYTES, POST, RATE_MAX } from "./route";

const VID = "3f1c1c1e-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
let ip = 0;
const headers = (extra: Record<string, string> = {}) => ({
  host: "blockid.au",
  "sec-fetch-site": "same-origin",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "cf-connecting-ip": `203.0.113.${ip}`,
  "cf-ipcountry": "AU",
  "accept-language": "en-AU,en;q=0.8",
  ...extra,
});
const post = (body: unknown, extra: Record<string, string> = {}) =>
  POST(new Request("https://blockid.au/api/visit", { method: "POST", headers: headers(extra), body: typeof body === "string" ? body : JSON.stringify(body) }));
const row = () => emit.mock.calls[0]![0] as { name: string; params: Record<string, unknown>; userId: string | null; sessionId: string | null; source: string; consentGranted: boolean };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  // Capture is on, unless a test says otherwise.
  vi.stubEnv("G42_IDENTITY_CAPTURE", "on");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-02-01T00:00:00Z") });
  ip += 1;
  emit.mockReset();
  link.mockReset();
  user.mockReset().mockResolvedValue(null);
});

describe("POST /api/visit — page views", () => {
  it("records a first-party row and sets no cookie when consent was never given", async () => {
    const res = await post({ k: "view", p: "/tbr/secretToken99?x=1", r: "www.google.com", us: "newsletter", um: "me@example.com" });
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(row()).toMatchObject({ name: "page_view", source: "web", consentGranted: false, userId: null, sessionId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(row().params).toEqual({
      path: "/tbr/[id]", ref_host: "google.com", utm_source: "newsletter", device: "desktop", country: "AU", lang: "en-au", signed_in: false, traffic: "human", identity: "day",
    });
    expect(link).toHaveBeenCalledWith({ visitorId: null, userId: undefined, email: undefined });
  });

  it("a signed-in view belongs to the account", async () => {
    user.mockResolvedValue({ id: USER, email: "a@example.com", role: "user" });
    await post({ k: "view", p: "/dashboard" }, { cookie: "blockid_session=t" });
    expect(row()).toMatchObject({ userId: USER, params: { signed_in: true, identity: "account" } });
    expect(JSON.stringify(row())).not.toContain("a@example.com");
  });

  it("a customer subdomain never names the customer", async () => {
    await post({ k: "view", p: "/team" }, { host: "acme.blockid.au" });
    expect(row().params.path).toBe("/startup/[id]/team");
  });

  it("staff are internal and scripts are bots", async () => {
    await post({ k: "view", p: "/", w: 1 });
    expect(row().params).toMatchObject({ traffic: "bot", bot_reason: "webdriver" });
    expect(link).not.toHaveBeenCalled();
  });
});

describe("POST /api/visit — blockid_vid", () => {
  it("is set once consent is granted, for 13 months, and tags the row", async () => {
    const res = await post({ k: "view", p: "/" }, { cookie: "blockid_consent=granted; blockid_consent_v=2" });
    const c = res.headers.get("set-cookie")!;
    const id = /^blockid_vid=([0-9a-f-]{36}); /.exec(c)![1];
    expect(c).toContain("Max-Age=34128000");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain("Secure");
    expect(row().params).toMatchObject({ identity: "visitor", visitor_id: id });
    expect(link).toHaveBeenCalledWith(expect.objectContaining({ visitorId: id }));
  });

  it("the Accept button alone sets it and records no visit", async () => {
    const res = await post({ k: "consent" }, { cookie: "blockid_consent=granted; blockid_consent_v=2" });
    expect(res.headers.get("set-cookie")).toMatch(/^blockid_vid=/);
    expect(emit).not.toHaveBeenCalled();
  });

  it("an existing id is kept and its life is not extended", async () => {
    const res = await post({ k: "view", p: "/" }, { cookie: `blockid_consent=granted; blockid_consent_v=2; blockid_vid=${VID}` });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(row().params.visitor_id).toBe(VID);
  });

  it.each([
    ["refused", { cookie: `blockid_consent=denied; blockid_vid=${VID}` }],
    ["GPC", { cookie: `blockid_consent=granted; blockid_consent_v=2; blockid_vid=${VID}`, "sec-gpc": "1" }],
  ] as [string, Record<string, string>][])("%s: removed and not used", async (_n, extra) => {
    const res = await post({ k: "view", p: "/" }, extra);
    expect(res.headers.get("set-cookie")).toMatch(/^blockid_vid=; .*Max-Age=0/);
    expect(row().params).toMatchObject({ identity: "day" });
    expect(row().params.visitor_id).toBeUndefined();
  });

  it("GPC also drops the daily code", async () => {
    await post({ k: "view", p: "/" }, { "sec-gpc": "1", cookie: "blockid_consent=granted; blockid_consent_v=2" });
    expect(row().sessionId).toBeNull();
  });

  it("a bot that copies the consent cookie gets no id", async () => {
    const res = await post({ k: "view", p: "/", w: 1 }, { cookie: "blockid_consent=granted; blockid_consent_v=2" });
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("POST /api/visit — before Privacy v2.7 takes effect", () => {
  beforeEach(() => void vi.setSystemTime(new Date("2027-01-16T12:59:59Z")));

  it("counts the visit, but sets no cookie and names nobody", async () => {
    user.mockResolvedValue({ id: USER, email: "a@example.com", role: "user" });
    const res = await post({ k: "view", p: "/dashboard" }, { cookie: `blockid_session=t; blockid_consent=granted; blockid_consent_v=2; blockid_vid=${VID}` });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(row()).toMatchObject({ userId: null, sessionId: expect.stringMatching(/^[0-9a-f]{32}$/), params: { signed_in: true, identity: "day" } });
    expect(row().params.visitor_id).toBeUndefined();
    expect(link).toHaveBeenCalledWith(expect.objectContaining({ visitorId: null }));
  });

  it("Accept sets nothing yet; the next visit after the date does", async () => {
    const c = { cookie: "blockid_consent=granted; blockid_consent_v=2" };
    expect((await post({ k: "consent" }, c)).headers.get("set-cookie")).toBeNull();
    vi.setSystemTime(new Date("2027-01-16T13:00:00Z"));
    expect((await post({ k: "view", p: "/" }, c)).headers.get("set-cookie")).toMatch(/^blockid_vid=/);
  });
});

describe("an Accept from the old banner", () => {
  const old = { cookie: "blockid_consent=granted" };
  const ask = async (extra: Record<string, string>) => (await GET(new Request("https://blockid.au/api/visit", { headers: headers(extra) }))).json();

  it("sets no cookie, and the browser is told to ask", async () => {
    const res = await post({ k: "view", p: "/" }, old);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(row().params).toMatchObject({ identity: "day" });
    expect(await ask(old)).toEqual({ ask: true });
    expect(await ask({})).toEqual({ ask: false });
  });

  it("nobody is asked while capture is off, whatever the date", async () => {
    vi.stubEnv("G42_IDENTITY_CAPTURE", "");
    expect(await ask(old)).toEqual({ ask: false });
    const res = await post({ k: "view", p: "/" }, { cookie: "blockid_consent=granted; blockid_consent_v=2" });
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("POST /api/visit — engagement and intake", () => {
  it("clamps and rounds engagement; nothing for zero seconds", async () => {
    await post({ k: "engaged", p: "/", s: 99_999, d: 250 });
    expect(row()).toMatchObject({ name: "page_engaged", params: { path: "/", seconds: 1_800, scroll_pct: 100 } });
    emit.mockReset();
    expect((await post({ k: "engaged", p: "/", s: 0.2, d: 10 })).status).toBe(204);
    expect(emit).not.toHaveBeenCalled();
  });

  it("accepts only what the browser alone can know", async () => {
    await post({ k: "intake", surface: "home_hero", kind: "text", outcome: "started" });
    expect(row()).toMatchObject({ name: "intake_attempt", params: { surface: "home_hero", input_kind: "text", outcome: "started" } });
    for (const bad of [
      { k: "intake", surface: "signup", kind: "text", outcome: "started" },
      { k: "intake", surface: "analyze", kind: "text", outcome: "completed" },
      { k: "intake", surface: "analyze", kind: "text", outcome: "rejected", reason: "my secret idea" },
    ]) expect((await post(bad)).status).toBe(400);
  });
});

describe("POST /api/visit — refusals", () => {
  it.each([
    ["another site", { "sec-fetch-site": "cross-site" }],
    ["a sibling subdomain", { "sec-fetch-site": "same-site" }],
    ["no browser headers at all", { "sec-fetch-site": "" }],
    ["an opaque origin", { "sec-fetch-site": "", origin: "null" }],
  ])("%s → 403", async (_n, extra) => {
    expect((await post({ k: "view", p: "/" }, extra)).status).toBe(403);
    expect(emit).not.toHaveBeenCalled();
  });

  it("an older browser is known by its Origin", async () => {
    expect((await post({ k: "view", p: "/" }, { "sec-fetch-site": "", origin: "https://blockid.au" })).status).toBe(204);
  });

  it("bad JSON 400, big body 413, flood 429", async () => {
    expect((await post("{nope")).status).toBe(400);
    expect((await post({ k: "view", p: "https://x" })).status).toBe(400);
    expect((await post("x".repeat(MAX_BODY_BYTES + 1))).status).toBe(413);
    let last = 0;
    for (let i = 0; i <= RATE_MAX; i++) last = (await post({ k: "consent" })).status;
    expect(last).toBe(429);
  });
});
