// G42-B — /admin/customers: who is one person, who came back, what they did;
// content opens only behind an audit row.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const audit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/audit", () => ({ appendAudit: audit }));

import { fakeDb } from "@/lib/admin/traffic/fake-db";
import { customerKey, type CustomerBook } from "./build";
import { contentFields, loadCustomers, openCustomerContent } from "./load";

const NOW = new Date("2026-12-26T03:00:00.000Z");
const HISTORIC = {
  app_users: [
    { id: "u1", email: "Jo@Acme.io", plan: "free", created_at: "2026-07-01T00:00:00Z", last_login_at: null },
    { id: "q1", email: "qa-live-1@blockid.au", plan: "free", created_at: "2026-07-01T00:00:00Z", last_login_at: null },
  ],
  revenue_events: [],
  guest_analyses: [{ id: "g1", created_at: "2026-10-05T15:24:00Z", email: "pay@er.io", status: "delivered", paid_amount_aud_cents: 300, stripe_session_id: "cs_live_1", stripe_payment_intent: "pi_1", input_value: "deck text" }],
  report_orders: [],
  analytics_events: [] as Record<string, unknown>[],
  analyses: [
    { id: "a1", created_at: "2026-08-02T00:00:00Z", user_id: "u1", input_kind: "website", full_report_status: "done", input_url: "https://acme.io", input_text: "<img src=x onerror=alert(1)>" },
    { id: "a2", created_at: "2026-12-11T00:00:00Z", user_id: null, input_kind: "website", full_report_status: "done", full_report_email: "new@one.io" },
    { id: "a3", created_at: "2026-09-11T00:00:00Z", user_id: null, input_kind: "idea_text", full_report_status: null },
  ],
  free_report_grants: [],
  sessions: [{ user_id: "u1", created_at: "2026-07-01T00:00:00Z", last_used_at: "2026-07-03T00:00:00Z", token: "SECRET" }],
  leads: [{ id: "l1", created_at: "2026-12-01T00:00:00Z", email: "x@y.io", source: "qa-test" }],
};
let seq = 0;
const page = (over: Record<string, unknown>, params: Record<string, unknown> = {}) => ({ id: `e${++seq}`, ts: "2026-12-25T01:00:00Z", event_name: "page_view", source: "web", user_id: null, ...over, params: { traffic: "human", path: "/pricing", ...params } });
const load = async (over: Record<string, Record<string, unknown>[] | { error: unknown }> = {}): Promise<{ book: CustomerBook; notes: string[] }> => {
  const r = await loadCustomers(fakeDb({ ...HISTORIC, ...over }), { now: NOW });
  if (r.book.state !== "ok") throw new Error(r.book.state);
  return { book: r.book.value, notes: r.notes.map((x) => `${x.source}: ${x.state}`) };
};
const find = (b: CustomerBook, email: string) => b.customers.find((c) => c.email === email);

beforeEach(() => {
  audit.mockReset().mockResolvedValue({});
});

describe("history before the new tables exist", () => {
  it("accounts, analyses, sign-ins and payments appear; missing tables are 'not enabled'", async () => {
    const { book, notes } = await load();
    expect(notes).toEqual(["Recognised visitors (consented cookie): not_enabled", "Stored form submissions: not_enabled"]);
    expect(find(book, "jo@acme.io")).toMatchObject({ account: true, status: "returning", activeDays: 3, submissions: 1, source: null });
    expect(find(book, "new@one.io")).toMatchObject({ account: false, status: "new", submissions: 1 });
    expect(find(book, "pay@er.io")).toMatchObject({ status: "once", payments: 1, paidCents: 300 });
    expect(book.hiddenInternal).toBe(1);
    expect(book.customers.map((c) => c.email)).not.toContain("x@y.io");
    expect(book.unidentified).toHaveLength(1);
    expect(JSON.stringify(book)).not.toContain("SECRET");
  });
  it("a failed source is named; failed accounts make the page unavailable", async () => {
    expect((await load({ sessions: { error: { message: "slow" } } })).notes).toContain("Sign-ins: unavailable");
    expect((await loadCustomers(fakeDb({ ...HISTORIC, app_users: { error: { message: "x" } } }), { now: NOW })).book.state).toBe("unavailable");
  });
});

