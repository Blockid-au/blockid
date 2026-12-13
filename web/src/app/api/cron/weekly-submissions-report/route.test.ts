// G39-C — /api/cron/weekly-submissions-report: CRON_SECRET gate, kill switch,
// ?dry=1 renders without sending or marking, the ops recipient chain, CSV +
// PDF attachments (HTML fallback when the PDF fails), T-class ops flow (not a
// paused customer flow), once-per-week dedupe via email_sends or the runtime
// marker, ?force=1, and a failed send surfaces as 502 without a marker.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  sendEmail: vi.fn(),
  pdf: vi.fn(),
  dbNull: false,
}));

vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => {
    if (state.dbNull) return null;
    return {
      from(table: string) {
        const q: Record<string, unknown> = {};
        for (const m of ["select", "gte", "lt", "lte", "in", "eq", "order", "limit"]) q[m] = () => q;
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: state.tables[table] ?? [], error: null }).then(ok);
        return q;
      },
    };
  },
}));
vi.mock("@/lib/email-core", () => ({ sendEmail: (...a: unknown[]) => state.sendEmail(...a) }));
vi.mock("@/lib/pdf/submissions-report-pdf", () => ({ renderSubmissionsReportPdf: (...a: unknown[]) => state.pdf(...a) }));

import { GET, POST } from "./route";

const SECRET = "test-cron-secret";
let dir: string;
const ENV_KEYS = ["CRON_SECRET", "BLOCKID_WEB_DIR", "ALERT_EMAIL", "ADMIN_EMAIL", "WEEKLY_SUBMISSIONS_REPORT"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

function req(query = "", auth = true, method: "GET" | "POST" = "GET"): Request {
  return new Request(`http://x/api/cron/weekly-submissions-report${query}`, {
    method,
    headers: auth ? { authorization: `Bearer ${SECRET}` } : {},
  });
}

const ANALYSIS = {
  id: "a1",
  created_at: "2026-12-08T01:00:00.000Z",
  input_kind: "website",
  input_url: "https://acme.com.au",
  full_report_status: "done",
  full_report_started_at: "2026-12-08T01:00:00.000Z",
  full_report_finished_at: "2026-12-08T01:04:00.000Z",
  full_report_email: "alice@acme.com.au",
  fr_version: "tbr-v2",
  fr_company: "Acme",
  fr_pipeline: { costUsd: 0.1, durationMs: 200000 },
  fr_thesis: "Acme builds payroll for tradies.",
  fr_val_status: "unavailable",
  fr_val_reason: "No revenue.",
};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  dir = mkdtempSync(path.join(tmpdir(), "g39c-"));
  mkdirSync(path.join(dir, "content", "reports"), { recursive: true });
  process.env.CRON_SECRET = SECRET;
  process.env.BLOCKID_WEB_DIR = dir;
  delete process.env.ALERT_EMAIL;
  delete process.env.ADMIN_EMAIL;
  delete process.env.WEEKLY_SUBMISSIONS_REPORT;
  state.tables = { analyses: [ANALYSIS], email_sends: [] };
  state.dbNull = false;
  state.sendEmail.mockReset().mockResolvedValue({ ok: true, id: "msg-1" });
  state.pdf.mockReset().mockResolvedValue(Buffer.from("%PDF-1.4 fake"));
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(dir, { recursive: true, force: true });
});

const markerPath = () => path.join(dir, "content", "reports", "weekly-submissions-report.json");

describe("auth + switches", () => {
  it("401 without the cron secret, and fail-closed when CRON_SECRET is unset", async () => {
    expect((await GET(req("", false))).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await GET(req())).status).toBe(401);
    expect(state.sendEmail).not.toHaveBeenCalled();
  });

  it("POST is the same handler (cron-runner.sh)", () => {
    expect(POST).toBe(GET);
  });

  it("kill switch short-circuits", async () => {
    process.env.WEEKLY_SUBMISSIONS_REPORT = "off";
    const body = await (await GET(req())).json();
    expect(body).toEqual({ ok: true, disabled: true });
    expect(state.sendEmail).not.toHaveBeenCalled();
  });
});

describe("dry run", () => {
  it("?dry=1 renders summary + attachments without sending or writing the marker", async () => {
    const res = await GET(req("?dry=1&week=2026-12-07"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, dry: true, week: "2026-12-07", rows: 1, recipient: "a***@blockid.au", already_sent: false });
    expect(body.totals.submissions).toBe(1);
    expect(body.attachments.map((a: { filename: string }) => a.filename)).toEqual([
      "blockid-submissions-week-2026-12-07.csv",
      "blockid-submissions-week-2026-12-07.pdf",
    ]);
    expect(body.subject).toMatch(/^\[BlockID ops\] Weekly submissions .*1 submission/);
    expect(state.sendEmail).not.toHaveBeenCalled();
    expect(existsSync(markerPath())).toBe(false);
  });
});

