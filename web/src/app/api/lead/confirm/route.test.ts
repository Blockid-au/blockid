// G37 F2-1 — POST /api/lead/confirm: the double opt-in button. Valid token →
// express consent (contact_form, v2) for the lead's address + the lead flips
// to contact_form with consent_at; anything else records nothing.

import { beforeEach, describe, expect, it, vi } from "vitest";

const recordMarketingConsent = vi.fn<(a: Record<string, unknown>) => Promise<boolean>>();
vi.mock("@/lib/consent", () => ({ recordMarketingConsent: (a: Record<string, unknown>) => recordMarketingConsent(a) }));

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  rows: [] as Row[],
  updates: [] as Array<{ patch: Row; id: unknown }>,
  filters: [] as Array<[string, unknown]>,
}));
vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: (col: string, v: unknown) => {
          db.filters.push([col, v]);
          return chain;
        },
        limit: async () => ({ data: db.rows.filter((r) => (r.payload as Row)?.consent_nonce === db.filters.at(-1)?.[1]), error: null }),
        update: (patch: Row) => ({
          eq: async (_c: string, id: unknown) => {
            db.updates.push({ patch, id });
            return { error: null };
          },
        }),
      };
      return chain;
    },
  }),
}));

import { POST } from "./route";
import { mintContactConsentToken, newContactConsentNonce } from "@/lib/leads/contact-consent-token";

const SECRET = "test-secret-0123456789abcdef";

function post(token: string | null) {
  const body = new URLSearchParams();
  if (token !== null) body.set("token", token);
  return POST(
    new Request("https://blockid.au/api/lead/confirm", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "ua" },
      body,
    }),
  );
}

function status(res: Response): string | null {
  return new URL(res.headers.get("location")!).searchParams.get("status");
}

beforeEach(() => {
  process.env.REPORT_LINK_SECRET = SECRET;
  process.env.NEXT_PUBLIC_SITE_URL = "https://blockid.au";
  recordMarketingConsent.mockReset().mockResolvedValue(true);
  db.rows = [];
  db.updates = [];
  db.filters = [];
});

describe("POST /api/lead/confirm", () => {
  it("valid token → express consent for the lead's address, lead flipped to contact_form, nonce spent, 303 done", async () => {
    const nonce = newContactConsentNonce();
    db.rows = [
      {
        id: "L1",
        email: "Jo@Acme.io",
        interest: "demo",
        topic: "demo",
        consent_method: "contact_form_pending",
        payload: { consent: false, consent_requested: true, consent_method: "contact_form_pending", consent_version: "2026-12-12.v2", consent_nonce: nonce, message: "m" },
      },
    ];
    const res = await post(mintContactConsentToken(nonce));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://blockid.au/contact/keep-posted?status=done");
    expect(db.filters[0]).toEqual(["payload->>consent_nonce", nonce]);
    expect(recordMarketingConsent).toHaveBeenCalledTimes(1);
    expect(recordMarketingConsent.mock.calls[0]![0]).toMatchObject({
      email: "jo@acme.io",
      granted: true,
      method: "contact_form",
      version: "2026-12-12.v2",
      detail: { interest: "demo", topic: "demo" },
    });
    expect(db.updates).toHaveLength(1);
    const { patch, id } = db.updates[0]!;
    expect(id).toBe("L1");
    expect(patch).toMatchObject({ consent_method: "contact_form" });
    expect(typeof patch.consent_at).toBe("string");
    const payload = patch.payload as Row;
    expect(payload).toMatchObject({ consent: true, consent_method: "contact_form", message: "m" });
    expect(payload.consent_nonce).toBeUndefined();
  });

  it("an already-confirmed lead (no longer pending) → used, nothing recorded", async () => {
    const nonce = newContactConsentNonce();
    db.rows = [{ id: "L1", email: "jo@acme.io", consent_method: "contact_form", payload: { consent_nonce: nonce, consent_method: "contact_form" } }];
    const res = await post(mintContactConsentToken(nonce));
    expect(status(res)).toBe("used");
    expect(recordMarketingConsent).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0);
  });

  it("unknown nonce → used; tampered / missing token → invalid; expired → expired — never a consent", async () => {
    expect(status(await post(mintContactConsentToken(newContactConsentNonce())))).toBe("used");
    const t = mintContactConsentToken(newContactConsentNonce())!;
    expect(status(await post(t.slice(0, -2) + "xx"))).toBe("invalid");
    expect(status(await post(null))).toBe("invalid");
    const old = mintContactConsentToken(newContactConsentNonce(), { now: Date.now() - 30 * 86_400_000 });
    expect(status(await post(old))).toBe("expired");
    expect(recordMarketingConsent).not.toHaveBeenCalled();
  });
});