describe("recognising people", () => {
  it("visits made before signing in join the account that cookie later used", async () => {
    const { book } = await load({
      analytics_events: [page({ ts: "2026-12-20T01:00:00Z" }, { visitor_id: "V", ref_host: "news.io" }), page({ user_id: "u1" }, { visitor_id: "V" })],
    });
    expect(find(book, "jo@acme.io")).toMatchObject({ pageViews: 2, source: "news.io" });
    expect(book.customers.some((c) => c.email === null)).toBe(false);
  });
  it("a cookie used by two people is not merged into either", async () => {
    const id = (n: string, email: string) => ({ id: n, visitor_id: "V", user_id: null, email, created_at: "2026-12-20T00:00:00Z", first_seen_at: "2026-12-20T00:00:00Z", last_seen_at: "2026-12-20T00:00:00Z" });
    const { book } = await load({ customer_identities: [id("1", "a@a.io"), id("2", "b@b.io")], analytics_events: [page({}, { visitor_id: "V" })] });
    expect(find(book, "a@a.io")?.pageViews).toBe(0);
    expect(book.customers.find((c) => c.email === null)?.pageViews).toBe(1);
    expect(book.sharedBrowsers).toBe(1);
  });
  it("day-level, bot and internal events never make a customer", async () => {
    const before = (await load()).book.customers.length;
    const { book } = await load({ analytics_events: [page({ session_id: "d" }), page({}, { visitor_id: "B", traffic: "bot" }), page({}, { visitor_id: "I", traffic: "internal" })] });
    expect(book.customers).toHaveLength(before);
  });
  it("a completed intake record and its analysis are one submission; a rejected one is its own", async () => {
    const intake = { surface: "analyze", input_kind: "website", visitor_id: null, user_id: null, email: "new@one.io", guest_analysis_id: null, traffic: "human" };
    const { book } = await load({
      intake_records: [
        { ...intake, id: "i1", created_at: "2026-12-11T00:00:00Z", outcome: "completed", reason: null, analysis_id: "a2" },
        { ...intake, id: "i2", created_at: "2026-12-11T00:01:00Z", outcome: "rejected", reason: "ER1", analysis_id: null },
      ],
    });
    expect(find(book, "new@one.io")?.submissions).toBe(2);
  });
  it("keys are opaque", () => {
    expect(customerKey("jo@acme.io")).toMatch(/^[0-9a-f]{24}$/);
  });
});

describe("submitted content", () => {
  it("writes the audit row before reading, and reads nothing when that fails", async () => {
    const { book } = await load();
    const jo = find(book, "jo@acme.io")!;
    const db = fakeDb(HISTORIC);
    audit.mockImplementation(async () => {
      expect(db.requests).toEqual([]);
    });
    const r = await openCustomerContent(db, { admin: { id: "adm" }, customerKey: jo.key, timeline: jo.timeline });
    expect(audit.mock.calls[0][0]).toMatchObject({ user_id: "adm", action: "customer.content.viewed", resource_id: jo.key, detail: { items: ["analyses:a1"] } });
    expect(JSON.stringify(audit.mock.calls[0][0])).not.toContain("acme.io");
    expect(r.state === "ok" && r.byRef.get("analyses:a1")?.fields).toEqual([{ label: "Website", text: "https://acme.io" }, { label: "Text", text: "<img src=x onerror=alert(1)>" }]);

    audit.mockReset().mockRejectedValue(new Error("no"));
    const db2 = fakeDb(HISTORIC);
    expect((await openCustomerContent(db2, { admin: { id: "adm" }, customerKey: jo.key, timeline: jo.timeline })).state).toBe("refused");
    expect(db2.requests).toEqual([]);
  });
  it("flattens stored JSON to labelled text and cuts very long fields", () => {
    expect(contentFields({ id: "1", content: { company_name: "A", tags: ["x"], empty: "" } }).fields).toEqual([{ label: "company name", text: "A" }, { label: "tags", text: '[\n  "x"\n]' }]);
    expect(contentFields({ id: "1", input_text: "z".repeat(30_000) }).fields[0].text).toContain("10000 more characters stored");
  });
});

describe("intake records written by the capture code", () => {
  const rec = (over: Record<string, unknown>) => ({ id: `i${++seq}`, created_at: "2026-12-20T00:00:00Z", surface: "analyze", input_kind: "website", outcome: "rejected", reason: "invalid_url", visitor_id: null, user_id: null, email: "typed@one.io", analysis_id: null, guest_analysis_id: null, traffic: "human", ...over });
  it("a refused try counts and says why; a sign-up is shown but is not a submission", async () => {
    const { book } = await load({ intake_records: [rec({}), rec({ surface: "signup", input_kind: "password", outcome: "completed", reason: null })] });
    const c = find(book, "typed@one.io");
    expect(c?.submissions).toBe(1);
    expect(c?.timeline.map((t) => [t.title, t.detail]).sort()).toEqual([["Sign-up: completed", "password"], [expect.stringContaining(": rejected"), "analyze · invalid_url"]].sort());
  });
  it("one contact form is one entry, though it writes a lead and an intake record; a refused one stays", async () => {
    const lead = { id: "l2", created_at: "2026-12-20T00:00:01Z", email: "Typed@one.io", source: "contact" };
    const form = { surface: "contact", input_kind: "form", reason: null };
    const { book } = await load({ leads: [lead], intake_records: [rec({ ...form, outcome: "submitted" }), rec({ ...form, outcome: "rejected", reason: "invalid_input" })] });
    expect(find(book, "typed@one.io")).toMatchObject({ submissions: 2 });
  });
});
