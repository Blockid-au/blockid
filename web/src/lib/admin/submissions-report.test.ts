// G39-C — the submissions report builder + loader: totals, masking, missing
// cost / valuation, QA / internal exclusion, guest-order merge, ai_runs
// attribution, Sydney week periods, fail-soft loader.

import { describe, expect, it } from "vitest";
import {
  attributeAiRuns,
  buildSubmissionsReport,
  cleanTitle,
  clipSummary,
  flagForEmail,
  lastCompleteSydneyWeek,
  loadSubmissionsReport,
  maskEmail,
  percentile,
  reasonSentence,
  resolvePeriod,
  sydneyWeekPeriod,
  thesisSummary,
  websiteHost,
  type AnalysisRecord,
  type SubmissionsClient,
  type SubmissionsInput,
} from "./submissions-report";
import { submissionsCsv, submissionsEmailHtml, headlineText } from "./submissions-report-render";
import { darkSurfaceOffences } from "@/design/light-markup";

const PERIOD = sydneyWeekPeriod("2026-12-07");

function input(over: Partial<SubmissionsInput> = {}): SubmissionsInput {
  return {
    analyses: [],
    guestOrders: [],
    reportOrders: [],
    assembledReports: [],
    fundingReports: [],
    aiRuns: [],
    users: new Map(),
    projects: new Map(),
    grantEmails: new Map(),
    aiLedgerUsd: 1.5,
    ...over,
  };
}

function analysis(over: Partial<AnalysisRecord>): AnalysisRecord {
  return {
    id: "a1",
    created_at: "2026-12-08T01:00:00.000Z",
    user_id: null,
    input_kind: "website",
    input_url: "https://www.acme.com.au/about",
    full_report_status: "done",
    full_report_started_at: "2026-12-08T01:00:00.000Z",
    full_report_finished_at: "2026-12-08T01:04:00.000Z",
    full_report_email: "Alice@Acme.com.au",
    fr_version: "tbr-v2",
    fr_company: "Acme &amp; Co",
    fr_pipeline: { costUsd: 0.1, durationMs: 200_000 },
    fr_thesis: "Acme & Co: Payroll for tradies\n\nAcme builds payroll [ev:123] software for Australian trade businesses.",
    fr_val_status: "available",
    fr_val_consensus: { lowAud: 1_000_000, midAud: 2_000_000, highAud: 3_000_000, confidence: 0.6 },
    ...over,
  };
}

describe("helpers", () => {
  it("masks e-mails as a***@domain and rejects non-addresses", () => {
    expect(maskEmail("Alice@Acme.com.au")).toBe("a***@acme.com.au");
    expect(maskEmail("x@y.io")).toBe("x***@y.io");
    expect(maskEmail("nope")).toBeNull();
    expect(maskEmail(null)).toBeNull();
  });

  it("website host drops www and rejects junk", () => {
    expect(websiteHost("https://www.Acme.com.au/x?y=1")).toBe("acme.com.au");
    expect(websiteHost("acme.io")).toBe("acme.io");
    expect(websiteHost("not a url")).toBeNull();
  });

  it("clips summaries to ≤ 300 chars and strips evidence tags", () => {
    const long = "word ".repeat(200);
    const c = clipSummary(long)!;
    expect(c.length).toBeLessThanOrEqual(300);
    expect(c.endsWith("…")).toBe(true);
    expect(clipSummary("Revenue grew [ev:abc-123] fast")).toBe("Revenue grew fast");
  });

  it("thesis summary keeps the headline without the repeated company", () => {
    expect(thesisSummary("Acme: Payroll for tradies\n\nAcme builds payroll.", "Acme")).toBe("Payroll for tradies — Acme builds payroll.");
  });

  it("valuation reason skips the boilerplate first sentence", () => {
    expect(reasonSentence("A reliable valuation is unavailable. No revenue statement was found. Provide records.")).toBe("No revenue statement was found.");
  });

  it("cleans scraped titles", () => {
    expect(cleanTitle("[Source: https://x.ai/] x.ai")).toBe("x.ai");
    expect(cleanTitle("Audit &amp; compliance")).toBe("Audit & compliance");
    expect(cleanTitle("Source")).toBeNull();
    expect(cleanTitle("[Source")).toBeNull();
  });

  it("flags QA and internal addresses", () => {
    expect(flagForEmail("qa-live-20261201-0101@blockid.au")).toBe("qa");
    expect(flagForEmail("qa-first-1@blockid.au")).toBe("qa");
    expect(flagForEmail("admin@blockid.au")).toBe("internal");
    expect(flagForEmail("ops@other.io", "ops@other.io")).toBe("internal");
    expect(flagForEmail("jo@acme.io")).toBeNull();
    expect(flagForEmail(null)).toBeNull();
  });

  it("nearest-rank percentiles", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 90)).toBe(90);
  });
});

