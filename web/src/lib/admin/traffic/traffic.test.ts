// G42-B — /admin/traffic numbers: complete reads beyond the 1000-row API cap,
// human / bot / internal separation, identity levels, real payments only, and
// "no measurement" never shown as 0.

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { flagForEmail, isInternalEvent } from "@/lib/admin/identity";
import { aggregateWebTraffic, sourceOf, type WebEventRow } from "./aggregate";
import { headline, internalLine, numbersEmailHtml, numbersRows } from "./email";
import { fakeDb } from "./fake-db";
import { accountStats, loadTrafficReport } from "./load";
import { buildPayments, paymentTotals, type GuestSaleRow } from "./payments";
import { reportCutoff, resolveTrafficPeriod, trafficHref } from "./period";
import { readAll } from "./query";

const NOW = new Date("2026-12-26T03:00:00.000Z"); // 14:00 Sydney
const P7 = resolveTrafficPeriod({ range: "7d", now: NOW });

let seq = 0;
const ev = (over: Partial<WebEventRow>): WebEventRow => ({
  id: String(++seq).padStart(6, "0"), ts: "2026-12-25T01:00:00.000Z", event_name: "page_view", session_id: "s1", user_id: null, visitor_id: null, identity: "day",
  path: "/", ref_host: null, utm_source: null, utm_medium: null, utm_campaign: null, device: "desktop", country: "AU", seconds: null, scroll_pct: null,
  surface: null, input_kind: null, outcome: null, reason: null, ...over,
});
/** The same event as the database stores it. */
const stored = (e: Partial<WebEventRow> & { traffic?: string; bot_reason?: string }) => {
  const { id, ts, event_name, session_id, user_id, ...params } = { ...ev(e), traffic: "human", ...e };
  return { id, event_id: `e${id}`, ts, event_name, session_id, user_id, source: "web", params };
};

const EMPTY = { app_users: [], revenue_events: [], guest_analyses: [], report_orders: [], analyses: [], assembled_reports: [], funding_reports: [], ai_runs: [], projects: [], free_report_grants: [], analytics_events: [] };

describe("identity", () => {
  it("one rule: QA, erased, reserved domains, team and the operator's own list", () => {
    expect(flagForEmail("qa-live-1@blockid.au")).toBe("qa");
    expect(flagForEmail("deleted+ab12@erased.blockid.au")).toBe("qa");
    expect(flagForEmail("burst@example.com")).toBe("qa");
    expect(flagForEmail("team@blockid.au")).toBe("internal");
    expect(flagForEmail("me@own.co", null, ["@own.co"])).toBe("internal");
    expect(flagForEmail("me@own.co", null, ["you@own.co"])).toBeNull();
    expect(flagForEmail("jo@notblockid.au")).toBeNull();
  });
  it("events: qa tag, internal traffic, internal account", () => {
    expect(isInternalEvent({ event_name: "x", params: { qa: true } })).toBe(true);
    expect(isInternalEvent({ event_name: "x", params: { traffic: "internal" } })).toBe(true);
    expect(isInternalEvent({ event_name: "x", user_id: "u", params: {} }, () => true)).toBe(true);
    expect(isInternalEvent({ event_name: "x", user_id: "u", params: { traffic: "human" } })).toBe(false);
  });
});

