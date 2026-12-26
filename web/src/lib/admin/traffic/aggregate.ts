// G42-B — pure aggregation of the `source='web'` analytics events (contract:
// docs/plans/g42-real-traffic-full-review-2026-12-25.md § 2).
//
// session_id is a hash salted per Sydney day, so one id = one VISITOR-DAY: the
// same person on two days is two. A row without a session_id falls back to its
// account / consented visitor id for that day; with none of the three (GPC /
// DNT) it counts as a view only — it cannot be placed in a visit, so it never
// enters visitor-days, entry / exit pages, sources or paths.
//
// Identity (§ 5): account = signed in, visitor = consented first-party cookie,
// day = neither. Only account and visitor rows can be recognised on another
// day, so `known` (people, came back) is built from those two and never from
// `day` rows.
//
// Input rows must be `traffic='human'` and sorted by ts. The event writer
// inserts in batches that share one timestamp, so the order of two pages in the
// same batch is unknown: those pairs are left out of the paths and counted in
// `unorderedPairs` rather than guessed.

import { sydneyDateKey } from "@/lib/time/au-business-days";
import { percentile } from "@/lib/admin/submissions-report";
import { shiftDay, type TrafficPeriod } from "./period";

export interface WebEventRow {
  id: string;
  ts: string;
  event_name: string;
  session_id: string | null;
  user_id: string | null;
  visitor_id: string | null;
  identity: string | null;
  path: string | null;
  ref_host: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  device: string | null;
  country: string | null;
  seconds: string | number | null;
  scroll_pct: string | number | null;
  surface: string | null;
  input_kind: string | null;
  outcome: string | null;
  reason: string | null;
}

export interface TrendPoint {
  key: string;
  label: string;
  views: number;
  visitorDays: number;
}
export interface PageStat {
  path: string;
  views: number;
  visitorDays: number;
  medianSeconds: number | null;
  medianScroll: number | null;
  /** Visits that ended here / views here that belong to a visit. */
  exitShare: number | null;
}
export interface Share {
  key: string;
  visitorDays: number;
  views: number;
}
export interface PathStep {
  from: string;
  to: string;
  count: number;
}
export type AttemptOutcome = "started" | "submitted" | "rejected" | "failed" | "completed";
export const ATTEMPT_OUTCOMES: readonly AttemptOutcome[] = ["started", "submitted", "rejected", "failed", "completed"];
export interface AttemptStat {
  surface: string;
  inputKind: string;
  outcomes: Record<AttemptOutcome, number>;
}

export type IdentityLevel = "account" | "visitor" | "day";
export const IDENTITY_LEVELS: readonly IdentityLevel[] = ["account", "visitor", "day"];

export interface WebTraffic {
  /** Views and visitor-days per identity level; a visit takes its best level. */
  identity: Record<IdentityLevel, { views: number; visitorDays: number }>;
  /** People we can recognise again (account or consented cookie) — never `day`. */
  known: { people: number; cameBack: number };
  views: number;
  visitorDays: number;
  /** Views from visitors who opted out of being linked (no session). */
  unlinkedViews: number;
  engaged: { medianSeconds: number | null; totalSeconds: number; samples: number };
  trend: TrendPoint[];
  pages: PageStat[];
  entries: Share[];
  sources: Share[];
  devices: Share[];
  countries: Share[];
  paths: PathStep[];
  unorderedPairs: number;
  attempts: AttemptStat[];
  reasons: { surface: string; outcome: AttemptOutcome; reason: string; count: number }[];
  /** Visitor-days with ≥ 1 event of each kind (the funnel's second step). */
  attemptVisitorDays: number;
  /** Attempt events with no session — in `attempts`, not in the visitor-day steps. */
  unlinkedAttempts: number;
}

const HOUR_MS = 3_600_000;
const OWN_HOST = /(^|\.)blockid\.au$/i;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function bump<K>(m: Map<K, number>, k: K, by = 1): void {
  m.set(k, (m.get(k) ?? 0) + by);
}

