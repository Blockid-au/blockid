// G39-C — the weekly submissions report as a PDF attachment (landscape A4):
// totals block + one row per submission (title / host / summary, kind,
// status, valuation, AI cost, duration, paid, masked customer). Noto Sans when
// bundled (Vietnamese company names keep their tone marks), Helvetica +
// pdfSafeText otherwise. Founder-only ops document: e-mails are masked
// upstream (SubmissionRow never carries a raw address).

import * as React from "react";
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { pdfFontsForLocale, vietnameseHyphenation } from "./fonts";
import { pdfSafeText } from "@/lib/report-visuals/pdf-text";
import { BILLING_LABELS, KIND_LABELS, STATUS_LABELS, type SubmissionsReport } from "@/lib/admin/submissions-report";
import { aiCostText, fmtAud, fmtDuration, fmtUsd, fmtWhen, headlineText, valuationText } from "@/lib/admin/submissions-report-render";

const INK = "#0f172a";
const MUTED = "#475569";
const LINE = "#e2e8f0";
const NAVY = "#1e3a8a";
const CYAN = "#0891b2";

const COLS = [
  { key: "when", label: "When (Sydney)", width: "9%" },
  { key: "business", label: "Business", width: "30%" },
  { key: "kind", label: "Kind", width: "13%" },
  { key: "status", label: "Status", width: "7%" },
  { key: "valuation", label: "Valuation", width: "12%" },
  { key: "ai", label: "AI cost", width: "8%" },
  { key: "took", label: "Took", width: "6%" },
  { key: "paid", label: "Paid", width: "5%" },
  { key: "customer", label: "Customer", width: "10%" },
] as const;

