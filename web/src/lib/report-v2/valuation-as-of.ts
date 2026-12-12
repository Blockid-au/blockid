// G37-B — "Valued as at <date> (AEST/AEDT)".
//
// A valuation is a point-in-time figure: the CFO model ran on the inputs it
// had when the report was generated. `valuation.asOf` stores that calendar
// date in Australia/Sydney (YYYY-MM-DD); every surface (web valuation
// section + page-1 tile, PDF, DOCX, e-mail tile) prints the same line.
// Documents stored before G37 have no `asOf` — their valuation was computed
// at generation, so `generatedAt` gives the same date.
//
// The zone label is the one in force on that date (AEST UTC+10, AEDT UTC+11
// during daylight saving) — never a hard-coded "AEST" on a summer date.
//
// Pure, client-safe.

import { isValuationAvailable, type ReportV2 } from "./schema";

export const VALUATION_TIME_ZONE = "Australia/Sydney" as const;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Calendar date (YYYY-MM-DD) of an instant in Australia/Sydney; null for an unparseable input. */
export function sydneyIsoDate(at: string | number | Date): string | null {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  const out = new Intl.DateTimeFormat("en-CA", { timeZone: VALUATION_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return ISO_DATE.test(out) ? out : null;
}

/** "AEST" or "AEDT" — the Sydney zone in force at local midday on that date. */
export function sydneyZoneLabel(isoDate: string): "AEST" | "AEDT" {
  const m = ISO_DATE.exec(isoDate);
  if (!m) return "AEST";
  // 02:00 UTC = 12:00 / 13:00 in Sydney, well clear of the 02:00–03:00 local switch.
  const noon = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 2));
  const part = new Intl.DateTimeFormat("en-AU", { timeZone: VALUATION_TIME_ZONE, timeZoneName: "shortOffset" }).formatToParts(noon).find((p) => p.type === "timeZoneName")?.value ?? "";
  return /\+11/.test(part) ? "AEDT" : "AEST";
}

/** The as-at date of a report's valuation: the stored `asOf`, else the generation date (Sydney). Null when no valuation is published. */
export function valuationAsOf(report: Pick<ReportV2, "valuation" | "generatedAt">): string | null {
  const v = report.valuation;
  if (!isValuationAvailable(v)) return null;
  if (typeof v.asOf === "string" && ISO_DATE.test(v.asOf)) return v.asOf;
  return sydneyIsoDate(report.generatedAt);
}

/** "Valued as at 12 Dec 2026 (AEDT)" / "Định giá tại ngày 12/12/2026 (AEDT)". */
export function valuedAsAtLine(isoDate: string, locale: string | null | undefined = "en"): string {
  const m = ISO_DATE.exec(isoDate);
  if (!m) return "";
  const [, y, mo, d] = m;
  const zone = sydneyZoneLabel(isoDate);
  if (locale === "vi") return `Định giá tại ngày ${Number(d)}/${Number(mo)}/${y} (${zone})`;
  return `Valued as at ${Number(d)} ${MONTHS_EN[Number(mo) - 1]} ${y} (${zone})`;
}

/** The line for a report, or null when its valuation is unavailable. */
export function reportValuedAsAtLine(report: Pick<ReportV2, "valuation" | "generatedAt">, locale?: string | null): string | null {
  const asOf = valuationAsOf(report);
  return asOf ? valuedAsAtLine(asOf, locale) : null;
}
