// G42-B — /admin/traffic, /admin/customers and its detail page: admin gate,
// render on empty / full data, escaped content, light template.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToReadableStream } from "react-dom/server";
import { darkSurfaceOffences } from "@/design/light-markup";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/traffic",
  redirect: (u: string) => {
    throw new Error(`REDIRECT:${u}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
const m = vi.hoisted(() => ({ user: vi.fn(), db: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => m.user(), ADMIN_EMAIL: "boss@site.invalid" }));
vi.mock("@/lib/reseller/require-admin", () => ({ isAdmin: (u: { role?: string }) => u.role === "admin" }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => m.db() }));
vi.mock("@/lib/google-analytics", () => ({ isGAConfigured: () => true, getGA4Report: async () => null }));
vi.mock("@/lib/audit", () => ({ appendAudit: (...a: unknown[]) => m.audit(...a) }));

import { fakeDb } from "@/lib/admin/traffic/fake-db";
import { customerKey } from "@/lib/admin/customers/build";
import TrafficPage from "./page";
import CustomersPage from "../customers/page";
import CustomerPage from "../customers/[key]/page";
import { filterCustomers } from "../customers/customers-table";

const TABLES: Record<string, Record<string, unknown>[]> = {
  app_users: [], revenue_events: [], guest_analyses: [], report_orders: [], assembled_reports: [], funding_reports: [], ai_runs: [], projects: [], free_report_grants: [], sessions: [], leads: [],
  analyses: [{ id: "a1", created_at: new Date(Date.now() - 3_600_000).toISOString(), user_id: null, input_kind: "idea_text", input_text: "<script>alert(1)</script>", full_report_status: "done", full_report_email: "jo@acme.io" }],
  analytics_events: [],
};
const ADMIN = { id: "adm", email: "boss@site.invalid", role: "admin", displayName: null };
const html = async (el: React.ReactElement) => {
  const s = await renderToReadableStream(el);
  await s.allReady;
  return new Response(s).text();
};
const detail = (key: string, content?: string) => CustomerPage({ params: Promise.resolve({ key }), searchParams: Promise.resolve({ content }) });

beforeEach(() => {
  m.user.mockReset().mockResolvedValue(ADMIN);
  m.audit.mockReset().mockResolvedValue({});
  m.db.mockReset().mockReturnValue(fakeDb(TABLES));
});

describe("gate", () => {
  it.each([
    ["traffic", () => TrafficPage({}), "/admin/traffic"],
    ["customers", () => CustomersPage(), "/admin/customers"],
    ["customer", () => detail(customerKey("jo@acme.io"), "1"), "/admin/customers"],
  ])("%s: signed out → login, not admin → /admin, and nothing is read", async (_n, open, next) => {
    m.user.mockResolvedValue(null);
    await expect(open()).rejects.toThrow(`REDIRECT:/auth/login?next=${next}`);
    m.user.mockResolvedValue({ ...ADMIN, role: "user" });
    await expect(open()).rejects.toThrow("REDIRECT:/admin");
    expect(m.db).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("/admin/traffic", () => {
  it("before tracking: says so, shows no zero visits, keeps submissions; GA labelled", async () => {
    const out = await html(await TrafficPage({}));
    expect(darkSurfaceOffences(out)).toEqual([]);
    expect(out.match(/<h1\b/g)).toHaveLength(1);
    expect(out).toContain("Visit tracking has not recorded anything yet");
    expect(out).toContain("Not enabled yet");
    expect(out).toContain("consented visitors only");
    expect(out).toContain("Google Analytics did not answer");
  });
  it("with visits: charts, table view, identity shares, escaped paths", async () => {
    const ev = (path: string, i: number) => ({ id: `e${i}`, ts: new Date(Date.now() - (10 - i) * 60_000).toISOString(), event_name: "page_view", source: "web", user_id: null, session_id: "s", params: { path, traffic: "human", identity: "day" } });
    m.db.mockReturnValue(fakeDb({ ...TABLES, analytics_events: [ev("/", 1), ev("/<b>x</b>", 2)] }));
    const out = await html(await TrafficPage({ searchParams: Promise.resolve({ range: "24h" }) }));
    expect(out).toContain("Not recognisable on another day");
    expect(out).toContain("Show as a table");
    expect(out).not.toContain("<b>x</b>");
    expect(out).toContain("Visit tracking began");
  });
  it("no database: unavailable, not 0", async () => {
    m.db.mockReturnValue(null);
    expect(await html(await TrafficPage({}))).toContain("the database is not configured");
  });
});

describe("/admin/customers", () => {
  it("lists historical customers and says what is not enabled", async () => {
    const out = await html(await CustomersPage());
    expect(darkSurfaceOffences(out)).toEqual([]);
    expect(out).toContain("jo@acme.io");
    expect(out).toContain("Stored form submissions: not enabled yet.");
    expect(out).toContain("Page views: not enabled yet.");
    expect(out).not.toContain("alert(1)");
  });
  it("detail hides content until asked, then audits and escapes it", async () => {
    const key = customerKey("jo@acme.io");
    const closed = await html(await detail(key));
    expect(closed).toContain("Show what they submitted");
    expect(closed).not.toContain("alert(1)");
    expect(m.audit).not.toHaveBeenCalled();
    const open = await html(await detail(key, "1"));
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(open).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(open).not.toContain("<script>alert(1)");
    m.audit.mockRejectedValue(new Error("x"));
    const refused = await html(await detail(key, "1"));
    expect(refused).toContain("stays hidden");
    expect(refused).not.toContain("alert(1)");
  });
  it("unknown and malformed keys are 404", async () => {
    await expect(detail("0".repeat(24))).rejects.toThrow("NOT_FOUND");
    await expect(detail("not-a-key")).rejects.toThrow("NOT_FOUND");
  });
  it("filters by text, visits, last seen and action", () => {
    const base = { key: "k", account: true, plan: "free", activeDays: 1, firstSeen: "2026-12-01T00:00:00Z", source: null, country: null, pageViews: 0, paidCents: 0 };
    const rows = [
      { ...base, email: "a@a.io", status: "returning" as const, lastSeen: "2026-12-25T00:00:00Z", submissions: 1, payments: 1 },
      { ...base, email: "b@b.io", status: "new" as const, lastSeen: "2026-12-01T00:00:00Z", submissions: 0, payments: 0 },
    ];
    const now = Date.parse("2026-12-26T00:00:00Z");
    const got = (o: object) => filterCustomers(rows, { text: "", status: "all", seen: "all", did: "all", ...o }, now).map((r) => r.email);
    expect(got({})).toHaveLength(2);
    expect(got({ text: "B@B" })).toEqual(["b@b.io"]);
    expect(got({ status: "returning" })).toEqual(["a@a.io"]);
    expect(got({ seen: "7" })).toEqual(["a@a.io"]);
    expect(got({ did: "not_submitted" })).toEqual(["b@b.io"]);
    expect(got({ did: "paid" })).toEqual(["a@a.io"]);
  });
});