export function SubmissionsReportPDF({ report }: { report: SubmissionsReport }) {
  const fonts = pdfFontsForLocale("vi");
  const t = (v: unknown) => pdfSafeText(v, { unicode: fonts.unicode });
  const st = StyleSheet.create({
    page: { paddingVertical: 28, paddingHorizontal: 30, fontFamily: fonts.regular, fontSize: 7.5, color: INK, backgroundColor: "#ffffff" },
    bold: { fontFamily: fonts.bold, ...(fonts.boldWeight ? { fontWeight: fonts.boldWeight } : {}) },
    eyebrow: { fontSize: 7, color: CYAN, textTransform: "uppercase", letterSpacing: 0.6 },
    title: { fontSize: 16, marginTop: 2, color: INK },
    sub: { fontSize: 8, color: MUTED, marginTop: 3, marginBottom: 8 },
    bar: { height: 3, backgroundColor: NAVY, marginBottom: 10 },
    tiles: { flexDirection: "row", flexWrap: "wrap", marginBottom: 8 },
    tile: { width: "16.66%", padding: 5, borderWidth: 1, borderColor: LINE, borderStyle: "solid" },
    tileLabel: { fontSize: 6.5, color: MUTED, textTransform: "uppercase" },
    tileValue: { fontSize: 11, marginTop: 1 },
    tileSub: { fontSize: 6.5, color: MUTED, marginTop: 1 },
    tr: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: LINE, borderBottomStyle: "solid" },
    th: { padding: 3, fontSize: 6.5, color: MUTED, textTransform: "uppercase", backgroundColor: "#f8fafc" },
    td: { padding: 3 },
    muted: { color: MUTED },
    host: { color: CYAN },
    foot: { fontSize: 6.5, color: MUTED, marginTop: 8 },
  });
  const tot = report.totals;
  const tiles: Array<[string, string, string]> = [
    ["Submissions", String(tot.submissions), `${tot.byKind.valuation} valuation · ${tot.byKind.business_report} business · ${tot.byKind.funding_report} funding`],
    ["People", String(tot.people.identified + tot.people.anonymous), `${tot.people.identified} with e-mail · ${tot.people.anonymous} anonymous`],
    ["Revenue", fmtAud(tot.revenueAudCents), tot.refundedAudCents ? `${fmtAud(tot.refundedAudCents)} refunded` : `${tot.byBilling.paid} paid`],
    ["AI cost", fmtUsd(tot.ai.totalUsd), `avg ${fmtUsd(tot.ai.avgPerReportUsd)} · ${tot.ai.unknownCount} unknown`],
    ["Duration", `p50 ${fmtDuration(tot.duration.p50Sec)}`, `p90 ${fmtDuration(tot.duration.p90Sec)} · n=${tot.duration.n}`],
    ["Failures", String(tot.failures), `${tot.valuations} with a valuation`],
  ];
  const excluded = report.excluded.qa + report.excluded.internal;

  return (
    <Document title={`BlockID submissions — ${report.period.label}`} author="BlockID.au" subject="Submissions report" creator="BlockID.au">
      <Page size="A4" orientation="landscape" style={st.page} wrap>
        <View style={st.bar} />
        <Text style={st.eyebrow}>BlockID.au · founder ops report</Text>
        <Text style={[st.title, st.bold]}>Submissions report</Text>
        <Text style={st.sub}>
          {t(`${report.period.label} · generated ${fmtWhen(report.generatedAt)} Sydney · ${headlineText(report)}`)}
          {excluded ? t(` · ${excluded} QA / internal excluded`) : ""}
        </Text>
        <View style={st.tiles}>
          {tiles.map(([label, value, sub]) => (
            <View key={label} style={st.tile}>
              <Text style={st.tileLabel}>{t(label)}</Text>
              <Text style={[st.tileValue, st.bold]}>{t(value)}</Text>
              <Text style={st.tileSub}>{t(sub)}</Text>
            </View>
          ))}
        </View>

        <View style={st.tr} fixed>
          {COLS.map((c) => (
            <View key={c.key} style={[st.th, { width: c.width }]}>
              <Text>{c.label}</Text>
            </View>
          ))}
        </View>
        {report.rows.length === 0 ? (
          <View style={st.tr}>
            <View style={[st.td, { width: "100%" }]}>
              <Text style={st.muted}>No submissions in this period.</Text>
            </View>
          </View>
        ) : null}
        {report.rows.map((r) => (
          <View key={`${r.source}:${r.id}`} style={st.tr} wrap={false}>
            <View style={[st.td, { width: COLS[0].width }]}><Text style={st.muted}>{t(fmtWhen(r.createdAt))}</Text></View>
            <View style={[st.td, { width: COLS[1].width }]}>
              <Text style={st.bold}>{t(r.title)}</Text>
              {r.websiteHost ? <Text style={st.host} hyphenationCallback={vietnameseHyphenation}>{t(r.websiteHost)}</Text> : null}
              {r.summary ? <Text style={st.muted}>{t(r.summary)}</Text> : null}
            </View>
            <View style={[st.td, { width: COLS[2].width }]}>
              <Text>{t(KIND_LABELS[r.kind])}</Text>
              <Text style={st.muted}>{t(`${r.product} · ${BILLING_LABELS[r.billing]}`)}</Text>
            </View>
            <View style={[st.td, { width: COLS[3].width }]}><Text>{t(`${STATUS_LABELS[r.status]}${r.flag ? ` [${r.flag}]` : ""}`)}</Text></View>
            <View style={[st.td, { width: COLS[4].width }]}><Text>{t(valuationText(r))}</Text></View>
            <View style={[st.td, { width: COLS[5].width }]}><Text>{t(aiCostText(r))}</Text></View>
            <View style={[st.td, { width: COLS[6].width }]}><Text>{t(fmtDuration(r.durationSec))}</Text></View>
            <View style={[st.td, { width: COLS[7].width }]}><Text>{r.paidAudCents !== null ? t(fmtAud(r.paidAudCents)) : "—"}</Text></View>
            <View style={[st.td, { width: COLS[8].width }]}><Text hyphenationCallback={vietnameseHyphenation}>{t(r.emailMasked ?? "anonymous")}</Text></View>
          </View>
        ))}

        <Text style={st.foot}>
          {t(
            "AI cost: pipeline = the run's own telemetry; est. = ai_runs ledger rows in the run's time window (same user); unknown = not recorded. " +
              `Ledger total for the period: ${fmtUsd(tot.ai.ledgerUsd)}. Valuation = the stored CFO consensus only (SVI-based ranges are never shown). ` +
              "Summaries are stored report text, not regenerated. Customer e-mails are masked — founder-only ops data.",
          )}
          {report.warnings.length ? t(` Data warnings: ${report.warnings.join(" | ")}`) : ""}
        </Text>
        <Text style={[st.foot, { textAlign: "right" }]} fixed render={({ pageNumber, totalPages }) => `Page ${pageNumber} / ${totalPages}`} />
      </Page>
    </Document>
  );
}

export async function renderSubmissionsReportPdf(report: SubmissionsReport): Promise<Buffer> {
  return renderToBuffer(<SubmissionsReportPDF report={report} />);
}
