// G39-C — the weekly submissions PDF: renders a real PDF with the period,
// totals, one row per submission (Vietnamese name kept when Noto Sans is
// bundled), masked customers only, and an empty-period line.

import { describe, expect, it } from "vitest";
import { PDFParse } from "pdf-parse";
import { renderSubmissionsReportPdf } from "./submissions-report-pdf";
import { buildSubmissionsReport, sydneyWeekPeriod, type SubmissionsInput } from "@/lib/admin/submissions-report";

async function text(buf: Buffer): Promise<string> {
  expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  try {
    return (await parser.getText()).pages.map((p) => p.text).join(" ").replace(/\s+/g, " ");
  } finally {
    await parser.destroy();
  }
}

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
    aiLedgerUsd: 0.2,
    ...over,
  };
}

const PERIOD = sydneyWeekPeriod("2026-12-07");

describe("renderSubmissionsReportPdf", () => {
  it("prints the period, totals and each row with a masked customer", async () => {
    const report = buildSubmissionsReport(
      input({
        analyses: [
          {
            id: "a1",
            created_at: "2026-12-08T01:00:00.000Z",
            input_kind: "website",
            input_url: "https://nhattienchung.vn",
            full_report_status: "done",
            full_report_email: "minh@nhattienchung.vn",
            fr_version: "tbr-v2",
            fr_company: "Nhất Tiến Chung",
            fr_pipeline: { costUsd: 0.0997, durationMs: 219_412 },
            fr_thesis: "IT infrastructure partner for AU sovereign cloud.",
            fr_val_status: "unavailable",
            fr_val_reason: "A reliable valuation is unavailable. No revenue statement was found.",
          },
        ],
      }),
      { period: PERIOD, now: new Date("2026-12-13T21:25:00Z") },
    );
    const out = await text(await renderSubmissionsReportPdf(report));
    expect(out).toContain("Submissions report");
    expect(out).toContain("Sydney week");
    expect(out).toMatch(/Nh(ấ|a)t Ti(ế|e)n Chung/);
    expect(out).toContain("nhattienchung.vn");
    expect(out).toContain("m***@nhattienchung.vn");
    expect(out).not.toContain("minh@");
    expect(out).toContain("US$0.0997");
    expect(out).toContain("3m 39s");
    expect(out).toContain("No revenue statement was found.");
  });

  it("an empty period still renders", async () => {
    const out = await text(await renderSubmissionsReportPdf(buildSubmissionsReport(input(), { period: PERIOD })));
    expect(out).toContain("No submissions in this period.");
  });
});
