// G39-C — /admin/submissions: gate (anon → login, non-admin → /admin), the
// query reaches the loader (range / week / internal), the view renders one
// h1, labelled period picker, totals tiles, a row per submission with masked
// customer, the CSV link with the same query, warnings, light template.
// Plus the admin-only CSV export route.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToReadableStream } from "react-dom/server";
import { darkSurfaceOffences } from "@/design/light-markup";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/submissions",
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), load: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: (...a: unknown[]) => mocks.audit(...a) }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => mocks.getCurrentUser(), ADMIN_EMAIL: "admin@blockid.au" }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => null }));
vi.mock("@/lib/admin/submissions-report", async (orig) => {
  const real = await orig<typeof import("@/lib/admin/submissions-report")>();
  return { ...real, loadSubmissionsReport: (...a: unknown[]) => mocks.load(...a) };
});

import { buildSubmissionsReport, sydneyWeekPeriod, type SubmissionsInput } from "@/lib/admin/submissions-report";
import AdminSubmissionsPage from "./page";
import { SubmissionsView, exportHref } from "./submissions-view";
import { GET as exportCsv } from "@/app/api/admin/submissions/export/route";

async function html(el: React.ReactElement): Promise<string> {
  const stream = await renderToReadableStream(el);
  await stream.allReady;
  return new Response(stream).text();
}

const PERIOD = sydneyWeekPeriod("2026-12-07");
const INPUT: SubmissionsInput = {
  analyses: [
    {
      id: "a1",
      created_at: "2026-12-08T01:00:00.000Z",
      input_kind: "website",
      input_url: "https://acme.com.au",
      full_report_status: "done",
      full_report_email: "alice@acme.com.au",
      fr_version: "tbr-v2",
      fr_company: "Acme Payroll",
      fr_pipeline: { costUsd: 0.1, durationMs: 200_000 },
      fr_thesis: "Acme builds payroll for tradies.",
      fr_val_consensus: { lowAud: 1_000_000, midAud: 2_000_000, highAud: 3_000_000, confidence: 0.5 },
    },
    { id: "q1", created_at: "2026-12-09T01:00:00.000Z", full_report_email: "qa-live-20261209-0101@blockid.au", full_report_status: "done" },
  ],
  guestOrders: [],
  reportOrders: [],
  assembledReports: [],
  fundingReports: [],
  aiRuns: [],
  users: new Map(),
  projects: new Map(),
  grantEmails: new Map(),
  aiLedgerUsd: 0.12,
};
const REPORT = buildSubmissionsReport(INPUT, { period: PERIOD, warnings: ["ai_runs: timeout"] });
const ADMIN = { id: "u-admin", email: "admin@blockid.au", role: "admin", displayName: "Admin" };

beforeEach(() => {
  mocks.getCurrentUser.mockReset();
  mocks.load.mockReset().mockResolvedValue(REPORT);
  mocks.audit.mockReset().mockResolvedValue({});
});

describe("<SubmissionsView>", () => {
  it("one h1, labelled picker, tiles, masked row, CSV link, warnings, light template", async () => {
    const out = await html(<SubmissionsView user={ADMIN} report={REPORT} query={{ range: "week", week: "2026-12-07", internal: false }} />);
    expect(darkSurfaceOffences(out), "G26 light template").toEqual([]);
    expect(out.match(/<h1\b/g)).toHaveLength(1);
    expect(out).toContain('for="submissions-range"');
    expect(out).toContain('for="submissions-week"');
    expect(out.match(/data-testid="submissions-tile"/g)).toHaveLength(6);
    expect(out.match(/data-testid="submission-row"/g)).toHaveLength(1);
    expect(out).toContain("Acme Payroll");
    expect(out).toContain("acme.com.au");
    expect(out).toContain("a***@acme.com.au");
    expect(out).not.toContain("alice@acme.com.au");
    expect(out).toContain("A$1.0M–A$3.0M (mid A$2.0M)");
    expect(out).toContain("US$0.1000");
    expect(out).toContain('href="/api/admin/submissions/export?range=week&amp;week=2026-12-07"');
    expect(out).toContain("1 QA / internal row hidden");
    expect(out).toContain("ai_runs: timeout");
  });

  it("export link keeps the internal flag; empty period says so", async () => {
    expect(exportHref({ range: "30d", week: null, internal: true })).toBe("/api/admin/submissions/export?range=30d&internal=1");
    const empty = buildSubmissionsReport({ ...INPUT, analyses: [] }, { period: PERIOD });
    const out = await html(<SubmissionsView user={ADMIN} report={empty} query={{ range: "week", week: null, internal: false }} />);
    expect(out).toContain("No submissions in this period.");
  });
});

describe("AdminSubmissionsPage gate + query", () => {
  it("anon → login, non-admin → /admin", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    await expect(AdminSubmissionsPage({})).rejects.toThrow("REDIRECT:/auth/login?next=/admin/submissions");
    mocks.getCurrentUser.mockResolvedValue({ ...ADMIN, email: "jo@acme.io", role: "founder" });
    await expect(AdminSubmissionsPage({})).rejects.toThrow("REDIRECT:/admin");
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("passes the period + internal flag to the loader", async () => {
    mocks.getCurrentUser.mockResolvedValue(ADMIN);
    const el = await AdminSubmissionsPage({ searchParams: Promise.resolve({ range: "week", week: "2026-12-10", internal: "1" }) });
    const opts = mocks.load.mock.calls[0][1];
    expect(opts.period.weekStart).toBe("2026-12-07");
    expect(opts.includeInternal).toBe(true);
    expect((el as React.ReactElement<{ query: unknown }>).props.query).toEqual({ range: "week", week: "2026-12-07", internal: true });
  });
});

describe("G42-B — opening submitted content is audited", () => {
  it("the page writes one audit row, and hides the rows when it cannot", async () => {
    mocks.getCurrentUser.mockResolvedValue(ADMIN);
    await AdminSubmissionsPage({});
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({ user_id: "u-admin", action: "submissions.content.viewed", detail: { rows: 1, via: "page" } });
    mocks.audit.mockRejectedValue(new Error("down"));
    const el = (await AdminSubmissionsPage({})) as React.ReactElement<{ report: typeof REPORT }>;
    expect(el.props.report.rows).toEqual([]);
    expect(el.props.report.warnings.join()).toContain("audit log");
  });
  it("the CSV is refused when the audit row cannot be written", async () => {
    mocks.getCurrentUser.mockResolvedValue(ADMIN);
    mocks.audit.mockRejectedValue(new Error("down"));
    expect((await exportCsv(new Request("http://x/api/admin/submissions/export"))).status).toBe(503);
  });
});

describe("GET /api/admin/submissions/export", () => {
  it("401 anon, 403 non-admin", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    expect((await exportCsv(new Request("http://x/api/admin/submissions/export"))).status).toBe(401);
    mocks.getCurrentUser.mockResolvedValue({ ...ADMIN, email: "jo@acme.io", role: "founder" });
    expect((await exportCsv(new Request("http://x/api/admin/submissions/export"))).status).toBe(403);
  });

  it("admin gets a no-store CSV attachment with masked e-mails", async () => {
    mocks.getCurrentUser.mockResolvedValue(ADMIN);
    const res = await exportCsv(new Request("http://x/api/admin/submissions/export?range=week&week=2026-12-07"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/csv/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toContain('filename="blockid-submissions-week-2026-12-07.csv"');
    const body = await res.text();
    expect(body).toContain("a***@acme.com.au");
    expect(body).not.toContain("alice@");
    expect(mocks.load.mock.calls[0][1].period.weekStart).toBe("2026-12-07");
  });
});
