// G37-B — PDF + DOCX twins print the KPI table, the competitor table and the
// "Valued as at" line on a Full report, and none of the tables on the free cut.
import { describe, expect, it, vi } from "vitest";
import { PDFParse } from "pdf-parse";
import JSZip from "jszip";
import { sampleMarketResearch } from "@/lib/research/market-research-fixtures";
import { demoReportV2 } from "@/lib/report-v2/fixtures";
import { withReportExtras } from "@/lib/report-v2/report-extras";
import { projectReportForTier } from "@/lib/report-v2/tier-projection";

vi.mock("server-only", () => ({}));

import { renderTbrPdf } from "./tbr-pdf";
import { generateTbrDocx } from "@/lib/docx/tbr-docx";

async function pdfText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try { return (await parser.getText()).pages.map((p) => p.text).join("\n").replace(/\s+/g, " "); } finally { await parser.destroy(); }
}
async function docxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")!.async("string");
  return xml.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

const report = () => withReportExtras({ ...demoReportV2(), generatedAt: "2026-12-12T01:00:00.000Z" }, {
  marketResearch: sampleMarketResearch(),
  competitiveResearch: { competitors: [{ name: "Zeller", note: "Terminals and business banking", strengths: ["Free terminal"], weaknesses: ["Newer brand"] }] },
});

describe("TBR PDF / DOCX — G37-B blocks", () => {
  it("Full PDF: valued-as-at, competitor table, KPI table", async () => {
    const { buffer } = await renderTbrPdf(report());
    const text = await pdfText(buffer);
    expect(text).toContain("Valued as at 12 Dec 2026 (AEDT)");
    expect(text).toContain("Competitor & alternative comparison");
    expect(text).toContain("BetaPay");
    expect(text).toContain("AI-identified, unverified");
    expect(text).toContain("KPIs & 30/60/90-day targets");
    expect(text).toMatch(/No data yet — collect via/);
  }, 60_000);

  it("free cut PDF prints neither table", async () => {
    const { buffer } = await renderTbrPdf(projectReportForTier(report(), "free"));
    const text = await pdfText(buffer);
    expect(text).not.toContain("KPIs & 30/60/90-day targets");
    expect(text).not.toContain("Competitor & alternative comparison");
  }, 60_000);

  it("Full DOCX: valued-as-at, competitor table, KPI table", async () => {
    const text = await docxText(await generateTbrDocx(report()));
    expect(text).toContain("Valued as at 12 Dec 2026 (AEDT)");
    expect(text).toContain("Competitor & alternative comparison");
    expect(text).toContain("KPIs & 30/60/90-day targets");
  }, 60_000);
});
