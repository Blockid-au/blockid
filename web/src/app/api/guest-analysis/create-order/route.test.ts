// Colocated vitest for POST /api/guest-analysis/create-order — G35 D26.
//
// flag off → the A$3 One-Click SKU exactly as before (a `tier` → 403);
// flag on  → the Full Business Report (A$9.99, G37 D33; a missing tier =
//            Full, Snapshot → 400 not_on_sale), v5 Stripe Price, amount + tier
//            stamped on the guest row (report_data.payg), metadata.sku = the
//            v5 SKU, ATO invoice; Verified needs sign-in (400). G37: typed
//            descriptions, signed-in buyers (account address + user_id), the
//            session-bound success URL and the D36 follow-up flag.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: () => null }));

const { createSessionMock, priceMap } = vi.hoisted(() => ({
  createSessionMock: vi.fn(),
  priceMap: { one_click_report: "price_one_click_A3" } as Record<string, string | undefined>,
}));
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: () => true,
  getStripe: () => ({ checkout: { sessions: { create: (p: unknown) => createSessionMock(p) } } }),
  STRIPE_PRICE_MAP: priceMap,
}));

import { PaygFakeDb } from "@/lib/pricing/payg-fake-db.fixture";
let db: PaygFakeDb;
vi.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => true, getSupabaseAdmin: () => db }));

const paygConfig = { current: { payg_enabled: false } as Record<string, unknown> };
vi.mock("@/lib/pricing/payg-flag", async () => {
  const { PAYG_CONFIG_DEFAULTS } = await import("@/lib/pricing/v5-payg");
  return { readPaygConfig: async () => ({ ...PAYG_CONFIG_DEFAULTS, ...paygConfig.current }) };
});

const getCurrentUserMock = vi.hoisted(() => vi.fn(async () => null as null | { id: string; email: string }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => getCurrentUserMock() }));

// G37 F1-2: the path resolver (its own suite covers traversal / symlinks on disk).
const resolveUploadMock = vi.hoisted(() => vi.fn(async (_p: unknown) => null as string | null));
vi.mock("@/lib/guest-analysis/upload-path", () => ({ resolveGuestUploadPath: (p: unknown) => resolveUploadMock(p) }));

import { POST } from "./route";

type SessionParams = {
  line_items: unknown;
  metadata: Record<string, unknown>;
  invoice_creation: { invoice_data: { custom_fields: Array<Record<string, unknown>>; description: string } };
};

const GOOD = { email: "founder@example.com", inputType: "website_url", inputValue: "https://acme.com.au" };
const req = (b: unknown) => new Request("http://localhost/api/guest-analysis/create-order", { method: "POST", body: JSON.stringify(b) });

beforeEach(() => {
  vi.clearAllMocks();
  db = new PaygFakeDb({ guest_analyses: [] });
  paygConfig.current = { payg_enabled: false };
  createSessionMock.mockResolvedValue({ id: "cs_g", url: "https://checkout.stripe.com/c/pay/cs_g" });
  process.env.STRIPE_PRICE_REPORT_SNAPSHOT = "price_snap";
  process.env.STRIPE_PRICE_REPORT_FULL = "price_full";
});