describe("periods (Australia/Sydney Mon–Sun)", () => {
  it("a Sydney week is Mon 00:00 → next Mon 00:00 local (AEDT = UTC+11)", () => {
    expect(PERIOD.from).toBe("2026-12-06T13:00:00.000Z");
    expect(PERIOD.to).toBe("2026-12-13T13:00:00.000Z");
    expect(PERIOD.weekStart).toBe("2026-12-07");
    expect(sydneyWeekPeriod("2026-12-10").weekStart).toBe("2026-12-07");
  });

  it("AEST week (winter) uses UTC+10", () => {
    expect(sydneyWeekPeriod("2026-06-01").from).toBe("2026-05-31T14:00:00.000Z");
  });

  it("the weekly cron at Sun 21:25 UTC (Mon 08:25 AEDT) reports the week just ended", () => {
    expect(lastCompleteSydneyWeek(new Date("2026-12-13T21:25:00Z"))).toBe("2026-12-07");
    // Mid-week: still the previous complete week.
    expect(lastCompleteSydneyWeek(new Date("2026-12-16T03:00:00Z"))).toBe("2026-12-07");
  });

  it("resolvePeriod: 7d default, 30d, week with / without a date", () => {
    const now = new Date("2026-12-13T21:25:00Z");
    expect(resolvePeriod({ now }).range).toBe("7d");
    expect(resolvePeriod({ range: "30d", now }).from).toBe("2026-11-13T21:25:00.000Z");
    expect(resolvePeriod({ range: "week", now }).weekStart).toBe("2026-12-07");
    expect(resolvePeriod({ range: "week", week: "2026-11-25", now }).weekStart).toBe("2026-11-23");
    expect(resolvePeriod({ range: "week", week: "garbage", now }).weekStart).toBe("2026-12-07");
  });
});

describe("attributeAiRuns", () => {
  it("matches by window + user, splits overlaps, leaves unmatched jobs out", () => {
    const jobs = [
      { key: "a", startMs: 0, endMs: 100_000, userId: null },
      { key: "b", startMs: 50_000, endMs: 200_000, userId: null },
      { key: "c", startMs: 0, endMs: 100_000, userId: "u1" },
      { key: "d", startMs: 900_000, endMs: 950_000, userId: null },
    ];
    const at = (t: number) => new Date(t).toISOString();
    const out = attributeAiRuns(jobs, [
      { created_at: at(10_000), cost_usd: 0.1, user_id: null }, // a only
      { created_at: at(60_000), cost_usd: 0.2, user_id: null }, // a + b split
      { created_at: at(60_000), cost_usd: "0.3", user_id: "u1" }, // c only
      { created_at: at(125_000), cost_usd: 0.05, user_id: null }, // a's slack (≤ +30 s) + b
    ]);
    expect(out.get("a")!.costUsd).toBeCloseTo(0.1 + 0.1 + 0.025);
    expect(out.get("a")!.shared).toBe(true);
    expect(out.get("b")!.costUsd).toBeCloseTo(0.1 + 0.025);
    expect(out.get("c")).toEqual({ costUsd: 0.3, runs: 1, shared: false });
    expect(out.has("d")).toBe(false);
  });
});

