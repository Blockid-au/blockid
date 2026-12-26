// Who sent this request — human, bot, or BlockID itself — and the privacy
// rules for what a visit row may contain (G42-A, contract in
// docs/plans/g42-real-traffic-full-review-2026-12-25.md § 2).
//
// Runs in the endpoint, never in render, so ISR / static pages stay static.
// Pure: headers in, values out. Reports count `human` only by default.

import { clientIpFromHeaders } from "@/lib/iphash";
import { AUTOMATION_UA_RE, isInternalIp } from "./bot-ua";

export type Traffic = "human" | "bot" | "internal";

export interface TrafficClass {
  traffic: Traffic;
  /** Why it is not human; null for a human. */
  bot_reason: string | null;
}

export interface Actor {
  email?: string | null;
  role?: string | null;
}

/** Staff can mark a signed-out browser as internal by setting this cookie to "1". The site never sets it. */
export const QA_COOKIE = "blockid_qa";

// Every BlockID tool names itself: BlockID-LiveQA/1.0, BlockID-E2E/1.0,
// BlockID-PageSweep/1.0, BlockID-LinkCheck/1.0, BlockID-Tour/1.0,
// blockid-k6-pricing/1.0, blockid-qa-stripe-mock/1.0 …
const OWN_UA_RE = /\bblockid[-/.]/i;
// Telegram's Android in-app browser appends its app token; the reader is a person.
const IN_APP_TOKEN_RE = /\sTelegram-Android\/.*$/i;

export function isInternalActor(actor: Actor | null | undefined): boolean {
  if (!actor) return false;
  return actor.role === "admin" || /@blockid\.au$/i.test(actor.email?.trim() ?? "");
}

export function cookieValue(headers: Headers, name: string): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