describe("send", () => {
  it("sends one T-class ops mail to ALERT_EMAIL with CSV + PDF, masked rows, then marks the week", async () => {
    process.env.ALERT_EMAIL = "ops-inbox@example.org";
    const res = await GET(req("?week=2026-12-07", true, "POST"));
    expect(res.status).toBe(200);
    expect((await res.json()).sent).toBe(true);
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
    const arg = state.sendEmail.mock.calls[0][0];
    expect(arg.to).toBe("ops-inbox@example.org");
    expect(arg.emailClass).toBe("T");
    expect(arg.flow).toBe("ops-weekly-submissions");
    expect(arg.template).toBe("weekly_submissions:2026-12-07");
    expect(arg.category).toBeUndefined();
    expect(arg.html).toContain("a***@acme.com.au");
    expect(arg.html).not.toContain("alice@acme.com.au");
    expect(arg.html).toContain("/admin/submissions?range=week&amp;week=2026-12-07");
    const [csv, pdf] = arg.attachments;
    expect(csv.contentType).toMatch(/^text\/csv/);
    expect(csv.content.toString("utf8")).toContain("a***@acme.com.au");
    expect(pdf.contentType).toBe("application/pdf");
    const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
    expect(marker.sent["2026-12-07"].id).toBe("msg-1");
  });

  it("falls back to ADMIN_EMAIL, then admin@blockid.au", async () => {
    process.env.ADMIN_EMAIL = "founder-ops@example.org";
    await GET(req("?week=2026-11-30"));
    expect(state.sendEmail.mock.calls[0][0].to).toBe("founder-ops@example.org");
    delete process.env.ADMIN_EMAIL;
    await GET(req("?week=2026-11-23"));
    expect(state.sendEmail.mock.calls[1][0].to).toBe("admin@blockid.au");
  });

  it("attaches a standalone HTML report when the PDF cannot render", async () => {
    state.pdf.mockRejectedValue(new Error("font missing"));
    await GET(req("?week=2026-12-07"));
    const att = state.sendEmail.mock.calls[0][0].attachments[1];
    expect(att.filename).toBe("blockid-submissions-week-2026-12-07.html");
    expect(att.content.toString("utf8")).toContain("Submissions report");
  });

  it("a failed send answers 502 and does not mark the week", async () => {
    state.sendEmail.mockResolvedValue({ ok: false, reason: "not_configured" });
    const res = await GET(req("?week=2026-12-07"));
    expect(res.status).toBe(502);
    expect((await res.json()).reason).toBe("not_configured");
    expect(existsSync(markerPath())).toBe(false);
  });
});

describe("dedupe (once per week)", () => {
  it("a second run for the same week is skipped (runtime marker)", async () => {
    await GET(req("?week=2026-12-07"));
    const again = await (await GET(req("?week=2026-12-07"))).json();
    expect(again).toEqual({ ok: true, skipped: "already_sent", week: "2026-12-07" });
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("skips when email_sends already logged the week, even with no marker", async () => {
    state.tables.email_sends = [{ id: "log-1" }];
    const body = await (await GET(req("?week=2026-12-07"))).json();
    expect(body.skipped).toBe("already_sent");
    expect(state.sendEmail).not.toHaveBeenCalled();
  });

  it("?force=1 re-sends a week already sent", async () => {
    writeFileSync(markerPath(), JSON.stringify({ sent: { "2026-12-07": { at: "2026-12-14T00:00:00Z" } } }));
    const body = await (await GET(req("?week=2026-12-07&force=1"))).json();
    expect(body).toMatchObject({ sent: true, forced: true });
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("a different week is not blocked by an earlier marker", async () => {
    writeFileSync(markerPath(), JSON.stringify({ sent: { "2026-11-30": { at: "2026-12-07T00:00:00Z" } } }));
    expect((await (await GET(req("?week=2026-12-07"))).json()).sent).toBe(true);
  });
});

describe("no database", () => {
  it("renders an empty report carrying the warning", async () => {
    state.dbNull = true;
    const body = await (await GET(req("?dry=1&week=2026-12-07"))).json();
    expect(body.rows).toBe(0);
    expect(body.warnings[0]).toMatch(/not configured/);
  });
});
