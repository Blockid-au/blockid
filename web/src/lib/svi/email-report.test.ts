// email-report (S-R4 → G27) — the report e-mail is the 1-page investment
// view rendered from ReportV2 (spec § 6).
//
//   - renderReportEmailHtml: intro, the four dashboard tiles, the verdict
//     block (band letter · label · wording · conviction · verbatim sub-line),
//     Conditions (B / C) or the band-D evidence CTAs with absolute links,
//     the 5 key points, the top 3 improvements, the CTA + share link, CID
//     <img> tags only for inlined PNGs; every label from tbr-v3-strings
//     (EN / VI), never-say safe, no raw citation marker;
//   - reportEmailSummary: the plain-text twin carries the same sections;
//   - weakestChapter picks the lowest scored chapter;
//   - reportFromLegacyArgs lifts the legacy dimResults / criterionResults;
//   - sendReportEmail: no real send — `@/lib/email` is mocked; pins the
//     unchanged subject line, the unsubscribe plumbing, the PDF + CID
//     attachments, the text part, the pipeline document taking precedence,
//     and the idempotency stamp.

import * as screeningModel from "@/lib/report-v2/investor-screening";
import { freeScreeningLeakProbe, LEAK_PROBE_MARK } from "@/lib/report-v2/screening-leak-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { demoReportV2, investmentBandFixture, type InvestmentBandFixture } from "@/lib/report-v2/fixtures";
import { EMAIL_THEME } from "@/lib/email/theme";
import { TBR_V3_STRINGS } from "@/lib/i18n/tbr-v3-strings";
import { alignReportWithAssessmentCard } from "@/lib/svi/assessment-card";
import { buildInvestmentView } from "@/lib/report-v2/investment-view";
import { v4ScoreCell } from "@/lib/report-v2/dashboard-v4";

vi.mock("server-only", () => ({}));

const mail = vi.hoisted(() => ({ send: vi.fn(), footer: vi.fn() }));
vi.mock("@/lib/email", () => ({
  sendEmail: (...a: unknown[]) => mail.send(...a),
  complianceFooter: (...a: unknown[]) => mail.footer(...a),
}));

const db = vi.hoisted(() => ({ sb: null as ReturnType<typeof fakeSupabase> | null }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => db.sb }));

vi.mock("@/lib/pdf/tbr-pdf", () => ({
  renderTbrPdf: async () => ({ buffer: Buffer.from("%PDF-1.7 fake"), pages: 10, level: 0, overBudget: false }),
}));

import { absoluteHref, bandLabelForEmail, inlineVisuals, renderReportEmailHtml, reportEmailContext, reportEmailSummary, reportFromLegacyArgs, sendReportEmail, sendReportEmailToAddress, REPORT_EMAIL_ATTACHMENT_MAX_BYTES, weakestChapter } from "./email-report";

const DASHBOARD = "https://blockid.au/workspace/reports/business?pid=p-1";
const SHARE = "https://blockid.au/tbr/tok-abc";
const EN = TBR_V3_STRINGS.en;
const VI = TBR_V3_STRINGS.vi;

/** The never-say list (docs/design/messaging.md § 11) + a benchmark figure without its n. */
const NEVER_SAY = /AI decides|predicts|Australian average|median \d+(?![^.]*n = )/;