/** Sydney day per instant; Sydney's offset is whole hours, so one lookup per hour. */
function dayKeyer(): (t: number) => string {
  const cache = new Map<number, string>();
  return (t) => {
    const h = Math.floor(t / HOUR_MS);
    let k = cache.get(h);
    if (!k) cache.set(h, (k = sydneyDateKey(new Date(h * HOUR_MS))));
    return k;
  };
}

export function sourceOf(r: Pick<WebEventRow, "ref_host" | "utm_source" | "utm_medium" | "utm_campaign">): string {
  if (r.utm_source) {
    return `${r.utm_source}${r.utm_medium ? ` / ${r.utm_medium}` : ""}${r.utm_campaign ? ` / ${r.utm_campaign}` : ""}`;
  }
  const host = r.ref_host?.trim().toLowerCase().replace(/^www\./, "");
  return !host || OWN_HOST.test(host) ? "Direct or unknown" : host;
}

export function identityOf(r: Pick<WebEventRow, "user_id" | "visitor_id" | "identity">): IdentityLevel {
  if (r.user_id) return "account";
  if (r.visitor_id) return "visitor";
  // A claimed level without the id behind it cannot be recognised again.
  return "day";
}

/** Give every row a visit key in session_id (see the header) — pure copy. */
function withVisitKeys(rows: readonly WebEventRow[], day: (t: number) => string): WebEventRow[] {
  return rows.map((r) => {
    if (r.session_id) return r;
    const who = r.user_id ? `u:${r.user_id}` : r.visitor_id ? `v:${r.visitor_id}` : null;
    return who ? { ...r, session_id: `${who}:${day(Date.parse(r.ts))}` } : r;
  });
}

function buildIdentity(views: readonly WebEventRow[], day: (t: number) => string): Pick<WebTraffic, "identity" | "known"> {
  const identity: WebTraffic["identity"] = { account: { views: 0, visitorDays: 0 }, visitor: { views: 0, visitorDays: 0 }, day: { views: 0, visitorDays: 0 } };
  const rank: Record<IdentityLevel, number> = { day: 0, visitor: 1, account: 2 };
  const visitLevel = new Map<string, IdentityLevel>();
  // A cookie seen with exactly one account is that account's.
  const accounts = new Map<string, Set<string>>();
  for (const v of views) {
    if (v.visitor_id && v.user_id) (accounts.get(v.visitor_id) ?? accounts.set(v.visitor_id, new Set()).get(v.visitor_id)!).add(v.user_id);
  }
  const daysOf = new Map<string, Set<string>>();
  for (const v of views) {
    const level = identityOf(v);
    identity[level].views += 1;
    if (v.session_id) {
      const cur = visitLevel.get(v.session_id);
      if (!cur || rank[level] > rank[cur]) visitLevel.set(v.session_id, level);
    }
    if (level === "day") continue;
    const owners = v.visitor_id ? accounts.get(v.visitor_id) : undefined;
    const person = v.user_id ? `u:${v.user_id}` : owners?.size === 1 ? `u:${[...owners][0]}` : `v:${v.visitor_id}`;
    let d = daysOf.get(person);
    if (!d) daysOf.set(person, (d = new Set()));
    d.add(day(Date.parse(v.ts)));
  }
  for (const level of visitLevel.values()) identity[level].visitorDays += 1;
  return { identity, known: { people: daysOf.size, cameBack: [...daysOf.values()].filter((d) => d.size > 1).length } };
}