describe("periods", () => {
  it("7d starts at Sydney midnight six days earlier; 24h is rolling", () => {
    expect(P7.from).toBe("2026-12-19T13:00:00.000Z");
    expect(resolveTrafficPeriod({ range: "24h", now: NOW }).from).toBe("2026-12-25T03:00:00.000Z");
  });
  it("both e-mails cut off at the same 22:00 UTC, and the link reopens that window", () => {
    const a = reportCutoff(new Date("2026-12-25T22:30:00Z")).toISOString();
    expect(a).toBe("2026-12-25T22:00:00.000Z");
    expect(reportCutoff(new Date("2026-12-25T22:43:00Z")).toISOString()).toBe(a);
    expect(reportCutoff(new Date("2026-12-26T09:00:00Z")).toISOString()).toBe(a);
    const until = new URLSearchParams(trafficHref("7d", a).split("?")[1]).get("until");
    expect(resolveTrafficPeriod({ range: "7d", until, now: NOW })).toEqual(resolveTrafficPeriod({ range: "7d", until: a, now: new Date("2026-12-25T22:30:00Z") }));
  });
  it("a future or malformed until falls back to now", () => {
    expect(resolveTrafficPeriod({ until: "2027-01-01T00:00:00Z", now: NOW }).fixed).toBe(false);
    expect(resolveTrafficPeriod({ until: "junk", now: NOW }).until).toBe(NOW.toISOString());
  });
});

describe("aggregateWebTraffic", () => {
  it("visitor-days, entry, exit, paths, medians, sources", () => {
    const w = aggregateWebTraffic(
      [
        ev({ ts: "2026-12-25T01:00:00Z", path: "/", ref_host: "www.google.com" }),
        ev({ ts: "2026-12-25T01:01:00Z", path: "/pricing", ref_host: "blockid.au" }),
        ev({ ts: "2026-12-25T01:02:00Z", path: "/analyze" }),
        ev({ ts: "2026-12-25T02:00:00Z", session_id: "s2", path: "/pricing", utm_source: "news", utm_medium: "email" }),
        ev({ ts: "2026-12-25T02:30:00Z", session_id: null, path: "/pricing" }),
        ev({ event_name: "page_engaged", path: "/pricing", seconds: "10", scroll_pct: "50" }),
        ev({ event_name: "page_engaged", path: "/pricing", seconds: "30", scroll_pct: "90" }),
        ev({ event_name: "page_engaged", path: "/pricing", seconds: "20", scroll_pct: "0" }),
        ev({ event_name: "page_engaged", session_id: "s2", path: "/pricing", seconds: "20", scroll_pct: "0" }),
        ev({ event_name: "page_engaged", session_id: null, path: "/pricing", seconds: "5", scroll_pct: "10" }),
      ],
      P7,
    );
    expect(w).toMatchObject({ views: 5, visitorDays: 2, unlinkedViews: 1 });
    // s1 looked away twice: 10 + 30 + 20 is one 60 s stay, not three short ones.
    expect(w.engaged).toEqual({ medianSeconds: 20, totalSeconds: 85, samples: 2 });
    expect(w.pages.find((p) => p.path === "/pricing")).toMatchObject({ views: 3, visitorDays: 2, medianSeconds: 20, medianScroll: 90, exitShare: 0.5 });
    expect(w.entries.map((e) => [e.key, e.visitorDays])).toEqual([["/", 1], ["/pricing", 1]]);
    expect(w.sources.map((s) => s.key).sort()).toEqual(["google.com", "news / email"]);
    expect(w.paths).toEqual([{ from: "/", to: "/pricing", count: 1 }, { from: "/pricing", to: "/analyze", count: 1 }]);
    expect(w.trend.reduce((a, t) => a + t.views, 0)).toBe(5);
    expect(w.trend).toHaveLength(7);
  });

  it("pages saved in the same batch have no known order: left out and counted, not guessed", () => {
    const w = aggregateWebTraffic([ev({ path: "/a" }), ev({ path: "/b" })], P7);
    expect(w.paths).toEqual([]);
    expect(w.unorderedPairs).toBe(1);
  });

  it("day-level visitors are never people and never 'came back'", () => {
    const w = aggregateWebTraffic(
      [
        ev({ session_id: "d1", ts: "2026-12-24T01:00:00Z" }),
        ev({ session_id: "d2", ts: "2026-12-25T01:00:00Z" }),
        ev({ session_id: "v1", visitor_id: "V", identity: "visitor", ts: "2026-12-23T01:00:00Z" }),
        ev({ session_id: "v2", visitor_id: "V", user_id: "U", identity: "account", ts: "2026-12-25T01:00:00Z" }),
        // Claims a level without the id behind it.
        ev({ session_id: "x", identity: "account", ts: "2026-12-25T01:00:00Z" }),
      ],
      P7,
    );
    expect(w.identity).toEqual({ account: { views: 1, visitorDays: 1 }, visitor: { views: 1, visitorDays: 1 }, day: { views: 3, visitorDays: 3 } });
    expect(w.known).toEqual({ people: 1, cameBack: 1 });
  });

  it("intake attempts by surface and outcome with reasons", () => {
    const a = (over: Partial<WebEventRow>) => ev({ event_name: "intake_attempt", surface: "analyze", input_kind: "website", ...over });
    const w = aggregateWebTraffic([a({ outcome: "started" }), a({ outcome: "rejected", reason: "ER1" }), a({ session_id: "s2", outcome: "completed" }), a({ session_id: null, outcome: "started" }), a({ outcome: "nonsense" })], P7);
    expect(w.attempts).toEqual([{ surface: "analyze", inputKind: "website", outcomes: { started: 2, submitted: 0, rejected: 1, failed: 0, completed: 1 } }]);
    expect(w.reasons).toEqual([{ surface: "analyze", outcome: "rejected", reason: "ER1", count: 1 }]);
    expect(w).toMatchObject({ attemptVisitorDays: 2, unlinkedAttempts: 1 });
  });

  it("our own host is not a source", () => {
    expect(sourceOf({ ref_host: "www.blockid.au", utm_source: null, utm_medium: null, utm_campaign: null })).toBe("Direct or unknown");
  });
});