/** Text content of the HTML body (tags stripped, entities decoded). */
function textOf(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function hrefs(html: string): string[] {
  return [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

beforeEach(() => {
  mail.send.mockReset().mockResolvedValue({ ok: true, id: "msg-1" });
  mail.footer.mockReset().mockResolvedValue({ unsubscribeUrl: "https://blockid.au/u/abc", footerHtml: "<p>FOOTER</p>" });
  db.sb = fakeSupabase({
    app_users: [{ id: "u-1", email: "jo@acme.io", startup_name: "Acme Robotics" }],
    svi_accounts: [{ id: "acct-1", startup_name: "Acme Robotics" }],
    svi_snapshots: [{ id: "s-1", report_share_token: "tok-abc", report_email_sent_at: null, account_id: "acct-1", project_id: "p-1", created_at: "2026-09-12T00:00:00Z", svi_total: 74 }],
  });
});

describe("renderReportEmailHtml — the 1-page investment view", () => {
  it("carries the intro, the five v4 tiles, the verdict block, conditions, 5 key points, 3 improvements, the CTA + share link and the PDF line", () => {
    const report = demoReportV2();
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: SHARE, images: { chart: "chart@x", weakest: "weak@x" }, footerHtml: "<p>FOOTER</p>" });
    const text = textOf(html);
    const { view, v4 } = reportEmailContext(report);

    expect(html).toContain("Sample SME Compliance SaaS (demo)");
    expect(text).toContain(EN.emailIntro(report.cover.startupName));
    // G34 BT3: the five page-1 tiles: label · value · sub (· note).
    expect(v4.tiles).toHaveLength(5);
    for (const tile of v4.tiles) {
      expect(text).toContain(tile.label);
      expect(text).toContain(tile.value);
      expect(text).toContain(tile.sub);
      if (tile.note) expect(text).toContain(tile.note);
    }
    expect(text).toContain(`${view.evidenceConfidence} %`);
    // Verdict block.
    expect(html).toContain(`>${view.band}<span`);
    expect(text).toContain(view.bandLabel);
    expect(text).toContain(view.bandWording);
    expect(text).toContain(view.convictionLine);
    expect(text).toContain(EN.subline);
    // The demo is band B → Conditions list with the same rows as the view.
    expect(view.band).toBe("B");
    expect(view.conditions.length).toBeGreaterThan(0);
    expect(text).toContain(EN.conditions);
    for (const cond of view.conditions) expect(text).toContain(cond.text);
    expect(text).not.toContain(EN.evidenceCtas);
    // Key points: five, in order.
    expect(view.keyPoints).toHaveLength(5);
    expect((html.match(/<li style="margin:0 0 5px 0;">/g) ?? []).length).toBe(5);
    for (const kp of view.keyPoints) expect(text).toContain(textOf(esc(kp)));
    // Improvements: exactly 3 rows, action · +lift SVI · window.
    expect(text).toContain(EN.emailImprovements);
    const rows = view.improvementPlan.slice(0, 3);
    expect(rows).toHaveLength(3);
    expect((html.match(/<td style="padding:8px;border-bottom:1px solid #e5e7eb;line-height:1.45;">/g) ?? []).length).toBe(3);
    for (const step of rows) {
      expect(text).toContain(EN.lift(step.expectedLift));
      expect(text).toContain(EN.window[step.window]);
    }
    expect(text).toContain(EN.planNote);
    // CTA + share link + images + PDF + footer.
    expect(html).toContain(`href="${esc(DASHBOARD)}"`);
    expect(text).toContain(EN.emailOpenFull);
    expect(html).toContain(SHARE);
    expect(html).toContain('src="cid:chart@x"');
    expect(html).toContain('src="cid:weak@x"');
    expect(html).not.toContain("cid:null");
    expect(html).toContain("The PDF is attached");
    expect(html).toContain("<p>FOOTER</p>");
  });

  it("omits images, the share line and the PDF line when none is available", () => {
    const html = renderReportEmailHtml({ report: demoReportV2(), dashboardUrl: "https://x", shareUrl: null, pdfAttached: false });
    expect(html).not.toContain("cid:");
    expect(html).not.toContain("The PDF is attached");
    expect(html).not.toContain("/tbr/");
  });

  it("uses inline styles only, the light palette and tabular numbers", () => {
    const html = renderReportEmailHtml({ report: demoReportV2(), dashboardUrl: DASHBOARD, shareUrl: SHARE });
    expect(html).not.toMatch(/<style|<link|class="/);
    for (const hex of [EMAIL_THEME.inkMuted, EMAIL_THEME.navy, EMAIL_THEME.action, EMAIL_THEME.sunken]) expect(html).toContain(hex);
    expect(html).toContain("font-variant-numeric:tabular-nums");
    // No dark ground anywhere.
    expect(html).not.toMatch(/background:#0[0-9a-f]{5};/i);
  });

  it.each(["A", "B", "C", "D"] as const satisfies readonly InvestmentBandFixture[])("band %s fixture renders; D shows the evidence CTAs, A no conditions", (band) => {
    const f = investmentBandFixture(band);
    const html = renderReportEmailHtml({ report: f.report, dashboardUrl: DASHBOARD, shareUrl: SHARE, assessment: f.assessment });
    const text = textOf(html);
    const aligned = alignReportWithAssessmentCard(f.report, f.assessment);
    const view = buildInvestmentView(aligned.report, aligned.card, "en");
    expect(view.band).toBe(band);
    expect(html).toContain(`>${band}<span`);
    expect(text).toContain(EN.bandLabel[band]);
    expect(text).toContain(EN.subline);
    expect(view.keyPoints).toHaveLength(5);
    expect((html.match(/<li style="margin:0 0 5px 0;">/g) ?? []).length).toBe(5);
    expect((html.match(/<td style="padding:8px;border-bottom:1px solid #e5e7eb;line-height:1.45;">/g) ?? []).length).toBe(3);
    if (band === "A") {
      expect(view.conditions).toEqual([]);
      expect(text).not.toContain(EN.conditions);
      expect(text).not.toContain(EN.evidenceCtas);
    } else if (band === "D") {
      expect(view.evidenceCtas.length).toBeGreaterThan(0);
      expect(text).toContain(EN.evidenceCtas);
      expect(text).not.toContain(`${EN.conditions} 1.`);
      for (const cta of view.evidenceCtas) {
        expect(text).toContain(cta.label);
        expect(html).toContain(`href="${esc(absoluteHref(cta.href, "https://blockid.au"))}"`);
      }
    } else {
      expect(view.conditions.length).toBeGreaterThan(0);
      expect(text).toContain(EN.conditions);
      for (const cond of view.conditions) expect(text).toContain(cond.text);
    }
    // Every link is absolute.
    for (const href of hrefs(html)) expect(href, `absolute link: ${href}`).toMatch(/^https?:\/\//);
    // No raw citation marker, never-say safe.
    expect(text).not.toContain("[ev:");
    expect(text).not.toMatch(/\[unevidenced\]/i);
    expect(text).not.toMatch(NEVER_SAY);
  });

  it("VI locale renders the VI strings with diacritics", () => {
    const report = { ...demoReportV2(), locale: "vi" as const };
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: SHARE });
    const text = textOf(html);
    expect(text).toContain(VI.emailIntro(report.cover.startupName));
    expect(text).toContain(VI.subline);
    expect(text).toContain(VI.emailImprovements);
    expect(text).toContain(VI.emailOpenFull);
    expect(text).toContain(VI.sec.keyPoints);
    expect(text).toMatch(/[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/i);
    expect(text).not.toContain(EN.subline);
    expect(text).not.toMatch(NEVER_SAY);
  });
});

describe("reportEmailSummary — the plain-text twin", () => {
  it("carries tiles, verdict, conditions, key points, improvements and links", () => {
    const report = demoReportV2();
    const { view, v4 } = reportEmailContext(report);
    const text = reportEmailSummary(report, "en", { dashboardUrl: DASHBOARD, shareUrl: SHARE });
    for (const tile of v4.tiles) expect(text).toContain(`${tile.label}: ${tile.value}`);
    expect(text).toContain(`${EN.sec.investmentView}: ${view.band} — ${view.bandLabel}`);
    expect(text).toContain(EN.subline);
    expect(text).toContain(EN.conditions);
    for (const cond of view.conditions) expect(text).toContain(cond.text);
    expect(text).toContain(EN.sec.keyPoints);
    expect(text).toContain("5. ");
    expect(text).toContain(EN.emailImprovements);
    expect(text).toContain(EN.lift(view.improvementPlan[0].expectedLift));
    expect(text).toContain(`${EN.emailOpenFull} ${DASHBOARD}`);
    expect(text).toContain(SHARE);
    expect(text).not.toContain("[ev:");
    expect(text).not.toMatch(NEVER_SAY);
  });

  it("band D lists the evidence CTAs as absolute links; the locale argument switches the strings", () => {
    const f = investmentBandFixture("D");
    const text = reportEmailSummary(f.report, "en", { assessment: f.assessment, baseUrl: "https://blockid.au" });
    expect(text).toContain(EN.evidenceCtas);
    expect(text).toMatch(/: https:\/\/blockid\.au\//);
    const vi = reportEmailSummary(f.report, "vi", { assessment: f.assessment });
    expect(vi).toContain(VI.evidenceCtas);
    expect(vi).toContain(VI.subline);
  });
});

describe("weakestChapter / reportFromLegacyArgs / bandLabelForEmail / absoluteHref", () => {
  it("picks the lowest scored chapter and ignores pending ones", () => {
    const report = demoReportV2();
    expect(weakestChapter(report)?.dim).toBe("svm"); // 65 in the demo
    report.dimensions = report.dimensions.map((d) => ({ ...d, band: "pending" as const }));
    expect(weakestChapter(report)).toBeNull();
  });

  it("legacy args lift to a valid adapter document that renders", () => {
    const r = reportFromLegacyArgs(
      {
        userId: "u-1",
        projectId: "p-1",
        dimResults: { tre: { score: 61, insights: ["x"] }, mpc: { score: 70 } },
        criterionResults: [{ key: "idea", title: "Idea", primary_dimension: "mpc", weight: 10, score: 74, verdict: "v", strengths: [], gaps: [], next_action: "" }],
        industry: "SaaS",
        stage: "Seed",
      },
      { startupName: "Acme", snapshotId: "s-1" },
    );
    expect(r.source).toBe("adapter");
    expect(r.cover.startupName).toBe("Acme");
    expect(r.dimensions).toHaveLength(8);
    expect(r.cover.dims.tre.score).toBe(61);
    const html = renderReportEmailHtml({ report: r, dashboardUrl: DASHBOARD, shareUrl: null });
    expect(textOf(html)).toContain(EN.subline);
  });

  it("subject-line vocabulary is unchanged", () => {
    expect(bandLabelForEmail("strong").label).toBe("Investor-Ready");
    expect(bandLabelForEmail("developing").label).toBe("Developing");
    expect(bandLabelForEmail("early").label).toBe("Early-Stage");
  });

  it("absoluteHref prefixes internal paths and leaves absolute URLs alone", () => {
    expect(absoluteHref("/workspace/evidence", "https://blockid.au/")).toBe("https://blockid.au/workspace/evidence");
    expect(absoluteHref("workspace/evidence", "https://blockid.au")).toBe("https://blockid.au/workspace/evidence");
    expect(absoluteHref("https://example.com/x", "https://blockid.au")).toBe("https://example.com/x");
  });
});

describe("inlineVisuals", () => {
  it("rasterises the dashboard chart and the weakest primary as CID attachments", async () => {
    const { images, attachments } = await inlineVisuals(demoReportV2());
    expect(attachments.map((a) => a.filename).sort()).toEqual(["chart.png", "weakest.png"]);
    expect(attachments.every((a) => a.contentType === "image/png" && a.cid.endsWith("@blockid.au"))).toBe(true);
    expect(images.chart).toBe(attachments.find((a) => a.filename === "chart.png")!.cid);
    expect(images.weakest).toBe(attachments.find((a) => a.filename === "weakest.png")!.cid);
  }, 30_000);
});

describe("sendReportEmail", () => {
  const legacyArgs = {
    userId: "u-1",
    projectId: "p-1",
    dimResults: { tre: { score: 61 }, mpc: { score: 70 } },
    criterionResults: [],
    industry: "SaaS",
    stage: "Seed",
    baseUrl: "https://blockid.au",
  };

  it("renders the pipeline's ReportV2 (precedence) with the unchanged subject, unsubscribe URL, PDF + inline PNGs + text twin, then stamps the snapshot", async () => {
    const report = demoReportV2();
    const res = await sendReportEmail({ ...legacyArgs, reportV2: report, snapshotId: "s-1" });
    expect(res).toMatchObject({ ok: true, sentTo: "jo@acme.io", shareToken: "tok-abc", pdfAttached: true, reportSource: "pipeline", inlineImages: 2 });
    expect(mail.send).toHaveBeenCalledTimes(1);
    const call = mail.send.mock.calls[0][0] as { to: string; subject: string; html: string; text: string; unsubscribeUrl: string; attachments: Array<{ filename: string; cid?: string }> };
    expect(call.to).toBe("jo@acme.io");
    expect(call.subject).toBe(`Your Trusted Business Report is ready — SVI ${Math.round(report.cover.svi.total)}/100 (${bandLabelForEmail(report.cover.svi.band).label})`);
    expect(call.unsubscribeUrl).toBe("https://blockid.au/u/abc");
    expect(call.html).toContain("Sample SME Compliance SaaS (demo)");
    expect(call.html).toContain(SHARE);
    expect(call.html).toContain(EN.subline);
    expect(call.text).toContain(EN.subline);
    expect(call.text).toContain(SHARE);
    expect(call.attachments.map((a) => a.filename).sort()).toEqual(["BlockID-Business-Report.pdf", "chart.png", "weakest.png"]);
    expect(call.attachments.filter((a) => a.cid)).toHaveLength(2);
    expect(db.sb!.find("svi_snapshots", "update").some((c) => (c.args[0] as { report_email_sent_at?: string }).report_email_sent_at)).toBe(true);
  }, 30_000);

  it("falls back to the adapter over the legacy args when nothing is stored", async () => {
    const res = await sendReportEmail(legacyArgs);
    expect(res.ok).toBe(true);
    // the fake DB returns the snapshot row for readSnapshotReportV2 with no report_v2 → adapter path.
    expect(["adapter", "legacy"]).toContain(res.reportSource);
    const call = mail.send.mock.calls[0][0] as { html: string; subject: string };
    expect(call.html).toContain("Acme Robotics");
    expect(call.subject).toMatch(/^Your Trusted Business Report is ready — SVI \d+\/100/);
  }, 30_000);

  it("is idempotent on report_email_sent_at and honest without a recipient", async () => {
    db.sb = fakeSupabase({
      app_users: [{ id: "u-1", email: "jo@acme.io" }],
      svi_accounts: [{ id: "acct-1", startup_name: "Acme" }],
      svi_snapshots: [{ id: "s-1", report_share_token: "tok", report_email_sent_at: "2026-09-12T00:00:00Z" }],
    });
    expect(await sendReportEmail(legacyArgs)).toMatchObject({ ok: true, reason: "already_sent" });
    expect(mail.send).not.toHaveBeenCalled();
    db.sb = fakeSupabase({ app_users: [{ id: "u-1", email: "" }] });
    expect(await sendReportEmail(legacyArgs)).toMatchObject({ ok: false, reason: "no_email" });
    db.sb = null;
    expect(await sendReportEmail(legacyArgs)).toMatchObject({ ok: false, reason: "supabase_unavailable" });
  });
});

// G28-C — the free-grant / intake run: the same body to an explicit address,
// the signed page + PDF links instead of the workspace / share links.
describe("sendReportEmailToAddress (G28-C free-grant path)", () => {
  const PAGE = "https://blockid.au/analyze/0d4f7c1e-9b2a-4c3d-8e5f-6a7b8c9d0e1f?t=123.sig";
  const PDF = "https://blockid.au/api/analyses/0d4f7c1e-9b2a-4c3d-8e5f-6a7b8c9d0e1f/report.pdf?token=123.sig";

  it("renderReportEmailHtml / reportEmailSummary print the PDF link line (EN + VI label) only when given", () => {
    const report = demoReportV2();
    const html = renderReportEmailHtml({ report, dashboardUrl: PAGE, shareUrl: null, pdfUrl: PDF });
    expect(html).toContain("data-tbr-pdf-link");
    expect(textOf(html)).toContain(`${EN.emailPdfLink} ${PDF}`);
    expect(hrefs(html)).toContain(esc(PDF));
    expect(hrefs(html)).toContain(esc(PAGE));
    expect(renderReportEmailHtml({ report, dashboardUrl: PAGE, shareUrl: null })).not.toContain("data-tbr-pdf-link");
    const text = reportEmailSummary(report, "en", { dashboardUrl: PAGE, pdfUrl: PDF });
    expect(text).toContain(`${EN.emailOpenFull} ${PAGE}`);
    expect(text).toContain(`${EN.emailPdfLink} ${PDF}`);
    expect(reportEmailSummary(report, "vi", { dashboardUrl: PAGE, pdfUrl: PDF })).toContain(`${VI.emailPdfLink} ${PDF}`);
    expect(VI.emailPdfLink).not.toBe(EN.emailPdfLink);
  });

  it("sends to the given address with the paid subject, the investment view, the page + PDF links, the PDF attached, never touching a snapshot", async () => {
    const report = demoReportV2();
    const res = await sendReportEmailToAddress({ to: "guest@example.com", report, pageUrl: PAGE, pdfUrl: PDF, pdf: Buffer.from("%PDF-1.7 fake"), baseUrl: "https://blockid.au" });
    expect(res).toMatchObject({ ok: true, sentTo: "guest@example.com", pdfAttached: true, reportSource: "pipeline", inlineImages: 2 });
    expect(mail.send).toHaveBeenCalledTimes(1);
    const call = mail.send.mock.calls[0][0] as { to: string; subject: string; html: string; text: string; unsubscribeUrl: string; attachments: Array<{ filename: string; cid?: string }> };
    expect(call.to).toBe("guest@example.com");
    expect(call.subject).toBe(`Your Trusted Business Report is ready — SVI ${Math.round(report.cover.svi.total)}/100 (${bandLabelForEmail(report.cover.svi.band).label})`);
    expect(call.unsubscribeUrl).toBe("https://blockid.au/u/abc");
    expect(call.html).toContain(EN.subline);
    expect(hrefs(call.html)).toContain(esc(PAGE));
    expect(hrefs(call.html)).toContain(esc(PDF));
    expect(call.html).not.toContain("/workspace/reports/business");
    expect(call.html).not.toContain("/tbr/");
    expect(call.text).toContain(PDF);
    expect(call.attachments.map((a) => a.filename).sort()).toEqual(["BlockID-Business-Report.pdf", "chart.png", "weakest.png"]);
    expect(textOf(call.html)).not.toMatch(NEVER_SAY);
    expect(db.sb!.find("svi_snapshots", "update")).toHaveLength(0);
  }, 30_000);

  it("attaches nothing over the ceiling (links still carry the PDF), refuses a malformed address, and reports a failed send honestly", async () => {
    const report = demoReportV2();
    const big = Buffer.alloc(REPORT_EMAIL_ATTACHMENT_MAX_BYTES + 1);
    const res = await sendReportEmailToAddress({ to: "guest@example.com", report, pageUrl: PAGE, pdfUrl: PDF, pdf: big });
    expect(res.pdfAttached).toBe(false);
    const call = mail.send.mock.calls[0][0] as { html: string; attachments: Array<{ filename: string }> };
    expect(call.attachments.map((a) => a.filename)).not.toContain("BlockID-Business-Report.pdf");
    expect(hrefs(call.html)).toContain(esc(PDF));
    expect(await sendReportEmailToAddress({ to: "not-an-address", report, pageUrl: PAGE, pdfUrl: null, pdf: null })).toMatchObject({ ok: false, reason: "no_email" });
    mail.send.mockResolvedValueOnce({ ok: false, reason: "smtp_down" });
    expect(await sendReportEmailToAddress({ to: "guest@example.com", report, pageUrl: PAGE, pdfUrl: null, pdf: null })).toMatchObject({ ok: false, reason: "smtp_down", pdfAttached: false });
  }, 30_000);
});

describe("G34 BT3 — page-1 parity (dashboard v4)", () => {
  function pendingSvm() {
    const report = demoReportV2();
    const svm = report.dimensions.find((d) => d.dim === "svm")!;
    svm.band = "pending";
    svm.scoreBreakdown = { base: 35, signals: [], confidenceMultiplier: 0.2, adjustment: 0, assessed: false };
    report.cover.dims.svm = { ...report.cover.dims.svm, band: "pending" };
    return report;
  }

  it("HTML + plain text print the same 5 tiles, key metrics, 8-row scorecard (name · lead · emphasis · score/— · band), top red flag and ≤ 3 questions as the projection", () => {
    const report = pendingSvm();
    const { v4 } = reportEmailContext(report);
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: null });
    const body = textOf(html);
    const text = reportEmailSummary(report);
    for (const surface of [body, text]) {
      for (const tile of v4.tiles) expect(surface).toContain(tile.value);
      expect(surface).toContain(v4.meeting.label);
      for (const m of v4.keyMetrics) expect(surface).toContain(m.statusLabel);
      for (const row of v4.scorecard) {
        expect(surface).toContain(row.title);
        expect(surface).toContain(`Lead · ${row.leadCode}`);
        expect(surface).toContain(row.emphasisLabel);
        expect(surface).toContain(v4ScoreCell(row));
      }
      expect(surface).toContain("— · Pending");
      expect(surface).toContain(v4.redFlags[0]!.text);
      expect(v4.lists.ask.length).toBeLessThanOrEqual(3);
      for (const q of v4.lists.ask) expect(surface).toContain(q.text);
    }
    expect((html.match(/data-tbr-email-scorecard/g) ?? []).length).toBe(1);
    expect((html.match(/<tr><td style=/g) ?? []).length).toBeGreaterThanOrEqual(6 + 8);
  });

  it("G34 BT6: one position line (stage ladder · peer position) in HTML and plain text", () => {
    const report = demoReportV2();
    report.cover.svi = { ...report.cover.svi, cohortPercentile: 62, cohortN: 41 };
    const line = `Stage ladder: ●●●●○ Scaling · Peer position: p62 of ${report.cover.stageLabel} cohort (n = 41)`;
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: null });
    expect((html.match(/data-tbr-email-position/g) ?? []).length).toBe(1);
    expect(textOf(html)).toContain(line);
    expect(reportEmailSummary(report)).toContain(line);
  });

  it("stays transactional: no price, offer, upgrade or pricing link in the page-1 block", () => {
    const report = demoReportV2(); report.tier = "free";
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: null });
    const text = reportEmailSummary(report);
    for (const body of [textOf(html), text]) expect(body).not.toMatch(/upgrade|unlock the full|pricing|discount|offer|credits?\b|A\$\d+(\.\d+)? (?:\+ GST|inc)/i);
    for (const href of hrefs(html)) expect(href).not.toMatch(/pricing|checkout|upgrade/);
  });

  it("free leak probe: no locked-chapter detail in the page-1 block (lists, flags, metrics, scorecard)", () => {
    const { report, secrets } = freeScreeningLeakProbe();
    const { v4 } = reportEmailContext(report);
    const json = JSON.stringify(v4);
    expect(json).not.toContain(LEAK_PROBE_MARK);
    for (const secret of secrets) expect(json).not.toContain(secret);
  });
});

