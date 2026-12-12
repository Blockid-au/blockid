// G37 D36 — sign-in follow-up consent: strict parsing, the magic-link nonce
// binding (only the browser that ticked the box), and what gets recorded
// after sign-in (consent row via recordMarketingConsent + one leads row,
// with the 0480 fallback).

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const consent = vi.hoisted(() => ({ record: vi.fn<(a: Record<string, unknown>) => Promise<boolean>>() }));
vi.mock("@/lib/consent", () => ({ recordMarketingConsent: (a: Record<string, unknown>) => consent.record(a) }));

const db = vi.hoisted(() => ({ inserts: [] as Array<Record<string, unknown>>, errors: [] as unknown[] }));
vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        db.inserts.push(row);
        return { error: db.errors.shift() ?? null };
      },
    }),
  }),
}));

import {
  followUpCookieOptions,
  followUpFromMagicLink,
  parseFollowUp,
  pendingFollowUp,
  recordSignInFollowUp,
} from "./follow-up-consent";

beforeEach(() => {
  consent.record.mockReset().mockResolvedValue(true);
  db.inserts.length = 0;
  db.errors = [];
});

const request = new Request("https://blockid.au/auth/verify", { headers: { "user-agent": "UA", "x-forwarded-for": "203.0.113.5" } });

describe("parseFollowUp", () => {
  it("only a strict `consent: true` counts; interest is a closed set defaulting to demo", () => {
    expect(parseFollowUp({ consent: true, interest: "report" })).toEqual({ interest: "report" });
    expect(parseFollowUp({ consent: true, interest: "hack" })).toEqual({ interest: "demo" });
    expect(parseFollowUp({ consent: "true" })).toBeNull();
    expect(parseFollowUp({ consent: 1 })).toBeNull();
    expect(parseFollowUp(null)).toBeNull();
    expect(parseFollowUp("yes")).toBeNull();
  });
});

describe("followUpFromMagicLink — nonce binding", () => {
  const stored = pendingFollowUp({ interest: "content" }, "nonce-abc-123");

  it("stores the v2 wording version", () => {
    expect(stored).toEqual({ interest: "content", version: "2026-12-12.v2", nonce: "nonce-abc-123" });
  });

  it("matches only the same browser's cookie", () => {
    expect(followUpFromMagicLink(stored, "nonce-abc-123")).toEqual({ interest: "content" });
    expect(followUpFromMagicLink(stored, "nonce-abc-124")).toBeNull();
    expect(followUpFromMagicLink(stored, undefined)).toBeNull();
    expect(followUpFromMagicLink(stored, "")).toBeNull();
  });

  it("rejects malformed stored values", () => {
    expect(followUpFromMagicLink({ interest: "demo" }, "x")).toBeNull();
    expect(followUpFromMagicLink({ interest: "nope", nonce: "x" }, "x")).toBeNull();
    expect(followUpFromMagicLink("x", "x")).toBeNull();
  });

  it("cookie is HttpOnly, Lax, scoped to /auth/verify", () => {
    expect(followUpCookieOptions({ NODE_ENV: "production" })).toMatchObject({
      name: "blockid_followup",
      httpOnly: true,
      sameSite: "lax",
      path: "/auth/verify",
      secure: true,
    });
  });
});

describe("recordSignInFollowUp", () => {
  const user = { id: "u-9", email: " Jo@Acme.io ", displayName: "Jo Smith" };

  it("records consent (method, wording v2, interest) for the signed-in user and one leads row", async () => {
    await recordSignInFollowUp({ user, method: "magic_link", choice: { interest: "demo" }, request });
    expect(consent.record).toHaveBeenCalledTimes(1);
    expect(consent.record.mock.calls[0]![0]).toMatchObject({
      email: "jo@acme.io",
      userId: "u-9",
      granted: true,
      method: "magic_link",
      version: "2026-12-12.v2",
      ip: "203.0.113.5",
      ua: "UA",
      detail: { interest: "demo" },
    });
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0]).toMatchObject({
      email: "jo@acme.io",
      source: "signin_magic_link",
      interest: "demo",
      topic: "demo",
      status: "new",
      consent_method: "magic_link",
      name: "Jo Smith",
    });
    expect(db.inserts[0]!.payload).toMatchObject({ consent: true, consent_version: "2026-12-12.v2", user_id: "u-9" });
  });

  it("falls back to the 0001 leads shape before 0480", async () => {
    db.errors = [{ code: "PGRST204", message: "Could not find the 'interest' column of 'leads'" }];
    await recordSignInFollowUp({ user, method: "google", choice: { interest: "report" }, request });
    expect(db.inserts).toHaveLength(2);
    expect(Object.keys(db.inserts[1]!).sort()).toEqual(["email", "payload", "source"]);
    expect(db.inserts[1]!.source).toBe("signin_google");
  });

  it("never throws", async () => {
    consent.record.mockRejectedValueOnce(new Error("db down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordSignInFollowUp({ user, method: "google", choice: { interest: "demo" }, request })).resolves.toBeUndefined();
    err.mockRestore();
  });
});