describe("payments", () => {
  const g = (over: Partial<GuestSaleRow>): GuestSaleRow => ({ id: "g", created_at: "2026-12-20T00:00:00Z", email: "k@acme.io", status: "delivered", paid_amount_aud_cents: 999, stripe_session_id: "cs_live_1", stripe_payment_intent: "pi_1", ...over });
  const build = (guests: GuestSaleRow[], revenue: Parameters<typeof buildPayments>[0]["revenue"] = []) => buildPayments({ revenue, guests, orders: [], emailOf: () => null, flag: (e) => flagForEmail(e) });
  const rev = { id: 1, ts: "2026-12-20T00:00:05Z", user_id: null, stripe_event_id: "evt_1ABC", gross_aud_cents: 999, kind: "report_full", session_id: "cs_live_1", email: "k@acme.io", original_created: null };

  it("a sale in the ledger and in the order table is one payment", () => {
    expect(paymentTotals(build([g({})], [rev]))).toMatchObject({ paid: 1, payingCustomers: 1, revenueCents: 999, testPayments: 0 });
  });
  it("simulated webhooks, orders with no payment intent, test sessions and team buyers are not payments", () => {
    const list = build(
      [g({ stripe_session_id: "cs_live_a", stripe_payment_intent: null }), g({ stripe_session_id: "cs_test_b" }), g({ stripe_session_id: "cs_live_c", email: "qa-x@blockid.au" })],
      [{ ...rev, id: 2, session_id: null, stripe_event_id: "evt_sim_g39_1" }],
    );
    expect(paymentTotals(list)).toMatchObject({ paid: 0, revenueCents: 0, testPayments: 4 });
  });
  it("a ledger row whose order has no payment intent is a simulation", () => {
    expect(build([g({ stripe_payment_intent: null })], [rev]).map((p) => p.state)).toEqual(["simulated"]);
  });
  it("refunds leave the revenue; abandoned checkouts and zero rows are nothing", () => {
    const list = build([g({ status: "refunded" }), g({ stripe_session_id: "cs_live_z", status: "abandoned", stripe_payment_intent: null })], [{ ...rev, id: 3, session_id: "cs_live_q", kind: "trial_convert", gross_aud_cents: 0 }]);
    expect(paymentTotals(list)).toMatchObject({ paid: 0, refunded: 1, refundedCents: 999, testPayments: 0 });
  });
});