function buildTrend(views: readonly WebEventRow[], period: TrafficPeriod): TrendPoint[] {
  const from = Date.parse(period.from);
  const until = Date.parse(period.until);
  const day = dayKeyer();
  const hourly = period.range === "24h";
  const bucket = (t: number) => (hourly ? String(Math.floor((t - from) / HOUR_MS)) : day(t));
  const out = new Map<string, { label: string; views: number; sessions: Set<string> }>();
  if (hourly) {
    for (let i = 0; i < 24; i++) {
      const label = new Date(from + i * HOUR_MS).toLocaleTimeString("en-AU", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      out.set(String(i), { label, views: 0, sessions: new Set() });
    }
  } else {
    const last = day(until - 1);
    for (let k = day(from); k <= last; k = shiftDay(k, 1)) {
      const [y, m, d] = k.split("-").map(Number);
      const label = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
      out.set(k, { label, views: 0, sessions: new Set() });
    }
  }
  for (const v of views) {
    const b = out.get(bucket(Date.parse(v.ts)));
    if (!b) continue;
    b.views += 1;
    if (v.session_id) b.sessions.add(v.session_id);
  }
  return [...out].map(([key, b]) => ({ key, label: b.label, views: b.views, visitorDays: b.sessions.size }));
}

function shares(rows: readonly WebEventRow[], keyOf: (r: WebEventRow) => string): Share[] {
  const m = new Map<string, { views: number; s: Set<string> }>();
  for (const r of rows) {
    const k = keyOf(r);
    let e = m.get(k);
    if (!e) m.set(k, (e = { views: 0, s: new Set() }));
    e.views += 1;
    if (r.session_id) e.s.add(r.session_id);
  }
  return [...m]
    .map(([key, e]) => ({ key, views: e.views, visitorDays: e.s.size }))
    .sort((a, b) => b.visitorDays - a.visitorDays || b.views - a.views || a.key.localeCompare(b.key));
}

export function aggregateWebTraffic(rows: readonly WebEventRow[], period: TrafficPeriod): WebTraffic {
  const views: WebEventRow[] = [];
  const engagedRows: WebEventRow[] = [];
  const attemptsRows: WebEventRow[] = [];
  const day = dayKeyer();
  for (const r of withVisitKeys(rows, day)) {
    if (r.event_name === "page_view") views.push(r);
    else if (r.event_name === "page_engaged") engagedRows.push(r);
    else if (r.event_name === "intake_attempt") attemptsRows.push(r);
  }

  const visits = new Map<string, WebEventRow[]>();
  for (const v of views) {
    if (!v.session_id) continue;
    const list = visits.get(v.session_id);
    if (list) list.push(v);
    else visits.set(v.session_id, [v]);
  }

  // Entry, exit, paths.
  const entryRows: WebEventRow[] = [];
  const exits = new Map<string, number>();
  const steps = new Map<string, PathStep>();
  let unorderedPairs = 0;
  for (const list of visits.values()) {
    // In a tied first batch, a page reached from outside is the likelier entry.
    const firstBatch = list.filter((v) => v.ts === list[0].ts);
    entryRows.push(firstBatch.find((v) => sourceOf(v) !== "Direct or unknown") ?? list[0]);
    bump(exits, list[list.length - 1].path ?? "(unknown)");
    for (let i = 1; i < list.length; i++) {
      const from = list[i - 1].path ?? "(unknown)";
      const to = list[i].path ?? "(unknown)";
      if (from === to) continue;
      if (list[i - 1].ts === list[i].ts) {
        unorderedPairs += 1;
        continue;
      }
      const k = `${from}\n${to}`;
      const s = steps.get(k);
      if (s) s.count += 1;
      else steps.set(k, { from, to, count: 1 });
    }
  }

  // Engagement. The browser sends one row per VISIBLE STRETCH of a page, so the
  // stretches of one visitor-day on one page are summed first (and the deepest
  // scroll kept); a median over raw rows would read too short. Rows with no
  // visit key cannot be joined and only enter the total. scroll 0 = not measured.
  const stays = new Map<string, { path: string; seconds: number | null; scroll: number }>();
  const secondsByPath = new Map<string, number[]>();
  const scrollByPath = new Map<string, number[]>();
  const allSeconds: number[] = [];
  const push = (m: Map<string, number[]>, k: string, v: number) => {
    const l = m.get(k);
    if (l) l.push(v);
    else m.set(k, [v]);
  };
  let totalSeconds = 0;
  for (const e of engagedRows) {
    const path = e.path ?? "(unknown)";
    const s = num(e.seconds);
    totalSeconds += s ?? 0;
    if (!e.session_id) continue;
    const k = `${e.session_id}\n${path}`;
    let stay = stays.get(k);
    if (!stay) stays.set(k, (stay = { path, seconds: null, scroll: 0 }));
    if (s !== null) stay.seconds = (stay.seconds ?? 0) + s;
    stay.scroll = Math.max(stay.scroll, Math.min(100, num(e.scroll_pct) ?? 0));
  }
  for (const { path, seconds, scroll } of stays.values()) {
    if (seconds !== null) {
      allSeconds.push(seconds);
      push(secondsByPath, path, seconds);
    }
    if (scroll > 0) push(scrollByPath, path, scroll);
  }

  const linkedViews = new Map<string, number>();
  for (const v of views) if (v.session_id) bump(linkedViews, v.path ?? "(unknown)");
  const pages: PageStat[] = shares(views, (r) => r.path ?? "(unknown)")
    .map((s) => ({
      path: s.key,
      views: s.views,
      visitorDays: s.visitorDays,
      medianSeconds: percentile(secondsByPath.get(s.key) ?? [], 50),
      medianScroll: percentile(scrollByPath.get(s.key) ?? [], 50),
      exitShare: linkedViews.get(s.key) ? (exits.get(s.key) ?? 0) / (linkedViews.get(s.key) as number) : null,
    }))
    .sort((a, b) => b.views - a.views || a.path.localeCompare(b.path));

  // Intake attempts.
  const attempts = new Map<string, AttemptStat>();
  const reasons = new Map<string, WebTraffic["reasons"][number]>();
  const tried = new Set<string>();
  let unlinkedAttempts = 0;
  for (const a of attemptsRows) {
    const outcome = ATTEMPT_OUTCOMES.find((o) => o === a.outcome);
    if (!outcome) continue;
    const surface = a.surface ?? "unknown";
    const inputKind = a.input_kind ?? "unknown";
    const k = `${surface}\n${inputKind}`;
    let stat = attempts.get(k);
    if (!stat) attempts.set(k, (stat = { surface, inputKind, outcomes: { started: 0, submitted: 0, rejected: 0, failed: 0, completed: 0 } }));
    stat.outcomes[outcome] += 1;
    if (outcome === "rejected" || outcome === "failed") {
      const reason = a.reason ?? "no reason recorded";
      const rk = `${surface}\n${outcome}\n${reason}`;
      const r = reasons.get(rk);
      if (r) r.count += 1;
      else reasons.set(rk, { surface, outcome, reason, count: 1 });
    }
    if (a.session_id) {
      tried.add(a.session_id);
    } else unlinkedAttempts += 1;
  }

  return {
    ...buildIdentity(views, day),
    views: views.length,
    visitorDays: visits.size,
    unlinkedViews: views.reduce((n, v) => n + (v.session_id ? 0 : 1), 0),
    engaged: { medianSeconds: percentile(allSeconds, 50), totalSeconds, samples: allSeconds.length },
    trend: buildTrend(views, period),
    pages,
    entries: shares(entryRows, (r) => r.path ?? "(unknown)"),
    sources: shares(entryRows, sourceOf),
    devices: shares(views, (r) => r.device ?? "unknown"),
    countries: shares(views, (r) => r.country ?? "unknown"),
    paths: [...steps.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    unorderedPairs,
    attempts: [...attempts.values()].sort((a, b) => sum(b.outcomes) - sum(a.outcomes) || a.surface.localeCompare(b.surface)),
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    attemptVisitorDays: tried.size,
    unlinkedAttempts,
  };
}

function sum(o: Record<string, number>): number {
  return Object.values(o).reduce((a, b) => a + b, 0);
}