describe("buildSubmissionsReport", () => {
  it("maps a ReportV2 run: title, host, summary, valuation, pipeline cost, duration, masked e-mail", () => {
    const r = buildSubmissionsReport(input({ analyses: [analysis({})], grantEmails: new Map([["a1", "alice@acme.com.au"]]) }), { period: PERIOD });
    const row = r.rows[0];
    expect(row).toMatchObject({
      kind: "valuation",
      billing: "free",
      status: "done",
      title: "Acme & Co",
      websiteHost: "acme.com.au",
      summary: "Payroll for tradies — Acme builds payroll software for Australian trade businesses.",
      valuation: { lowAud: 1_000_000, midAud: 2_000_000, highAud: 3_000_000, currency: "AUD", confidence: 0.6 },
      aiCostUsd: 0.1,
      aiCostBasis: "pipeline",
      durationSec: 200,
      emailMasked: "a***@acme.com.au",
      flag: null,
    });
    expect(JSON.stringify(r)).not.toContain("alice@");
  });

  it("missing cost and valuation: unknown cost, not-estimable note, v1 ranges never shown", () => {
    const r = buildSubmissionsReport(
      input({
        analyses: [
          analysis({ id: "n1", fr_pipeline: null, full_report_started_at: null, fr_val_status: "unavailable", fr_val_consensus: null, fr_val_reason: "A reliable valuation is unavailable. No revenue was given." }),
          analysis({ id: "v1", fr_version: "first-analysis-v1", fr_pipeline: null, fr_val_status: null, fr_val_consensus: null, created_at: "2026-12-08T02:00:00.000Z" }),
        ],
      }),
      { period: PERIOD },
    );
    const n1 = r.rows.find((x) => x.id === "n1")!;
    expect(n1.valuation).toBeNull();
    expect(n1.valuationNote).toBe("Not estimable — No revenue was given.");
    expect(n1.aiCostUsd).toBeNull();
    expect(n1.aiCostBasis).toBe("unknown");
    const v1 = r.rows.find((x) => x.id === "v1")!;
    expect(v1.valuation).toBeNull();
    expect(v1.valuationNote).toMatch(/V04a/);
    expect(r.totals.ai.unknownCount).toBe(2);
    expect(r.totals.ai.avgPerReportUsd).toBeNull();
    expect(r.totals.valuations).toBe(0);
  });

  it("falls back to the ai_runs window when no pipeline cost is stored", () => {
    const r = buildSubmissionsReport(
      input({
        analyses: [analysis({ fr_pipeline: null })],
        aiRuns: [
          { created_at: "2026-12-08T01:01:00.000Z", cost_usd: 0.04, user_id: null },
          { created_at: "2026-12-08T01:02:00.000Z", cost_usd: 0.02, user_id: null },
          { created_at: "2026-12-08T01:02:00.000Z", cost_usd: 9, user_id: "someone-else" },
        ],
      }),
      { period: PERIOD },
    );
    expect(r.rows[0].aiCostUsd).toBeCloseTo(0.06);
    expect(r.rows[0].aiCostBasis).toBe("ai_runs");
    expect(r.rows[0].durationSec).toBe(240);
  });

  it("merges a paid G37 guest order into its analysis (paid, revenue) and keeps unlinked orders apart", () => {
    const r = buildSubmissionsReport(
      input({
        analyses: [analysis({ full_report_email: null })],
        guestOrders: [
          { id: "g1", created_at: "2026-12-08T00:59:00.000Z", email: "bob@buyer.io", input_type: "description", input_value: "x", status: "delivered", paid_amount_aud_cents: 999, analysis_link: "a1", sku: "report_full" },
          { id: "g2", created_at: "2026-12-09T00:00:00.000Z", email: "carol@shop.io", input_type: "website_url", input_value: "https://shop.io", status: "abandoned", paid_amount_aud_cents: null, analysis_link: null, sku: "report_full" },
          { id: "g3", created_at: "2026-12-09T01:00:00.000Z", email: "dan@ref.io", input_type: "pitch_file", input_value: "p/x.pdf", input_filename: "deck.pdf", status: "refunded", paid_amount_aud_cents: 999, analysis_link: null },
        ],
      }),
      { period: PERIOD },
    );
    expect(r.rows).toHaveLength(3);
    const merged = r.rows.find((x) => x.id === "a1")!;
    expect(merged).toMatchObject({ billing: "paid", paidAudCents: 999, emailMasked: "b***@buyer.io", product: "Full report (guest A$9.99)" });
    const abandoned = r.rows.find((x) => x.id === "g2")!;
    expect(abandoned).toMatchObject({ source: "guest_order", status: "abandoned", billing: "unpaid", websiteHost: "shop.io", title: "shop.io" });
    expect(r.totals.revenueAudCents).toBe(999);
    expect(r.totals.refundedAudCents).toBe(999);
    expect(r.totals.byStatus).toMatchObject({ done: 1, abandoned: 1, refunded: 1 });
  });

  it("excludes QA / internal rows by default and counts them; includeInternal shows them flagged", () => {
    const data = input({
      analyses: [
        analysis({ id: "c1" }),
        analysis({ id: "q1", full_report_email: "qa-live-20261208-0101@blockid.au" }),
        analysis({ id: "i1", full_report_email: null, user_id: "admin-id" }),
      ],
      users: new Map([["admin-id", "admin@blockid.au"]]),
    });
    const def = buildSubmissionsReport(data, { period: PERIOD });
    expect(def.rows.map((x) => x.id)).toEqual(["c1"]);
    expect(def.excluded).toEqual({ qa: 1, internal: 1 });
    expect(def.totals.submissions).toBe(1);
    const all = buildSubmissionsReport(data, { period: PERIOD, includeInternal: true });
    expect(all.rows).toHaveLength(3);
    expect(all.rows.find((x) => x.id === "i1")!).toMatchObject({ flag: "internal", billing: "account", emailMasked: "a***@blockid.au" });
  });

  it("totals: kinds, statuses, people, AI avg, p50 / p90 duration, failures; report_orders + dedupe of assembled reports", () => {
    const r = buildSubmissionsReport(
      input({
        analyses: [
          analysis({ id: "a1", fr_report_id: "rpt-1" }),
          analysis({ id: "a2", full_report_status: "failed", fr_pipeline: { costUsd: 0.3, durationMs: 400_000 }, full_report_email: "alice@acme.com.au", created_at: "2026-12-09T00:00:00.000Z" }),
          analysis({ id: "a3", full_report_status: null, full_report_email: null, fr_version: null, fr_pipeline: null, created_at: "2026-12-10T00:00:00.000Z" }),
        ],
        reportOrders: [
          { id: "o1", created_at: "2026-12-11T00:00:00.000Z", user_id: "u1", business_id: "p1", product_sku: "report_snapshot", amount_aud: 1900, status: "READY", paid_at: "2026-12-11T00:00:10.000Z", generated_at: "2026-12-11T00:02:10.000Z", report_id: "rpt-2" },
        ],
        assembledReports: [
          { id: "rpt-1", created_at: "2026-12-08T01:04:00.000Z", title: "dup", status: "complete" },
          { id: "rpt-2", created_at: "2026-12-11T00:02:00.000Z", title: "dup", status: "complete" },
          { id: "rpt-3", created_at: "2026-12-12T00:00:00.000Z", user_id: "u2", title: "Beta Pty Ltd report", executive_summary: "Beta sells widgets.", status: "complete" },
        ],
        users: new Map([["u1", "owner@beta.io"], ["u2", "owner@beta.io"]]),
        projects: new Map([["p1", { name: "Beta Pty Ltd", description: "Widgets for farms." }]]),
      }),
      { period: PERIOD },
    );
    expect(r.rows.map((x) => x.id)).toEqual(["rpt-3", "o1", "a3", "a2", "a1"]);
    const t = r.totals;
    expect(t.submissions).toBe(5);
    expect(t.byKind).toEqual({ valuation: 3, business_report: 2, funding_report: 0 });
    expect(t.byStatus).toMatchObject({ done: 3, failed: 1, preview: 1 });
    expect(t.failures).toBe(1);
    expect(t.people).toEqual({ identified: 2, anonymous: 1 });
    expect(t.revenueAudCents).toBe(1900);
    expect(t.ai.totalUsd).toBeCloseTo(0.4);
    expect(t.ai.costedReports).toBe(2);
    expect(t.ai.avgPerReportUsd).toBeCloseTo(0.2);
    // o1 (no runs matched) + rpt-3 are costed "unknown"; the score-only preview is not a gap.
    expect(t.ai.unknownCount).toBe(2);
    expect(t.ai.ledgerUsd).toBe(1.5);
    // done rows with a duration: a1 200 s, o1 120 s.
    expect(t.duration).toEqual({ p50Sec: 120, p90Sec: 200, n: 2 });
    const order = r.rows.find((x) => x.id === "o1")!;
    expect(order).toMatchObject({ kind: "business_report", product: "Snapshot report", title: "Beta Pty Ltd", summary: "Widgets for farms.", billing: "paid" });
  });

  it("renders CSV (masked, formula-safe) and a light-template e-mail", () => {
    const r = buildSubmissionsReport(input({ analyses: [analysis({ fr_company: "=HYPERLINK(1)" })] }), { period: PERIOD });
    const csv = submissionsCsv(r);
    expect(csv.split("\r\n")[0]).toMatch(/^created_at,kind,product/);
    expect(csv).toContain("a***@acme.com.au");
    expect(csv).not.toContain("alice@");
    expect(csv).toContain("'=HYPERLINK(1)");
    const html = submissionsEmailHtml(r, { adminUrl: "https://blockid.au/admin/submissions" });
    expect(darkSurfaceOffences(html)).toEqual([]);
    expect(html).toContain("Submissions report");
    expect(html).toContain("a***@acme.com.au");
    expect(headlineText(r)).toBe("1 submission · 1 delivered · 0 failed · revenue A$0.00 · AI US$0.1000");
  });
});

