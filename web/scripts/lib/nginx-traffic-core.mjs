// G42-B — page loads per day from the nginx access log, for the time before
// visit tracking existed. Pure (no I/O); scripts/nginx-page-loads.mjs owns the
// files. Addresses in the log are Cloudflare's edges, so visitors CANNOT be
// counted from it and no address ever leaves this module.
//
// Only lines in the `blockid_timing` format are blockid.au: the other virtual
// hosts share the file in the plain combined format and are counted as skipped.

import { parseTimeLocal } from "./latency-core.mjs";

export const KINDS = Object.freeze(["human", "bot", "own"]);

const LINE = /^\S+ \S+ \S+ \[([^\]]+)\] "([A-Z]+) ([^" ]+)[^"]*" (\d{3}) \S+ "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"(.*)$/;
const TIMED = /^ (?:[\d.]+|-) \S/;
const NOT_A_PAGE = /^\/(?:api|_next|\.well-known|cdn-cgi)(?:\/|$)|\/(?:opengraph|twitter)-image[^/]*$|\.[a-z0-9]{2,11}$/i;
const PROBE = /^\/(?:wp|wordpress|\.|vendor|phpmyadmin|cgi-bin|actuator)/i;

// Own tools: named agents, and the headless browsers the deploy gates, sweeps
// and tour capture run. A third party's headless browser lands here too.
const OWN_UA = /blockid-|HeadlessChrome|Playwright/i;
const BOT_UA =
  /bot\b|bot[/;]|crawl|spider|slurp|preview|fetch|curl|wget|http-?client|puppeteer|selenium|phantomjs|lighthouse|pagespeed|^node\b|undici|axios|python|go-http|java\/|okhttp|libwww|scrapy|monitor|uptime|facebookexternalhit|meta-|whatsapp|telegram|discord|embedly|postman|scan|search\/|headless|compatible;/i;

/** Human-LOOKING only: scrapers copy browser user agents. */
export function classifyUa(ua) {
  const s = (ua ?? "").trim();
  if (OWN_UA.test(s)) return "own";
  if (!s || s === "-" || BOT_UA.test(s) || !/^Mozilla\/5\.0 \(/.test(s)) return "bot";
  return "human";
}

/** → { day, kind, path } for a page load · { skipped } otherwise · null when unparseable. */
export function parsePageLoad(line) {
  const m = LINE.exec(line ?? "");
  if (!m) return null;
  const [, time, method, target, status, , ua, tail] = m;
  if (!TIMED.test(tail)) return { skipped: "other_host" };
  const [path, query = ""] = target.split("?");
  // _rsc = the Next.js router fetching or prefetching data, not a page load.
  if (method !== "GET" || status !== "200" || NOT_A_PAGE.test(path) || PROBE.test(path) || /(?:^|&)_rsc=/.test(query)) return { skipped: "not_a_page_load" };
  const ts = parseTimeLocal(time);
  if (!Number.isFinite(ts)) return null;
  return { day: new Date(ts).toISOString().slice(0, 10), kind: classifyUa(ua), path };
}

const ID_SEGMENT = /^(?=.*\d)[A-Za-z0-9_-]{10,}$|^[0-9a-f]{8}-[0-9a-f-]{20,}$|^\d+$|@|%40/i;
/** Share tokens and ids are personal: they become [id] before anything is printed. */
export function maskPath(p) {
  return p.split("/").map((s) => (ID_SEGMENT.test(s) || (s.length >= 10 && /[a-z]/.test(s) && /[A-Z]/.test(s)) ? "[id]" : s)).join("/") || "/";
}

export function emptyTotals() {
  return { days: new Map(), humanPaths: new Map(), skipped: { other_host: 0, not_a_page_load: 0, unparseable: 0 } };
}

export function addLine(totals, line) {
  if (!line) return;
  const r = parsePageLoad(line);
  if (!r) totals.skipped.unparseable += 1;
  else if (r.skipped) totals.skipped[r.skipped] += 1;
  else {
    let d = totals.days.get(r.day);
    if (!d) totals.days.set(r.day, (d = { human: 0, bot: 0, own: 0 }));
    d[r.kind] += 1;
    if (r.kind === "human") {
      const k = maskPath(r.path);
      totals.humanPaths.set(k, (totals.humanPaths.get(k) ?? 0) + 1);
    }
  }
}

export function summarise(totals, topN = 15) {
  const days = [...totals.days].map(([day, c]) => ({ day, ...c })).sort((a, b) => a.day.localeCompare(b.day));
  const total = days.reduce((t, d) => ({ human: t.human + d.human, bot: t.bot + d.bot, own: t.own + d.own }), { human: 0, bot: 0, own: 0 });
  const top = [...totals.humanPaths].map(([path, loads]) => ({ path, loads })).sort((a, b) => b.loads - a.loads || a.path.localeCompare(b.path)).slice(0, topN);
  return { days, total, top_human_looking_pages: top, skipped: totals.skipped };
}
