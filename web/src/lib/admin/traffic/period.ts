// G42-B — report windows for /admin/traffic and the two daily e-mails.
//
//   24h   the 24 hours before `until`
//   7d    the Sydney day of `until` and the 6 before it
//   30d   the Sydney day of `until` and the 29 before it
//
// `until` is explicit so a page can be opened on exactly the window an e-mail
// covered: the e-mails use reportCutoff() (the last 22:00 UTC) whatever minute
// cron starts them, and link to the page with the same instant.

import { sydneyDateKey } from "@/lib/time/au-business-days";
import { sydneyInstant } from "@/lib/verified-review/sla";

export type TrafficRange = "24h" | "7d" | "30d";
export const TRAFFIC_RANGES: readonly TrafficRange[] = ["24h", "7d", "30d"];

export interface TrafficPeriod {
  range: TrafficRange;
  from: string;
  /** Exclusive. */
  until: string;
  /** True when `until` was given (an e-mail link), not "now". */
  fixed: boolean;
  label: string;
  days: 1 | 7 | 30;
}

const DAY_MS = 86_400_000;

export function shiftDay(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

export function resolveTrafficPeriod(opts: { range?: string | null; until?: string | null; now?: Date } = {}): TrafficPeriod {
  const now = opts.now ?? new Date();
  const range = TRAFFIC_RANGES.find((r) => r === opts.range) ?? "7d";
  const asked = opts.until ? Date.parse(opts.until) : Number.NaN;
  const fixed = Number.isFinite(asked) && asked <= now.getTime();
  const until = fixed ? new Date(asked) : now;
  const days = range === "24h" ? 1 : range === "7d" ? 7 : 30;
  // Just before `until`, so a cut-off on midnight belongs to the day it closes.
  const lastDay = sydneyDateKey(new Date(until.getTime() - 1));
  const from = range === "24h" ? new Date(until.getTime() - DAY_MS) : sydneyInstant(shiftDay(lastDay, -(days - 1)), 0);
  return {
    range,
    from: from.toISOString(),
    until: until.toISOString(),
    fixed,
    days,
    label: range === "24h" ? "24 hours" : `${days} Sydney days, the last one part-way`,
  };
}

/** The last 22:00 UTC at or before `now`: both e-mails (22:30 and 22:43 UTC) report to this instant. */
export function reportCutoff(now: Date): Date {
  const cut = new Date(now);
  cut.setUTCHours(22, 0, 0, 0);
  return cut.getTime() <= now.getTime() ? cut : new Date(cut.getTime() - DAY_MS);
}

export function trafficHref(range: TrafficRange, until?: string | null): string {
  const p = new URLSearchParams({ range });
  if (until) p.set("until", until);
  return `/admin/traffic?${p.toString()}`;
}