describe("refund rows in the ledger", () => {
  const sale = { id: 1, ts: "2026-12-20T00:00:05Z", user_id: null, stripe_event_id: "evt_1ABC", gross_aud_cents: 999, kind: "report_full", session_id: "cs_live_1", email: "k@acme.io", original_created: null };
  const back = (id: number, cents: number) => ({ ...sale, id, stripe_event_id: `refund_pi_1_${id}`, gross_aud_cents: -cents, kind: "refund", session_id: null, email: null, sale_session_id: "cs_live_1" });
  const totals = (...rows: Parameters<typeof buildPayments>[0]["revenue"]) => paymentTotals(buildPayments({ revenue: rows, guests: [], orders: [], emailOf: () => null, flag: (e) => flagForEmail(e) }));
  it("a partial refund keeps the sale and takes its part out of the revenue", () => {
    expect(totals(sale, back(2, 300))).toMatchObject({ paid: 1, revenueCents: 699, refunded: 0, refundedCents: 300 });
  });
  it("a refunded renewal, which has no session, is matched by its ledger event", () => {
    const renewal = { ...sale, session_id: null, stripe_event_id: "evt_RENEW", kind: "renewal" };
    expect(totals(renewal, { ...back(2, 999), sale_session_id: null, sale_event_id: "evt_RENEW" })).toMatchObject({ paid: 0, revenueCents: 0, refunded: 1, refundedCents: 999 });
  });
  it("partial refunds that add up to the sale make it refunded", () => {
    expect(totals(sale, back(2, 300), back(3, 699))).toMatchObject({ paid: 0, revenueCents: 0, refunded: 1, refundedCents: 999 });
  });
});

describe("readAll", () => {
  it("pages past the 1000-row cap", async () => {
    const db = fakeDb({ t: Array.from({ length: 2345 }, (_, i) => ({ id: i })) });
    const r = await readAll<{ id: number }>((c) => db.from("t").select("id", c).order("id", { ascending: true }));
    expect(r.state === "ok" && new Set(r.value.map((x) => x.id)).size).toBe(2345);
  });
  it("a missing table is not_enabled, an error is unavailable, too many rows is unavailable", async () => {
    const db = fakeDb({ bad: { error: { message: "timeout" } }, big: [{ id: 1 }, { id: 2 }] });
    const q = (t: string, max?: number) => readAll((c) => db.from(t).select("id", c).order("id", { ascending: true }), max);
    expect(await q("none")).toEqual({ state: "not_enabled" });
    expect(await q("bad")).toEqual({ state: "unavailable", error: "timeout" });
    expect((await q("big", 1)).state).toBe("unavailable");
  });
});