describe("investor screening email parity", () => {
  it.each(["en", "vi"] as const)("carries six stored-context statuses and no more than three questions in %s", locale => {
    const report = { ...demoReportV2(), locale };
    const screening = screeningModel.buildInvestorScreening(report, locale);
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: null });
    const text = reportEmailSummary(report);
    for (const signal of screening.signals) {
      expect(textOf(html)).toContain(`${signal.label}: ${signal.statusLabel}`);
      expect(text).toContain(`${signal.label}: ${signal.statusLabel}`);
    }
    expect(screening.questions.length).toBeLessThanOrEqual(3);
    for (const question of screening.questions) { expect(textOf(html)).toContain(question.text); expect(text).toContain(question.text); }
    expect(textOf(html)).toContain(screening.scopeNote);
    expect(text).toContain(screening.scopeNote);
  });
  it("shows every signal's status (not 'locked') when the original free chapters are cards, with detail still gated (D24-b)", () => {
    const report = demoReportV2(); report.tier = "free";
    report.dimensions = report.dimensions.map(ch => ({ ...ch, renderAs: "card" }));
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: null });
    const text = reportEmailSummary(report);
    for (const signal of screeningModel.buildInvestorScreening(report).signals) {
      expect(signal.status).not.toBe("locked");
      expect(signal.detailLocked).toBe(true);
      expect(textOf(html)).toContain(`${signal.label}: ${signal.statusLabel}`);
      expect(text).toContain(`${signal.label}: ${signal.statusLabel}`);
      expect(textOf(html)).not.toContain(`${signal.label}: Details in the full report`);
      expect(text).not.toContain(`${signal.label}: Details in the full report`);
    }
    expect(screeningModel.buildInvestorScreening(report).questions).toHaveLength(0);
  });
  it("never leaks locked-chapter evidence ids, findings, bullets or citations into the e-mail (D24-b)", () => {
    const { report, secrets } = freeScreeningLeakProbe();
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: null });
    const text = reportEmailSummary(report);
    for (const body of [html, textOf(html), text]) {
      expect(body).not.toContain(LEAK_PROBE_MARK);
      for (const secret of secrets) expect(body).not.toContain(secret);
    }
    for (const signal of screeningModel.buildInvestorScreening(report).signals) expect(text).toContain(`${signal.label}: ${signal.statusLabel}`);
  });
  it("escapes screening fields in HTML while preserving plain-text content", () => {
    const report = demoReportV2();
    const screening = screeningModel.buildInvestorScreening(report);
    const payload = '<img src=x onerror="bad"> & context';
    screening.signals[0].label = payload;
    screening.signals[0].statusLabel = payload;
    screening.scopeNote = payload;
    screening.questions = [{ signalKey: "team", text: payload, evidenceIds: [] }];
    const spy = vi.spyOn(screeningModel, "buildInvestorScreening").mockReturnValue(screening);
    try {
      const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: null });
      expect(html).not.toContain(payload);
      expect(html).toContain("&lt;img src=x onerror=&quot;bad&quot;&gt; &amp; context");
      expect(reportEmailSummary(report)).toContain(payload);
    } finally { spy.mockRestore(); }
  });
});

describe("G37-B — valued as at in the report e-mail", () => {
  it("the valuation tile (HTML) and the plain-text twin carry the as-at line", () => {
    const report = { ...demoReportV2(), generatedAt: "2026-12-12T01:00:00.000Z" };
    const html = renderReportEmailHtml({ report, dashboardUrl: DASHBOARD, shareUrl: SHARE });
    if (report.valuation.status !== "unavailable") {
      expect(html).toContain("data-tbr-email-valued-as-at");
      expect(html).toContain("Valued as at 12 Dec 2026 (AEDT)");
      expect(reportEmailSummary(report)).toContain("Valued as at 12 Dec 2026 (AEDT)");
    }
  });
});
