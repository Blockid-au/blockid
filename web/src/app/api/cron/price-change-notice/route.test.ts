import { beforeEach, describe, expect, it, vi } from "vitest";

const supabaseConfigured = vi.fn(() => false);
vi.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => supabaseConfigured(), getSupabaseAdmin: () => null }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(), complianceFooter: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ getStripe: () => null }));
vi.mock("@/lib/plans-db", () => ({ getPlanCached: vi.fn(async () => null) }));

import { POST } from "./route";

const SECRET = "test-cron-secret";
const DAY_MS = 86_400_000;

function call(body: unknown, auth = true): Promise<Response> {
  return POST(
    new Request("http://x/api/cron/price-change-notice", {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { "x-cron-secret": SECRET } : {}) },
      body: JSON.stringify(body),
    }),
  );
}

function isoIn(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString();
}

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  supabaseConfigured.mockReturnValue(false);
});

describe("/api/cron/price-change-notice", () => {
  it("401 without the cron secret", async () => {
    expect((await call({}, false)).status).toBe(401);
  });

  it("400 when plan, price or date is missing or malformed", async () => {
    expect((await call({ planId: "investor_angel", newPriceCents: 8900 })).status).toBe(400);
    expect((await call({ planId: "Bad Id", newPriceCents: 8900, effectiveFrom: isoIn(40) })).status).toBe(400);
    expect((await call({ planId: "investor_angel", newPriceCents: 89.5, effectiveFrom: isoIn(40) })).status).toBe(400);
  });

  it("422 when the new price would apply in less than 30 days (Terms cl. 4)", async () => {
    const res = await call({ planId: "investor_angel", newPriceCents: 8900, effectiveFrom: isoIn(29) });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "effective_from_less_than_30_days_away" });
  });

  it("passes validation with ≥ 30 days (then needs the database)", async () => {
    const res = await call({ planId: "investor_angel", newPriceCents: 8900, effectiveFrom: isoIn(31) });
    expect(res.status).toBe(503);
  });
});