describe("POST /api/guest-analysis/create-order", () => {
  it("flag off: A$3 One-Click SKU, no tier stamp, invoice kept", async () => {
    const res = await POST(req(GOOD));
    expect(res.status).toBe(200);
    const row = db.rows("guest_analyses")[0];
    expect(row).toMatchObject({ amount_paid_aud_cents: 300, status: "pending", stripe_session_id: "cs_g" });
    expect(row.report_data).toBeUndefined();
    const [p] = createSessionMock.mock.calls[0] as [SessionParams];
    expect(p.line_items).toEqual([{ price: "price_one_click_A3", quantity: 1 }]);
    expect(p.metadata).toEqual({ scope: "guest_analysis", guest_analysis_id: row.id, sku: "sku_one_click_report_3aud", email: "founder@example.com", input_type: "website_url" });
    expect(p.invoice_creation.invoice_data.custom_fields[0]).toMatchObject({ name: "Seller ABN" });
  });

  it("flag off: a tier is refused (403) before any row or session", async () => {
    const res = await POST(req({ ...GOOD, tier: "full" }));
    expect(res.status).toBe(403);
    expect(db.rows("guest_analyses")).toHaveLength(0);
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  it("flag on: full → report_full at price_full (999 cents), tier stamped on report_data.payg", async () => {
    paygConfig.current = { payg_enabled: true };
    const res = await POST(req({ ...GOOD, tier: "full" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ tier: "full", sku: "report_full", amountCents: 999 });
    const row = db.rows("guest_analyses")[0];
    expect(row).toMatchObject({ amount_paid_aud_cents: 999, report_data: { payg: { tier: "full", sku: "report_full", pricing_version: "v5" } } });
    const [p] = createSessionMock.mock.calls[0] as [SessionParams];
    expect(p.line_items).toEqual([{ price: "price_full", quantity: 1 }]);
    expect(p.metadata).toMatchObject({ scope: "guest_analysis", sku: "report_full", bid_tier: "full", pricing_version: "v5" });
    expect(p.metadata.follow_up_consent).toBeUndefined();
    expect(p.invoice_creation.invoice_data.description).toContain("BlockID Report");
  });

  it("G37: a missing tier is the Full report; Snapshot is not on sale; Verified needs sign-in", async () => {
    paygConfig.current = { payg_enabled: true };
    const none = await POST(req(GOOD));
    expect(none.status).toBe(200);
    expect(await none.json()).toMatchObject({ sku: "report_full", amountCents: 999 });
    const snap = await POST(req({ ...GOOD, tier: "snapshot" }));
    expect(snap.status).toBe(400);
    expect(await snap.json()).toMatchObject({ code: "not_on_sale" });
    const v = await POST(req({ ...GOOD, tier: "verified" }));
    expect(v.status).toBe(400);
    expect(await v.json()).toMatchObject({ code: "sign_in_required" });
    expect(db.rows("guest_analyses")).toHaveLength(1);
  });

  it("G37: the success URL carries the order id and Stripe's session placeholder", async () => {
    paygConfig.current = { payg_enabled: true };
    await POST(req(GOOD));
    const row = db.rows("guest_analyses")[0];
    const [p] = createSessionMock.mock.calls[0] as [SessionParams & { success_url: string; cancel_url: string }];
    expect(p.success_url).toBe(`http://localhost/one-click-report/success?order=${row.id}&session_id={CHECKOUT_SESSION_ID}`);
    expect(p.cancel_url).toContain("/analyze?tier=paid&canceled=1");
  });

  it("G37: a typed description is sold as the Full report (validated, stored as input_value)", async () => {
    paygConfig.current = { payg_enabled: true };
    const description = "We build rostering software for regional aged-care providers, sold per site per month.";
    const res = await POST(req({ email: "founder@example.com", inputType: "description", description }));
    expect(res.status).toBe(200);
    const row = db.rows("guest_analyses")[0];
    expect(row).toMatchObject({ input_type: "description", input_value: description, input_filename: null, amount_paid_aud_cents: 999 });
    const [p] = createSessionMock.mock.calls[0] as [SessionParams];
    expect(p.metadata).toMatchObject({ input_type: "description", sku: "report_full" });
  });

  it("G37: a too-short or URL-only description is 400; flag OFF refuses descriptions (403)", async () => {
    paygConfig.current = { payg_enabled: true };
    expect((await POST(req({ email: "a@example.com", inputType: "description", description: "too short" }))).status).toBe(400);
    expect((await POST(req({ email: "a@example.com", inputType: "description", description: "https://acme.com.au" }))).status).toBe(400);
    paygConfig.current = { payg_enabled: false };
    const off = await POST(req({ email: "a@example.com", inputType: "description", description: "We build rostering software for regional aged-care providers." }));
    expect(off.status).toBe(403);
    expect(db.rows("guest_analyses")).toHaveLength(0);
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  it("G37: a signed-in buyer pays with the account address; the order is theirs from the start", async () => {
    paygConfig.current = { payg_enabled: true };
    getCurrentUserMock.mockResolvedValueOnce({ id: "user-7", email: "Member@Example.com" });
    const res = await POST(req({ ...GOOD, email: "someone-else@example.com" }));
    expect(res.status).toBe(200);
    const row = db.rows("guest_analyses")[0];
    expect(row).toMatchObject({ email: "member@example.com", user_id: "user-7", report_data: { payg: { user_id: "user-7" } } });
    const [p] = createSessionMock.mock.calls[0] as [SessionParams & { customer_email: string }];
    expect(p.customer_email).toBe("member@example.com");
    expect(p.metadata).toMatchObject({ user_id: "user-7", email: "member@example.com" });
  });

  it("G37 D36: only a strict { consent: true } stamps the follow-up version on the session (never recorded here)", async () => {
    paygConfig.current = { payg_enabled: true };
    await POST(req({ ...GOOD, followUp: { consent: true } }));
    await POST(req({ ...GOOD, followUp: { consent: "yes" } }));
    const [[a], [b]] = createSessionMock.mock.calls as Array<[SessionParams]>;
    expect(a.metadata.follow_up_consent).toBe("2026-12-12.v3");
    expect(b.metadata.follow_up_consent).toBeUndefined();
  });

  it("flag on without the v5 Price → 503", async () => {
    paygConfig.current = { payg_enabled: true };
    delete process.env.STRIPE_PRICE_REPORT_FULL;
    const res = await POST(req({ ...GOOD, tier: "full" }));
    expect(res.status).toBe(503);
    expect(db.rows("guest_analyses")).toHaveLength(0);
  });

  describe("G37 F1-2: pitch_file inputValue must be a real guest upload", () => {
    const UPLOAD = "/tmp/guest-uploads/1765500000000-0123456789abcdef0123456789abcdef.pdf";

    it.each(["/etc/passwd", "/tmp/anything.pdf", "/tmp/guest-uploads/../../etc/passwd", UPLOAD])(
      "%s refused by the resolver → 400, no row, no Stripe session",
      async (inputValue) => {
        paygConfig.current = { payg_enabled: true };
        resolveUploadMock.mockResolvedValueOnce(null);
        const res = await POST(req({ email: "founder@example.com", inputType: "pitch_file", inputValue, inputFilename: "deck.pdf" }));
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "invalid_upload" });
        expect(resolveUploadMock).toHaveBeenCalledWith(inputValue);
        expect(db.rows("guest_analyses")).toHaveLength(0);
        expect(createSessionMock).not.toHaveBeenCalled();
      },
    );

    it("a verified upload goes through", async () => {
      paygConfig.current = { payg_enabled: true };
      resolveUploadMock.mockResolvedValueOnce(UPLOAD);
      const res = await POST(req({ email: "founder@example.com", inputType: "pitch_file", inputValue: UPLOAD, inputFilename: "deck.pdf" }));
      expect(res.status).toBe(200);
      expect(db.rows("guest_analyses")[0]).toMatchObject({ input_type: "pitch_file", input_value: UPLOAD });
    });
  });
});