describe("loadTrafficReport", () => {
  const users = [
    { id: "u1", email: "jo@acme.io", plan: "free", created_at: "2026-12-24T00:00:00Z", last_login_at: null },
    { id: "q1", email: "qa-live-1@blockid.au", plan: "growth", created_at: "2026-12-24T00:00:00Z", last_login_at: null },
  ];

  it("counts 2,500 human views exactly, with bots and internal traffic apart", async () => {
    const human = Array.from({ length: 2500 }, (_, i) => stored({ ts: `2026-12-25T0${i % 8}:00:00.000Z`, session_id: `s${i % 700}`, path: `/p${i % 3}` }));
    const db = fakeDb({
      ...EMPTY,
      app_users: users,
      analytics_events: [
        ...human,
        ...Array.from({ length: 1200 }, () => stored({ traffic: "bot", bot_reason: "ua" })),
        stored({ traffic: "internal" }),
        stored({ traffic: "human", user_id: "q1", session_id: "qa" }),
        stored({ traffic: undefined }),
      ],
    });
    const r = await loadTrafficReport(db, { period: P7, now: NOW });
    expect(r.web.state === "ok" && [r.web.value.views, r.web.value.visitorDays]).toEqual([2500, 700]);
    expect(r.other).toEqual({ state: "ok", value: { botViews: 1200, internalViews: 1, unclassifiedViews: 1, internalAttempts: 0, botReasons: [{ reason: "ua", count: 1200 }] } });
    expect(r.accounts).toMatchObject({ value: { total: 1, internalTotal: 1, created: 1, internalCreated: 1, plans: [{ plan: "free", count: 1 }] } });
  });

  it("before tracking starts, visits are 'not enabled', never 0", async () => {
    const r = await loadTrafficReport(fakeDb(EMPTY), { period: P7, now: NOW });
    expect(r.web).toEqual({ state: "not_enabled" });
    expect(r.other).toEqual({ state: "not_enabled" });
    expect(r.funnel.map((s) => s.count)).toEqual([null, null, 0, 0, 0]);
    const rows = Object.fromEntries(numbersRows({ day: r, week: r }).map(([l, d]) => [l, d]));
    expect(rows["Page views"]).toBe("Not enabled yet");
    expect(rows["Payments received"]).toBe("0");
  });

  it("a failed read is unavailable everywhere it is used", async () => {
    const r = await loadTrafficReport(fakeDb({ ...EMPTY, revenue_events: { error: { message: "boom" } }, analyses: { error: { message: "down" } } }), { period: P7, now: NOW });
    expect(r.payments).toEqual({ state: "unavailable", error: "revenue_events: boom" });
    expect(r.submissions.state).toBe("unavailable");
    expect(r.funnel.find((s) => s.key === "paid")?.count).toBeNull();
    expect(headline(r)).toBe("visits: not enabled yet, submissions: unavailable, payments: unavailable");
    expect(internalLine(r)).toContain("Payments: unavailable");
    expect((await loadTrafficReport(null, { period: P7, now: NOW })).web.state).toBe("unavailable");
  });

  it("checkouts: customer orders + plan clicks, no QA, no credits-only order", async () => {
    const click = (over: object, params: object) => ({ id: String(++seq), event_id: String(seq), event_name: "checkout_started", source: "client", ts: "2026-12-25T00:00:00Z", user_id: null, session_id: null, params, ...over });
    const db = fakeDb({
      ...EMPTY,
      app_users: users,
      guest_analyses: [{ id: "g1", created_at: "2026-12-25T00:00:00Z", email: "jo@acme.io", status: "abandoned" }, { id: "g2", created_at: "2026-12-25T00:00:00Z", email: "qa-1@blockid.au", status: "abandoned" }],
      report_orders: [{ id: "o1", created_at: "2026-12-25T00:00:00Z", user_id: "u1", amount_aud: 0 }],
      analytics_events: [click({ user_id: "u1" }, { kind: "plan" }), click({ user_id: "u1" }, { kind: "plan" }), click({}, { kind: "plan", qa: true }), click({ user_id: "q1" }, { kind: "pack" })],
    });
    expect((await loadTrafficReport(db, { period: P7, now: NOW })).checkouts).toEqual({ state: "ok", value: 2 });
  });

  it("the e-mail carries totals and masked addresses, never what was submitted", async () => {
    const db = fakeDb({
      ...EMPTY,
      analyses: [{ id: "a1", created_at: "2026-12-25T00:00:00Z", user_id: null, input_kind: "website", input_url: "https://secret-startup.io", input_text: "our secret plan", full_report_status: "done", full_report_email: "alice@acme.io" }],
      analytics_events: [stored({ path: "/<script>alert(1)</script>" })],
    });
    const r = await loadTrafficReport(db, { period: P7, now: NOW });
    const html = numbersEmailHtml({ day: r, week: r }, { siteUrl: "https://blockid.au", ga: { configured: true, report: null } });
    expect(html).toContain("a***@acme.io");
    expect(html).not.toMatch(/alice@acme|secret|<script>/);
    expect(html).toContain("Google Analytics: unavailable");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("accountStats", () => {
  it("ignores accounts made after the window", () => {
    expect(accountStats([{ id: "1", email: "a@b.io", plan: null, created_at: "2026-12-27T00:00:00Z", last_login_at: null }], P7, null).total).toBe(0);
  });
});
