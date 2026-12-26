// G42-B — shared wording for the page and the e-mails.

import { fmtDuration } from "@/lib/admin/submissions-report-render";
import type { Read } from "./query";

export const n = (v: number): string => v.toLocaleString("en-AU");
export const pct = (part: number, whole: number): string => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—");
export const secs = (v: number | null): string => (v === null ? "—" : fmtDuration(Math.round(v)));

export const NOT_ENABLED = "Not enabled yet";
export const UNAVAILABLE = "Unavailable";

/** The figure, or why there is none. Never 0 for a failed read. */
export function show<T>(r: Read<T>, pick: (v: T) => string): string {
  return r.state === "ok" ? pick(r.value) : r.state === "not_enabled" ? NOT_ENABLED : UNAVAILABLE;
}

export function sydneyWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}
export function sydneyDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" });
}

/** What the reader needs to know about the tracking window, or null when it is fully covered. */
export function trackingNote(since: Read<string | null>, from: string): string | null {
  if (since.state !== "ok") return "The start of visit tracking could not be read.";
  if (since.value === null) return "Visit tracking has not recorded anything yet, so there are no visit numbers. Accounts, submissions and payments below are complete.";
  if (Date.parse(since.value) > Date.parse(from)) return `Visit tracking began ${sydneyWhen(since.value)} (Sydney). Earlier visits in this period were not recorded.`;
  return null;
}
