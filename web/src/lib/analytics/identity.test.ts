import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const upsert = vi.fn(async (..._a: unknown[]): Promise<{ error: { code: string; message: string } | null }> => ({ error: null }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => ({ from: (t: string) => ({ upsert: (...a: unknown[]) => upsert(t, ...a) }) }) }));

import { cleanEmail, identityCaptureOn, identityLevel, linkIdentity, resetIdentityState, visitorIdFromHeaders } from "./identity";

const VID = "3f1c1c1e-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const cookies = (c: string, extra: Record<string, string> = {}) => new Headers({ cookie: c, ...extra });

// After Privacy v2.7 took effect; the gate itself is tested below.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-02-01T00:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("identityCaptureOn — the date starts it, the switch only stops it", () => {
  const BEFORE = new Date("2027-01-09T12:59:59.999Z");
  const AT = new Date("2027-01-09T13:00:00Z"); // 10 January, 00:00 Sydney
  it.each([undefined, "", "on", "true", "1", "force"])("G42_IDENTITY_CAPTURE=%s never starts it early", (v) => {
    if (v !== undefined) vi.stubEnv("G42_IDENTITY_CAPTURE", v);
    expect(identityCaptureOn(BEFORE)).toBe(false);
  });
  it("on from the instant itself; off for any stop value", () => {
    expect(identityCaptureOn(AT)).toBe(true);
    for (const v of ["off", " OFF ", "0", "false", "no", "stop"]) {
      vi.stubEnv("G42_IDENTITY_CAPTURE", v);
      expect(identityCaptureOn(AT)).toBe(false);
    }
  });
  it("before the date a planted cookie is ignored and no link is written", async () => {
    vi.setSystemTime(BEFORE);
    upsert.mockClear();
    expect(visitorIdFromHeaders(cookies(`blockid_consent=granted; blockid_vid=${VID}`))).toBeNull();
    await linkIdentity({ visitorId: VID, userId: USER });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("visitorIdFromHeaders — consent decides, not the cookie", () => {
  it("needs consent on file, no opt-out signal, and a well-formed id", () => {
    expect(visitorIdFromHeaders(cookies(`blockid_consent=granted; blockid_vid=${VID}`))).toBe(VID);
    expect(visitorIdFromHeaders(cookies(`blockid_vid=${VID}`))).toBeNull();
    expect(visitorIdFromHeaders(cookies(`blockid_consent=denied; blockid_vid=${VID}`))).toBeNull();
    expect(visitorIdFromHeaders(cookies(`blockid_consent=granted; blockid_vid=${VID}`, { "sec-gpc": "1" }))).toBeNull();
    expect(visitorIdFromHeaders(cookies("blockid_consent=granted; blockid_vid=me@example.com"))).toBeNull();
  });
  it("levels", () => {
    expect(identityLevel(USER, VID)).toBe("account");
    expect(identityLevel(null, VID)).toBe("visitor");
    expect(identityLevel(null, null)).toBe("day");
  });
  it("cleanEmail", () => {
    expect(cleanEmail(" A@Example.com ")).toBe("a@example.com");
    for (const v of ["nope", "a b@c.d", null, `${"x".repeat(260)}@a.co`]) expect(cleanEmail(v)).toBeNull();
  });
});

describe("linkIdentity", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    resetIdentityState();
    upsert.mockReset().mockResolvedValue({ error: null });
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("writes nothing without a visitor id", async () => {
    await linkIdentity({ visitorId: null, userId: USER, email: "a@example.com" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("upserts one row per (visitor, account, e-mail), once a day, never resetting first_seen_at", async () => {
    const day = new Date("2027-01-12T02:00:00Z");
    await linkIdentity({ visitorId: VID, userId: USER, email: "A@example.com" }, day);
    await linkIdentity({ visitorId: VID, userId: USER, email: "a@example.com" }, day);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(
      "customer_identities",
      { visitor_id: VID, user_id: USER, email: "a@example.com", last_seen_at: day.toISOString() },
      { onConflict: "visitor_id,user_id,email" },
    );
    await linkIdentity({ visitorId: VID, userId: USER, email: "a@example.com" }, new Date("2027-01-13T02:00:00Z"));
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it("a missing table is silent and is not asked again for a while", async () => {
    upsert.mockResolvedValue({ error: { code: "PGRST205", message: "Could not find the table" } });
    await linkIdentity({ visitorId: VID, userId: USER });
    await linkIdentity({ visitorId: VID, email: "a@example.com" });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("any other failure is logged by code only, and a throw is swallowed", async () => {
    upsert.mockResolvedValueOnce({ error: { code: "23514", message: "Failing row contains (a@example.com)" } });
    await linkIdentity({ visitorId: VID, email: "a@example.com" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("a@example.com");
    upsert.mockRejectedValueOnce(new Error("socket a@example.com"));
    await expect(linkIdentity({ visitorId: VID, email: "a@example.com" })).resolves.toBeUndefined();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("a@example.com");
  });
});