describe("loadSubmissionsReport", () => {
  function fakeDb(tables: Record<string, unknown[] | Error>): { db: SubmissionsClient; calls: Array<{ table: string; ops: string[] }> } {
    const calls: Array<{ table: string; ops: string[] }> = [];
    const db: SubmissionsClient = {
      from(table: string) {
        const rec = { table, ops: [] as string[] };
        calls.push(rec);
        const res = tables[table];
        const q = {
          select: (c: string) => (rec.ops.push(`select:${c}`), q),
          gte: (c: string, v: string) => (rec.ops.push(`gte:${c}:${v}`), q),
          lt: (c: string, v: string) => (rec.ops.push(`lt:${c}:${v}`), q),
          lte: () => q,
          in: (c: string) => (rec.ops.push(`in:${c}`), q),
          order: () => q,
          limit: () => q,
          then: (ok: (v: { data: unknown; error: unknown }) => unknown) =>
            Promise.resolve(res instanceof Error ? { data: null, error: { message: res.message } } : { data: res ?? [], error: null }).then(ok),
        };
        return q as never;
      },
    };
    return { db, calls };
  }

  it("null client → empty report with a warning", async () => {
    const r = await loadSubmissionsReport(null, { period: PERIOD });
    expect(r.rows).toEqual([]);
    expect(r.warnings[0]).toMatch(/not configured/);
  });

  it("reads each source in the period, resolves e-mails, and turns a failing table into a warning", async () => {
    const { db, calls } = fakeDb({
      analyses: [analysis({ full_report_email: null, user_id: "u1" })],
      guest_analyses: new Error("relation missing"),
      ai_runs: [
        { created_at: "2026-12-08T01:01:00.000Z", cost_usd: 0.5, user_id: null },
        { created_at: "2026-12-13T13:30:00.000Z", cost_usd: 7, user_id: null }, // after the period: not in the ledger
      ],
      app_users: [{ id: "u1", email: "owner@acme.io" }],
    });
    const r = await loadSubmissionsReport(db, { period: PERIOD });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].emailMasked).toBe("o***@acme.io");
    expect(r.warnings).toEqual(["guest_analyses: relation missing"]);
    expect(r.totals.ai.ledgerUsd).toBe(0.5);
    const analysesCall = calls.find((c) => c.table === "analyses")!;
    expect(analysesCall.ops).toContain(`gte:created_at:${PERIOD.from}`);
    expect(analysesCall.ops).toContain(`lt:created_at:${PERIOD.to}`);
    expect(analysesCall.ops[0]).toMatch(/fr_thesis:full_report_json->report->executive->>thesis/);
    expect(calls.some((c) => c.table === "free_report_grants")).toBe(true);
  });
});
