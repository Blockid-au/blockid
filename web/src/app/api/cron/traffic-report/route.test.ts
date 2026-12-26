// G42-B — both daily e-mails: one recipient, same window, same numbers; ?dry=1
// sends nothing; unauthorised calls read nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.ADMIN_EMAIL = "boss@site.invalid"; // read when the routes load
  return { send: vi.fn(), db: vi.fn(), authed: vi.fn() };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: m.send }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => m.db() }));
vi.mock("@/lib/security/cron-auth", () => ({ isCronAuthorised: () => m.authed() }));
vi.mock("@/lib/google-analytics", () => ({ isGAConfigured: () => false, getGA4Report: vi.fn() }));
vi.mock("@/lib/ai-client", () => ({ getAIBudgetStatus: () => ({ spent: 0, limit: 0, percent: 0, month: "2026-12", calls: 0 }), callAIForUpgrade: async () => ({ text: "" }) }));
vi.mock("@/lib/agents/upgrade-summary", () => ({ readAgentUpgradeActivity: async () => [] }));

import { fakeDb } from "@/lib/admin/traffic/fake-db";
import { POST as numbers } from "./route";
import { GET as operations } from "../daily-admin-report/route";

const TABLES = {
  app_users: [
    { id: "u1", email: "jo@acme.io", plan: "free", created_at: "2026-07-01T00:00:00Z" },
    { id: "q", email: "qa-1@blockid.au", plan: "growth", created_at: "2026-07-01T00:00:00Z" },
  ],
  revenue_events: [], guest_analyses: [], report_orders: [], analyses: [], assembled_reports: [], funding_reports: [], ai_runs: [], projects: [], free_report_grants: [], analytics_events: [], credit_transactions: [], user_feedback: [],
};
const req = (q = "") => new Request(`http://x/api/cron/r${q}`, { method: "POST" });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-25T22:43:00Z"), toFake: ["Date"] });
  m.send.mockReset().mockResolvedValue({ ok: true, id: "1" });
  m.authed.mockReset().mockReturnValue(true);
  m.db.mockReset().mockReturnValue(fakeDb(TABLES));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("daily e-mails", () => {
  it("401 without the cron secret, before any read", async () => {
    m.authed.mockReturnValue(false);
    expect((await numbers(req())).status).toBe(401);
    expect((await operations(req())).status).toBe(401);
    expect(m.db).not.toHaveBeenCalled();
  });
  it("same window and numbers in both; each sends one e-mail to the admin address", async () => {
    const a = await (await numbers(req())).json();
    vi.setSystemTime(new Date("2026-12-25T22:30:00Z"));
    const b = await (await operations(req())).json();
    expect(b.ok).toBe(true);
    expect(a.until).toBe("2026-12-25T22:00:00.000Z");
    expect(b.metrics.until).toBe(a.until);
    expect(b.metrics.numbers).toEqual(a.numbers);
    expect(m.send.mock.calls.map(([x]) => x.to)).toEqual(["boss@site.invalid", "boss@site.invalid"]);
    expect(m.send.mock.calls[0][0].html).toContain("1 customer accounts");
  });
  it("?dry=1 renders and sends nothing", async () => {
    for (const r of [await numbers(req("?dry=1")), await operations(req("?dry=1"))]) {
      expect(await r.json()).toMatchObject({ ok: true, dry: true, html: expect.stringContaining("BlockID") });
    }
    expect(m.send).not.toHaveBeenCalled();
  });
});