/** Internal wins over bot: our own Playwright run is ours first, automated second. */
export function classifyTraffic(headers: Headers, opts: { actor?: Actor | null; webdriver?: boolean } = {}): TrafficClass {
  const ua = headers.get("user-agent")?.trim() ?? "";
  const internal = (bot_reason: string): TrafficClass => ({ traffic: "internal", bot_reason });
  const bot = (bot_reason: string): TrafficClass => ({ traffic: "bot", bot_reason });

  if (OWN_UA_RE.test(ua)) return internal("own_ua");
  if (isInternalActor(opts.actor)) return internal("staff_account");
  if (cookieValue(headers, QA_COOKIE) === "1" || headers.get("x-qa-mode") === "true") return internal("qa_marker");
  // nginx and Cloudflare always stamp a client address: none, or a private
  // one, means the request came straight to the origin (deploy gates, crons).
  const ip = clientIpFromHeaders(headers);
  if (!ip) return internal("no_client_ip");
  if (isInternalIp(ip)) return internal("internal_ip");

  if (!ua) return bot("no_ua");
  if (/headless/i.test(ua)) return bot("headless");
  if (AUTOMATION_UA_RE.test(ua.replace(IN_APP_TOKEN_RE, ""))) return bot("automation_ua");
  if (!/^Mozilla\/5\.0 /.test(ua) && !/^Opera\//.test(ua)) return bot("not_a_browser");
  if (opts.webdriver) return bot("webdriver");
  return { traffic: "human", bot_reason: null };
}

/** Global Privacy Control or Do Not Track: count the visit, never tag it with a session. */
export function hasOptOutSignal(headers: Headers): boolean {
  return headers.get("sec-gpc")?.trim() === "1" || headers.get("dnt")?.trim() === "1";
}

export function deviceFromUa(ua: string | null | undefined): "mobile" | "tablet" | "desktop" {
  const v = ua ?? "";
  if (/ipad|tablet|kindle|silk\/|playbook/i.test(v) || (/android/i.test(v) && !/mobile/i.test(v))) return "tablet";
  if (/mobi|iphone|ipod|android/i.test(v)) return "mobile";
  return "desktop";
}

export function countryFromHeaders(headers: Headers): string | null {
  const v = headers.get("cf-ipcountry")?.trim().toUpperCase() ?? "";
  return /^[A-Z][A-Z0-9]$/.test(v) && v !== "XX" ? v : null;
}

/** First Accept-Language tag, e.g. `en-au`. */
export function langFromHeaders(headers: Headers): string | null {
  const v = (headers.get("accept-language") ?? "").split(/[,;]/)[0].trim().toLowerCase();
  return /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(v) ? v : null;
}

// ── Path normalisation ──────────────────────────────────────────────────

/**
 * Pages whose dynamic segment is an access token, a record id, or names a
 * customer. The segment captured after each prefix is always `[id]`, whatever
 * it looks like. traffic-class.test.ts walks src/app and fails when a new
 * dynamic route is neither here nor in PUBLIC_DYNAMIC_ROUTES.
 */
const PRIVATE_SEGMENTS: readonly RegExp[] = [
  /^(\/s\/(?:dr|i|p)\/)[^/]+/,
  /^(\/s\/)(?!(?:dr|i|p)(?:\/|$))[^/]+/,
  /^(\/tbr\/)(?!demo(?:\/|$))[^/]+/,
  /^(\/verify\/valuation\/)[^/]+/,
  /^(\/verify\/)(?!valuation(?:\/|$))[^/]+/,
  /^(\/(?:id|invites|apply|startup|analyze)\/)[^/]+/,
  /^(\/startup-package\/)(?!interview(?:\/|$))[^/]+/,
  /^(\/funding\/report\/)[^/]+/,
  /^(\/admin\/(?:accelerator|customers|resellers|users|verified-reviews)\/)[^/]+/,
  /^(\/workspace\/evaluations\/cohort\/)[^/]+/,
  /^(\/workspace\/evaluations\/)(?!cohort(?:\/|$))[^/]+/,
  /^(\/workspace\/(?:projects|exit\/strategy|investor\/startup|raise\/round|score\/history|valuation\/forecast)\/)[^/]+/,
  /^(\/reseller\/mentor\/)[^/]+/,
];

/** Dynamic routes over public content or a fixed list — kept, so the report can rank them. */
export const PUBLIC_DYNAMIC_ROUTES: ReadonlySet<string> = new Set([
  "/compare/[slug]",
  "/developers/api/[slug]",
  "/funding/grants/[id]",
  "/funding/grants/state/[state]",
  "/funding/programs/[capital]",
  "/funding/programs/[capital]/[id]",
  "/insights/[slug]",
  "/legal/[doc]",
  "/team/[agent]",
  "/for/[segment]",
  "/guide/[chapter]",
  "/guides/features/[feature]",
  "/legal-templates/[slug]",
  "/listings/[slug]",
  "/reports/[ticker]",
  "/showcase/atlassian/agents/[slug]",
  "/startup-index/listings/[ticker]",
  "/tbr/demo/band/[band]",
  "/dashboard/admin/detail/[metric]",
  "/workspace/plan/guide/[chapter]",
  "/workspace/reports/c-level/[role]",
  // Mixed with static siblings (/workspace/reports/business …); ids are caught by shape.
  "/workspace/reports/[id]",
]);

/** A segment that is an id / token / typed text rather than a page name. */
function isOpaqueSegment(seg: string): boolean {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(seg)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg)) return true;
  if (seg.length >= 16 && /[a-z]/.test(seg) && /[A-Z]/.test(seg)) return true;
  return seg.split(/[-_.]/).some((part) => /^\d{5,}$/.test(part) || (part.length >= 10 && /\d/.test(part)) || /^[0-9a-f]{16,}$/i.test(part));
}

const LOCALE_PREFIX_RE = /^\/(vi|es|ja)(?=\/|$)/;
const MAX_PATH = 160;

/** `/tbr/abc123?x=1` → `/tbr/[id]`. Never returns a query string, token, or typed text. */
export function normalisePath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  const path = raw.split(/[?#]/)[0].slice(0, 512).replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1");
  const locale = LOCALE_PREFIX_RE.exec(path)?.[0] ?? "";
  let rest = path.slice(locale.length);
  for (const re of PRIVATE_SEGMENTS) {
    if (re.test(rest)) {
      rest = rest.replace(re, "$1[id]");
      break;
    }
  }
  rest = rest
    .split("/")
    .slice(0, 9)
    .map((seg) => (seg === "" || seg === "[id]" || !isOpaqueSegment(seg) ? seg : "[id]"))
    .join("/");
  return (locale + rest || "/").slice(0, MAX_PATH);
}

/** Referring site's host name; null for none, our own site, or a malformed value. */
export function normaliseRefHost(raw: unknown, ownHost: string | null): string | null {
  if (typeof raw !== "string") return null;
  const host = raw.trim().toLowerCase().replace(/^www\./, "");
  if (!/^(?=.{4,100}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  if (host === "blockid.au" || host === ownHost?.replace(/^www\./, "")) return null;
  return host;
}

/** A campaign label. Anything shaped like an address, a phone number or free text is dropped. */
export function normaliseUtm(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9 ._|+-]{0,63}$/.test(v)) return null;
  return /\d(?:[ .-]?\d){7,}/.test(v) ? null : v;
}
