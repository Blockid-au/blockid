import { NextResponse, type NextRequest } from "next/server";
import { createHash, randomBytes } from "node:crypto";
import { SESSION_COOKIE } from "@/lib/auth-cookie";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  LOCALE_HEADER,
  isLocale,
  type Locale,
} from "@/lib/i18n/locales";
import { internalRouteFor } from "@/lib/routing/internal-route";
import { INTERNAL_ROUTE_HEADER } from "@/lib/routing/internal-route-rewrites";
import { checkRateLimit, type RateLimitBucket } from "@/lib/rate-limit";
import { securityHeaders } from "@/lib/security-headers";
import { absoluteSiteUrl } from "@/lib/site-url";
import { firstPartyInlineScriptHashes } from "@/lib/security/inline-script-hashes";
import { prerenderScriptHashes } from "@/lib/security/prerender-script-hashes";
import {
  PRIVATE_CACHE_CONTROL,
  publicCacheControl,
  publicCacheableRoute,
  publicHashModeEnabled,
} from "@/lib/security/public-cacheable-routes";
import { refreshSessionAndInjectHeaders } from "@/lib/supabase/refresh-session";
import { getMiddlewareClient } from "@/lib/supabase/server-anon";

/**
 * Next.js 16 proxy (formerly middleware). Runs on the Node runtime.
 *
 * THIS IS THE ONLY EDGE HOOK NEXT RUNS. In Next 16 the `middleware` file
 * convention was renamed to `proxy`, and when both exist only `proxy.ts`
 * is compiled. A root `middleware.ts` accumulated rate limiting, the
 * jurisdiction cookie and the SSO session refresh — none of it ever ran,
 * silently, because this file shadowed it. Everything it owned now lives
 * here. Do not re-create `middleware.ts`.
 *
 * Responsibilities, in execution order:
 *   1. Locale detection (T-1400) — cookie override, else `/vi/*` prefix.
 *      Never rewrites the URL; App Router serves the `/vi/*` tree natively.
 *   2. Per-request Content-Security-Policy with a fresh 128-bit nonce, so
 *      `script-src` can drop `'unsafe-inline'`/`'unsafe-eval'`. Echoed on
 *      `x-nonce`. Next threads the nonce onto its own scripts by parsing
 *      the request's CSP header; the app's first-party inline snippets are
 *      allowed by hash instead (lib/security/inline-scripts.ts), so no
 *      layout reads `headers()` for it. This is the ONLY CSP the app emits
 *      — see buildContentSecurityPolicy() (release QA-2 F2: a second static
 *      policy in lib/security-headers.ts used to be intersected with it and
 *      blocked GA4/GTM site-wide).
 *   2b. S31-D public-page caching (`CSP_PUBLIC_HASH_MODE=1`): prerendered
 *      documents on the allow-list in lib/security/public-cacheable-routes.ts
 *      are served to anonymous visitors with a nonce-less hash CSP + public
 *      cache-control so Cloudflare / nginx can cache them. See
 *      planPageResponse() and docs/ops/public-page-caching.md.
 *   3. Request-path stamping (`x-pathname`) so Server Components can see
 *      the URL they are rendering — see requestHeadersFor() below.
 *   4. CSRF gate (S9-A) — a cookie-authenticated, non-safe-method request
 *      to `/api/*` that a browser stamped `Sec-Fetch-Site: cross-site` is
 *      refused with 403 before any handler runs. See crossSiteApiGate().
 *   5. Rate-limit gate on expensive `/api/*` routes → 429 + Retry-After.
 *   6. Supabase SSO session refresh (Master Upgrade Plan §8.9 stage 2).
 *   7. `bid_jur` jurisdiction cookie seeding (CISO spec).
 *   8. Non-CSP security headers (HSTS, Referrer-Policy, …) on EVERY
 *      response, including 403s and 429s.
 *
 * Deeper jurisdiction triangulation (billing address vs. declared vs. IP)
 * lives in lib/jurisdiction.ts and runs in Node route handlers.
 *
 * Dependency-light on purpose: Redis is reached through lib/rate-limit's
 * already-loaded singleton, and the limiter fails open on any storage
 * error, so a Redis outage never breaks a request.
 */

const JUR_COOKIE = "bid_jur";
const VISIT_PATH = "/api/visit";
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

// Path → bucket mapping. Order matters: first match wins. Kept as a
// tuple list (not a map) because pathname prefixes overlap and we want
// deterministic dispatch.
const BUCKET_ROUTES: ReadonlyArray<readonly [prefix: string, bucket: RateLimitBucket]> = [
  // Cheap read-only GET on every workspace page — its own generous bucket
  // (G20 follow-up: fast-tabbing accelerators hit 429 on the 20/min bucket).
  ["/api/svi/phase-progress", "svi-read"],
  ["/api/svi", "svi"],
  ["/api/idea-questions", "idea"],
  ["/api/idea-estimate", "idea"],
  ["/api/score", "score"],
  ["/api/term-sheet", "term-sheet"],
  ["/api/fundraise/", "fundraise"],
  ["/api/integrations/", "integrations"],
  // CISO P1 (2026-08-23 audit) — sensitive upload + investor-link buckets.
  ["/api/investor-link", "investor-link"],
  // S21-A review P1-2 — anonymous share-token routes (token in body / path,
  // no session): NDA accept, engagement telemetry, and the per-document PDF
  // render. Without these an unauthenticated caller could loop the PDF
  // route (server-side @react-pdf, maxDuration 60) or insert unbounded
  // engagement rows by rotating `section`. Prefix with trailing slash so
  // /api/data-room/share/<token>/pdf matches; the two POST routes are
  // exact-or-subpath.
  ["/api/data-room/nda", "data-room-token"],
  ["/api/data-room/engage", "data-room-token"],
  ["/api/data-room/share/", "data-room-pdf"],
  ["/api/evidence/upload", "evidence-upload"],
  ["/api/upload", "upload"],
  // QA-3 P1-9 — anonymous contact / waitlist form: 10 per IP per 10 min.
  ["/api/lead", "lead"],
  // Rate-limit gap sweep (2026-09-26) — public POST routes that had no
  // limiter. Waitlist / cofounder sign-ups share the contact form's slow
  // `lead` window (cofounder-match also mails the submitter + admin).
  ["/api/founding50/waitlist", "lead"],
  ["/api/index/waitlist", "lead"],
  ["/api/cofounder-match", "lead"],
  ["/api/ab/pricing-expose", "public-event"],
  ["/api/pricing-test/event", "public-event"],
  ["/api/conversion/track", "public-event"],
  ["/api/experiments/expose", "public-event"],
  ["/api/track/view", "public-event"],
  ["/api/tbr/", "public-event"],
  ["/api/coupon/validate", "public-write"],
  ["/api/reseller/code/validate", "public-write"],
  ["/api/stripe/analysis", "public-write"],
  ["/api/proofs/score", "public-write"],
  ["/api/i18n/translate", "i18n-translate"],
  ["/api/rnd", "public-ai"],
  ["/api/website-tech-audit", "public-ai"],
  // The Google redirect flow's browser navigations (GET start + callback)
  // must never show a raw JSON page mid sign-in: fail-open bucket, and a
  // 429 redirects to /auth/login (27/09 health sweep). Listed BEFORE the
  // `/api/auth/google` prefix, which would otherwise swallow them.
  ["/api/auth/google/start", "auth-google-nav"],
  ["/api/auth/google/callback", "auth-google-nav"],
  // Google sign-in token POST verifies the ID token and creates a session —
  // same fail-closed per-IP ceiling as password login.
  ["/api/auth/google", "auth-login"],
  // Auth surfaces — fail-closed (see FAIL_CLOSED_BUCKETS in lib/rate-limit.ts).
  ["/api/auth/login-password", "auth-login"],
  ["/api/auth/register", "auth-register"],
  ["/api/auth/reset-password", "auth-password-reset"],
];

function ipCountryFromHeaders(req: NextRequest): string | null {
  const candidates = [
    req.headers.get("cf-ipcountry"),
    req.headers.get("x-vercel-ip-country"),
    req.headers.get("x-country"),
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const v = raw.trim().toUpperCase();
    if (v && v.length === 2 && v !== "XX") return v;
  }
  return null;
}

/**
 * Trusted client IP for rate-limit keys — the hop our edge actually saw,
 * never a value the client can forge (S8-C rule, same as
 * lib/iphash.ts `clientIpFromHeaders`): `cf-connecting-ip`, else the LAST
 * `x-forwarded-for` hop (nginx appends its `$remote_addr`), else
 * `x-real-ip`. Before the S31 review the FIRST hop was used here, which a
 * direct-to-origin caller could set to anything.
 */
function clientIpIdentity(req: NextRequest): string {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf) return `ip:${cf}`;
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  const last = hops[hops.length - 1];
  if (last) return `ip:${last}`;
  const real = req.headers.get("x-real-ip")?.trim();
  return `ip:${real || "anon"}`;
}

/**
 * Per-visitor identity for the rate-limit key. Prefer the session cookie so
 * a shared IP (office NAT, university lab, mobile CGNAT) doesn't get one
 * user throttled by another; fall back to the trusted IP for anonymous
 * traffic.
 *
 * S31-C capacity audit (2026-09-13): the app's own session cookie is
 * `blockid_session` (lib/auth-cookie.ts) — the legacy `sb-*` names below
 * are never set by this app, so every signed-in user was keyed by IP and
 * a whole office shared one 20/min `svi` bucket (/api/svi/phase-progress
 * 429'd at ~20 workspace page loads per minute per office). The session
 * token is a secret, so only a short digest of it is used as the key.
 *
 * S31 post-ship review (2026-09-14): the cookie is NOT verified here (the
 * proxy has no session store), so a caller who mints a fresh random
 * `blockid_session` value per request gets a fresh key per request and the
 * per-visitor limit alone bounds nothing — including on the anonymous
 * routes whose only protection is this bucket (`/api/lead`,
 * `/api/data-room/share/<token>/pdf`, `/api/idea-*`, `/api/score`). The
 * cookie key is therefore always backed by a per-IP CEILING
 * (`IP_CEILING_MULTIPLIER` × the bucket limit) — see the gate below.
 */
function clientIdentity(req: NextRequest): string {
  const session = req.cookies.get(SESSION_COOKIE)?.value;
  if (session) return `s:${createHash("sha256").update(session).digest("hex").slice(0, 16)}`;
  const sb = req.cookies.get("sb-access-token")?.value
    ?? req.cookies.get("sb:token")?.value;
  if (sb) return `sb:${sb.slice(0, 24)}`; // truncate — identity, not the JWT
  return clientIpIdentity(req);
}

/**
 * How much more than the per-visitor limit one IP may spend on a bucket in
 * a window when its visitors are keyed by cookie. 5× keeps the S31-C intent
 * (an office of many signed-in founders is not throttled as one person)
 * while bounding a cookie-rotating script to a fixed multiple of the
 * anonymous limit instead of infinity.
 * @internal — exported for unit tests only.
 */
export const IP_CEILING_MULTIPLIER = 5;

function bucketFor(pathname: string): RateLimitBucket | null {
  for (const [prefix, bucket] of BUCKET_ROUTES) {
    if (prefix.endsWith("/")) {
      if (pathname.startsWith(prefix)) return bucket;
      // Also match the parent (e.g. /api/fundraise matches /api/fundraise/).
      if (pathname + "/" === prefix) return bucket;
    } else {
      if (pathname === prefix || pathname.startsWith(prefix + "/")) return bucket;
    }
  }
  return null;
}

function detectLocale(req: NextRequest): Locale {
  const cookieLocaleRaw = req.cookies.get(LOCALE_COOKIE)?.value;
  if (typeof cookieLocaleRaw === "string" && isLocale(cookieLocaleRaw)) {
    // User override always wins over path.
    return cookieLocaleRaw;
  }
  const pathname = req.nextUrl.pathname;
  if (pathname === "/vi" || pathname.startsWith("/vi/")) return "vi";
  return DEFAULT_LOCALE;
}

/**
 * Clone the incoming request headers and stamp everything downstream
 * Server Components need.
 *
 * `x-pathname` matters because Server Components cannot read the current
 * URL — `headers()` only exposes what the request carried, and Next does
 * not add the path itself. The `(app)` route-group layout needs it to
 * build `/auth/login?next=<original URL>` so an anonymous visitor returns
 * to the page they actually asked for. Without it the layout fell back to
 * a hardcoded `/dashboard`, which the post-deploy Playwright smoke caught
 * (it asserts an exact `next=/workspace/settings/audit`).
 *
 * `x-pathname` carries path + search so deep links keep their query
 * params; `x-invoke-path` is a path-only alias for older call sites.
 */
function requestHeadersFor(
  req: NextRequest,
  nonce: string | null,
  cspHeader: string,
  locale: Locale,
): Headers {
  const h = new Headers(req.headers);
  const { pathname, search } = req.nextUrl;
  h.set("x-pathname", `${pathname}${search}`);
  h.set("x-invoke-path", pathname);
  // The HTTP method — Server Components cannot read it, and a HEAD must not
  // count as a share-page view (lib/share/view-notify.ts). Overwrites any
  // client-supplied value.
  h.set("x-blockid-method", req.method);
  // Only the proxy may pick the internal route (next.config beforeFiles
  // rewrites read this header) — never a client-supplied value.
  h.delete(INTERNAL_ROUTE_HEADER);
  if (nonce) h.set("x-nonce", nonce);
  else h.delete("x-nonce");
  h.set("Content-Security-Policy", cspHeader);
  h.set(LOCALE_HEADER, locale);
  return h;
}

/**
 * The ONE enforced Content-Security-Policy for the whole site (release
 * QA-2 F2). It is stamped on the request (so Next threads the nonce onto
 * its own inline scripts and echoes the header on the rendered page) and
 * on the proxy response. Nothing else may set a `Content-Security-Policy`
 * header: two enforced policies are intersected by the browser, and the
 * legacy static policy that `lib/security-headers.ts` used to carry had no
 * Google hosts, so GTM / GA4 / Cloudflare Insights were blocked site-wide
 * while the analytics dashboards quietly read zero. `src/proxy.test.ts`
 * pins the single-source rule with a static scan.
 *
 * Two shapes of `script-src`, everything else identical (S31-D):
 *
 *   nonce mode — `'self' 'nonce-…' 'strict-dynamic' <first-party hashes> <hosts>`
 *     Every per-request render. `'strict-dynamic'` means every host in
 *     `script-src` is only consulted by browsers without CSP3 support;
 *     nonce-carrying scripts (gtag/js, gtm.js, Stripe.js) may load whatever
 *     they inject. The hosts stay listed as the CSP2 fallback and as
 *     documentation of what is expected to run.
 *
 *   hash mode — `'self' <document hashes> <first-party hashes> <hosts>`
 *     Prerendered / ISR documents served to anonymous visitors of an
 *     allow-listed public route (`lib/security/public-cacheable-routes.ts`)
 *     when `CSP_PUBLIC_HASH_MODE=1`. No nonce, so the same bytes + the same
 *     header can sit in Cloudflare / nginx for every visitor. The document
 *     hashes come from the exact HTML Next serves for the route
 *     (`lib/security/prerender-script-hashes.ts`); no `'strict-dynamic'`
 *     because Next's parser-inserted `/_next/static` chunks carry no nonce
 *     on a static page and are allowed by `'self'` instead. Never
 *     `'unsafe-inline'`, never `'unsafe-eval'`, in either mode.
 *
 * The first-party hashes (theme restore, consent default, GA / GTM
 * bootstraps — `lib/security/inline-scripts.ts`) ride in both modes so the
 * root layout never has to read the nonce via `headers()`.
 *
 * @internal — exported for unit tests only.
 */
const SCRIPT_HOSTS =
  "https://js.stripe.com https://challenges.cloudflare.com https://www.googletagmanager.com https://www.google-analytics.com https://static.cloudflareinsights.com";

export function buildContentSecurityPolicy(nonce: string): string {
  const hashes = firstPartyInlineScriptHashes().join(" ");
  return policyDirectives(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${hashes} ${SCRIPT_HOSTS}`).join("; ");
}

/**
 * Hash-mode policy for a prerendered document (see above). `documentHashes`
 * are the `'sha256-…'` sources of every inline script in the HTML Next will
 * serve; the first-party snippet hashes are added so a document that
 * happens not to contain one still allows it.
 * @internal — exported for unit tests only.
 */
export function buildHashContentSecurityPolicy(documentHashes: readonly string[]): string {
  const all = new Set<string>([...documentHashes, ...firstPartyInlineScriptHashes()]);
  return policyDirectives(`script-src 'self' ${Array.from(all).join(" ")} ${SCRIPT_HOSTS}`).join("; ");
}

function policyDirectives(scriptSrc: string): string[] {
  return [
    "default-src 'self'",
    scriptSrc,
    // Google Identity Services (the Sign in with Google button on
    // /auth/login) injects its stylesheet + iframe from accounts.google.com;
    // both were blocked under the old policies (release QA-2 F9 probe). The
    // whole origin is allowed, not just `/gsi/…`: GSI also opens a frame at
    // the bare `https://accounts.google.com/` (release QA-1 #10).
    "style-src 'self' 'unsafe-inline' https://accounts.google.com",
    "img-src 'self' data: blob: https: https://www.google-analytics.com https://www.googletagmanager.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    // API surface: Supabase, Stripe, GA4 collect endpoints (regional,
    // doubleclick for signed-in Google users, and www.google.com/g/collect —
    // the cookieless ping Consent Mode sends while analytics_storage is
    // denied), GA4 Data API, GitHub API, Cloudflare Insights beacon, Google
    // Identity Services. Every new host is an exfil path — add with care.
    "connect-src 'self' https://*.supabase.co https://api.stripe.com https://www.google-analytics.com https://analytics.google.com https://region1.google-analytics.com https://stats.g.doubleclick.net https://www.google.com https://www.googletagmanager.com https://analyticsdata.googleapis.com https://api.github.com https://cloudflareinsights.com https://static.cloudflareinsights.com https://accounts.google.com",
    "frame-src https://js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com https://www.googletagmanager.com https://accounts.google.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "upgrade-insecure-requests",
  ];
}

function applySecurityHeaders(res: NextResponse): NextResponse {
  for (const [name, value] of Object.entries(securityHeaders())) {
    res.headers.set(name, value);
  }
  return res;
}

function seedJurisdictionCookie(req: NextRequest, res: NextResponse): void {
  const existing = req.cookies.get(JUR_COOKIE)?.value;
  if (existing) return;
  const country = ipCountryFromHeaders(req) || "AU";
  res.cookies.set({
    name: JUR_COOKIE,
    value: country,
    maxAge: COOKIE_MAX_AGE_SECONDS,
    path: "/",
    sameSite: "lax",
    // Not httpOnly — the client-side jurisdiction switcher reads it.
    secure: process.env.NODE_ENV === "production",
  });
}

/**
 * Subdomain routing: [slug].blockid.au → /startup/[slug]
 *
 * Runs before every other gate so the rewrite reaches the correct App Router
 * segment. Static assets and /api paths are passed through unchanged so that
 * CSS/JS chunks served from a subdomain origin still resolve correctly.
 *
 * Supports local dev via HOST_OVERRIDE env var (e.g.
 * HOST_OVERRIDE=aurora-health.blockid.au) to simulate the rewrite without
 * needing a real wildcard DNS entry.
 */
const MAIN_DOMAIN = "blockid.au";

/** @internal — exported for unit tests only */
/**
 * Rewrite destination on this server's own origin. Next treats a middleware
 * rewrite as internal only when its origin equals the origin it was reached
 * on — plain `http://localhost:<port>` behind nginx — but `request.nextUrl`
 * takes its scheme from `X-Forwarded-Proto: https`. A cloned `nextUrl` is
 * therefore `https://localhost:<port>/…`, which Next proxies over TLS to a
 * plain-http port (EPROTO → 500 on every rewritten page, e.g.
 * `/funding/grants?state=NSW`, `/tbr/demo?band=A`).
 *
 * Even on http the destination is still NOT internal on production: Next
 * normalises the host to `localhost` while the router's origin is the bind
 * address `127.0.0.1`, so the rewrite is proxied back over HTTP (G36). The
 * filtered public pages therefore no longer use this — they go through the
 * next.config beforeFiles rewrites (lib/routing/internal-route-rewrites.ts).
 * Only the wildcard-subdomain rewrite still does.
 *
 * @internal — exported for unit tests only
 */
export function internalRewriteUrl(request: NextRequest, pathname: string): URL {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.protocol = "http:";
  return url;
}

export function subdomainRewrite(request: NextRequest): NextResponse | null {
  const rawHost = process.env.HOST_OVERRIDE ?? (request.headers.get("host") ?? "");
  // Strip port so localhost:4001 and production work the same way.
  const hostname = rawHost.split(":")[0].toLowerCase();

  // Only act on *.blockid.au — not the apex or www.
  if (
    !hostname.endsWith(`.${MAIN_DOMAIN}`) ||
    hostname === `www.${MAIN_DOMAIN}`
  ) {
    return null;
  }

  const slug = hostname.slice(0, hostname.length - `.${MAIN_DOMAIN}`.length);
  if (!slug) return null;

  const { pathname } = request.nextUrl;

  // Let static assets and API routes resolve normally against the subdomain
  // origin — do NOT rewrite them or the browser will request
  // /_next/static/… from /startup/[slug]/_next/static/… which 404s.
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api")
  ) {
    return null; // pass-through
  }

  // Map "/" → "/startup/slug", "/some/deep" → "/startup/slug/some/deep"
  return NextResponse.rewrite(internalRewriteUrl(request, `/startup/${slug}${pathname === "/" ? "" : pathname}`));
}

// ── CSRF gate for cookie-authenticated API mutations (S9-A) ─────────────
//
// Global successor to the per-route `rejectCrossSite()` calls S8-C added to
// eleven routes (lib/security/request-guards.ts keeps the helper for any
// handler that might one day live outside the matcher). Applied once here
// so every current AND future `/api/**` mutation is covered by default.
//
// Scope — a request is refused only when ALL of:
//   • path is under `/api/`                         (pages are not JSON APIs)
//   • method is not GET / HEAD / OPTIONS            (safe methods, CORS preflight)
//   • it carries the app session cookie             (`blockid_session`, lib/auth.ts)
//   • the browser stamped `Sec-Fetch-Site: cross-site`
//
// Cookie-gating is what keeps every non-browser caller out of scope: Bearer
// cron routes (lib/security/cron-auth.ts), the API-key partner surface
// (`/api/v1/**`), the Stripe / GitHub webhooks (`/api/stripe/webhook`,
// `/api/webhook/github`) and guest POSTs (`/api/funding/preview`,
// `/api/funding/checkout`, `/api/auth/request`, contact form) never carry
// `blockid_session`, and a request without it has nothing a CSRF could
// ride on. `same-origin`, `same-site` (reseller `*.blockid.au` subdomains
// calling the apex) and `none` (user-typed navigation) pass, as does an
// absent header (curl, server-to-server, pre-2020 browsers).
//
// Allow-list decision (2026-09-11): the only routes that advertise a
// credentialed cross-site contract are `/api/watchlist` and `/api/eoi`,
// which answer CORS for `https://startupvalueindex.com` (the read-only SVI
// exchange front-end, port 4002). The session cookie is `SameSite=Lax`, so
// a browser never attaches it to that cross-site fetch and the contract is
// inert today — but it is the routes' documented intent, so it is honoured
// here as an Origin-bound exception rather than silently broken. `Origin`
// is browser-set and unforgeable, so this exception is exactly as wide as
// the CORS grant on those two routes and no wider. Nothing else qualifies:
// every `<form action="/api/…">` is same-origin (CSP `form-action 'self'`),
// OAuth / Stripe callbacks return via GET, and Sign-In-With-Google runs in
// popup mode so `/api/auth/google` is a same-origin fetch.
const CROSS_SITE_ALLOW: ReadonlyArray<readonly [path: string, origins: ReadonlySet<string>]> = [
  ["/api/watchlist", new Set(["https://startupvalueindex.com"])],
  ["/api/eoi", new Set(["https://startupvalueindex.com"])],
];

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

function crossSiteAllowed(pathname: string, origin: string | null): boolean {
  if (!origin) return false;
  for (const [path, origins] of CROSS_SITE_ALLOW) {
    if ((pathname === path || pathname.startsWith(path + "/")) && origins.has(origin)) return true;
  }
  return false;
}

/**
 * Returns a ready 403 when the request is a cookie-authenticated cross-site
 * API mutation, else null. Pure — reads only method, path, cookies and
 * headers — so it is unit-tested without the Redis / Supabase stack.
 * @internal — exported for unit tests only
 */
export function crossSiteApiGate(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  if (!pathname.startsWith("/api/")) return null;
  if (SAFE_METHODS.has(request.method.toUpperCase())) return null;
  if (!request.cookies.get(SESSION_COOKIE)?.value) return null;
  const site = (request.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (site !== "cross-site") return null;
  if (crossSiteAllowed(pathname, request.headers.get("origin"))) return null;

  // One structured line, no PII: method + route family only — never the
  // full path (`/api/evaluations/claim/[token]` carries a secret), never
  // the cookie, IP or query string.
  console.warn(JSON.stringify({
    event: "proxy.cross_site_rejected",
    method: request.method.toUpperCase(),
    route: pathname.split("/").slice(0, 4).join("/"),
  }));

  return NextResponse.json(
    { ok: false, error: "cross_site_request" },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}

// ── Server Action probe gate (G36-A) ────────────────────────────────────
//
// The app defines no Server Actions, yet scanners (React2Shell-style
// probes) POST pages with a `Next-Action` header every day. Two shapes
// reach Next's action handler and come back as a 500 with alarming log
// lines — `The Server Reference ID did not match the expected format.
// Received "x"` and, when the probe also sends `RSC: 1`, two
// `InvariantError: Expected RSC response, got text/plain. This is a bug in
// Next.js.` per request (reproduced on the live origin 2026-11-25):
//
//   • an id that is not a Next 16 Server Reference id (42 hex chars —
//     SERVER_REFERENCE_ID_LENGTH in next/dist/shared/lib/server-reference-info);
//   • any `Next-Action` request that also carries `RSC: 1` — the Next client
//     never sends both (server-action-reducer sets Accept + Next-Action +
//     router-state-tree only), so only a hand-built request does.
//
// Both are answered here with the 400 Next itself gives a malformed action
// request. A well-formed id without `RSC` still reaches Next, which answers
// a stale tab with its own 409 + `x-nextjs-action-not-found` (the client
// turns that into a reload) — that stays the "older deployment" signal.
const SERVER_ACTION_ID_RE = /^[0-9a-f]{42}$/i;

/** @internal — exported for unit tests only */
export function serverActionProbeGate(request: NextRequest): NextResponse | null {
  const actionId = request.headers.get("next-action");
  if (actionId === null) return null;
  const rsc = request.headers.get("rsc");
  if (SERVER_ACTION_ID_RE.test(actionId.trim()) && rsc !== "1") return null;
  return new NextResponse("Invalid Server Action request.", {
    status: 400,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function proxy(request: NextRequest) {
  // ── Server Action probes (G36-A) — before the subdomain rewrite so a probe
  // on `<slug>.blockid.au` never reaches Next's action handler either. ──
  const probe = serverActionProbeGate(request);
  if (probe) return applySecurityHeaders(probe);

  // ── Subdomain rewrite (must run first, before any header mutation) ──
  const rewritten = subdomainRewrite(request);
  if (rewritten) return rewritten;

  // ── CSRF gate (S9-A) — before the limiter so a forged request burns no
  // token, and before any handler so no route needs its own guard. ─────
  const crossSite = crossSiteApiGate(request);
  if (crossSite) return applySecurityHeaders(crossSite);

  // ── Visit beacon (G42-A) — the handler has its own origin check and
  // limiter. Skipping the rest keeps a page view from refreshing the session
  // or seeding `bid_jur`: counting a visit must not itself set a cookie. ──
  if (request.nextUrl.pathname === VISIT_PATH) return applySecurityHeaders(NextResponse.next());

  const pathname = request.nextUrl.pathname;
  const locale = detectLocale(request);
  const nonce = randomBytes(16).toString("base64");

  const cspHeader = buildContentSecurityPolicy(nonce);

  // ── Rate-limit gate for expensive API routes ────────────────────────
  const bucket = bucketFor(pathname);
  if (bucket) {
    const identity = clientIdentity(request);
    let result = await checkRateLimit(bucket, [pathname, identity]);
    if (result.allowed && !identity.startsWith("ip:")) {
      // Cookie-keyed visitor: the unverified cookie must not be the only
      // key (S31 review) — spend a token in the per-IP ceiling too and let
      // the tighter of the two answer.
      const ceiling = await checkRateLimit(bucket, [pathname, "ipc", clientIpIdentity(request)], {
        limitMultiplier: IP_CEILING_MULTIPLIER,
      });
      if (!ceiling.allowed || ceiling.remaining < result.remaining) result = ceiling;
    }
    if (!result.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
      if (bucket === "auth-google-nav") {
        // Top-level navigation: land on the login page with plain-language
        // copy (lib/auth/google-sign-in-errors.ts) rather than raw JSON.
        // Canonical origin: request.url is the upstream bind address behind nginx.
        const login = new URL(absoluteSiteUrl("/auth/login"));
        login.searchParams.set("google_error", "rate_limited");
        const redirect = NextResponse.redirect(login, 303);
        redirect.headers.set("Retry-After", String(retryAfterSec));
        redirect.headers.set("Cache-Control", "no-store");
        return applySecurityHeaders(redirect);
      }
      // CISO P1 (2026-08-23): auth buckets are fail-closed. When the limiter
      // backing store errors out for one of them we return 503 (not 429) so
      // callers can distinguish "you hit the ceiling" from "limiter is dead".
      const status = result.failedClosed ? 503 : 429;
      const errorMsg = result.failedClosed
        ? "Rate limiter unavailable — please retry shortly."
        : "Rate limit exceeded — please slow down.";
      const denied = NextResponse.json(
        {
          ok: false,
          error: errorMsg,
          bucket,
          retryInSeconds: retryAfterSec,
          ...(result.failedClosed ? { failClosed: true } : {}),
        },
        {
          status,
          headers: {
            "Retry-After": String(retryAfterSec),
            "X-RateLimit-Limit": String(result.limit),
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": String(Math.floor(result.resetAt / 1000)),
          },
        },
      );
      return applySecurityHeaders(denied);
    }

    const ok = NextResponse.next({
      request: { headers: requestHeadersFor(request, nonce, cspHeader, locale) },
    });
    // Ceiling headers on allowed responses too, so clients can back off
    // before they start seeing 429s.
    ok.headers.set("X-RateLimit-Limit", String(result.limit));
    ok.headers.set("X-RateLimit-Remaining", String(result.remaining));
    ok.headers.set("X-RateLimit-Reset", String(Math.floor(result.resetAt / 1000)));
    await refreshSessionAndInjectHeaders(request, ok, {
      clientFactory: getMiddlewareClient,
    });
    seedJurisdictionCookie(request, ok);
    ok.headers.set("Content-Security-Policy", cspHeader);
    ok.headers.set("x-nonce", nonce);
    ok.headers.set(LOCALE_HEADER, locale);
    return applySecurityHeaders(ok);
  }

  // ── Page path — public-page caching plan (S31-D), then SSO refresh +
  // cookie + CSP + security headers ────────────────────────────────────
  const plan = planPageResponse(request, nonce, cspHeader);
  const reqHeaders = requestHeadersFor(request, plan.nonce, plan.csp, locale);
  // Filtered URL served by another route: the router's beforeFiles rewrite
  // (next.config.ts) does the in-process hop. NOT NextResponse.rewrite() —
  // behind nginx that was proxied back to this origin over HTTP (G36).
  if (plan.internalRoute) reqHeaders.set(INTERNAL_ROUTE_HEADER, plan.internalRoute);
  const response = NextResponse.next({ request: { headers: reqHeaders } });
  if (plan.sharedCacheable) {
    // Nothing that varies per visitor may ride on a response the edge
    // will hand to everyone: no Set-Cookie (Cloudflare / nginx refuse to
    // cache one anyway), no session refresh (anonymous by construction).
  } else {
    await refreshSessionAndInjectHeaders(request, response, {
      clientFactory: getMiddlewareClient,
    });
    seedJurisdictionCookie(request, response);
  }
  response.headers.set("Content-Security-Policy", plan.csp);
  if (plan.nonce) response.headers.set("x-nonce", plan.nonce);
  if (plan.cacheControl) response.headers.set("Cache-Control", plan.cacheControl);
  response.headers.set(LOCALE_HEADER, locale);
  response.headers.set("x-blockid-csp", plan.nonce ? "nonce" : "hash");
  return applySecurityHeaders(response);
}

// ── Public-page caching plan (S31-D) ────────────────────────────────────
//
// Decides, for one page request, which CSP shape to emit, whether the
// response may be shared-cached, and whether the URL is served by another
// route (the `/funding/grants?state=…` rewrite, carried out by the
// next.config beforeFiles rewrites in lib/routing/internal-route-rewrites.ts). See
// `docs/ops/public-page-caching.md`.
//
//   flag off (default)         → nonce CSP, headers untouched — today's behaviour.
//   flag on, document cached   → hash CSP built from that document
//     (correct for ANY prerendered route, allow-listed or not: a static
//     page rendered without a nonce would otherwise be served under a
//     nonce policy and never hydrate — `/legal-templates` today).
//     + allow-listed & anonymous → `public, s-maxage, stale-while-revalidate`
//     + otherwise                → `private, no-store` (never let Next's
//       default `s-maxage=31536000` for a static page reach the edge)
//   flag on, no document       → nonce CSP (dynamic route, or ISR route not
//     rendered yet) + `private` on allow-listed routes so a nonce'd render
//     is never shared-cached.
//
// "Anonymous" = no app session, no legacy Supabase auth cookie, no locale
// override: the cached document is the English, signed-out render, and a
// visitor carrying any of those cookies must get a per-request render
// (Cloudflare mirrors this with its cache rule; nginx with
// `proxy_cache_bypass`).

interface PageResponsePlan {
  /** Route that serves this URL when it is not the URL's own path (stamped as INTERNAL_ROUTE_HEADER). */
  internalRoute: string | null;
  nonce: string | null;
  csp: string;
  cacheControl: string | null;
  sharedCacheable: boolean;
}

const IDENTITY_COOKIE_RE = /^sb-.*-auth-token(\.\d+)?$/;

/** @internal — exported for unit tests only */
export function hasVisitorIdentityCookie(request: NextRequest): boolean {
  if (request.cookies.get(SESSION_COOKIE)?.value) return true;
  if (request.cookies.get(LOCALE_COOKIE)?.value) return true;
  if (request.cookies.get("sb-access-token")?.value || request.cookies.get("sb:token")?.value) return true;
  for (const c of request.cookies.getAll()) {
    if (IDENTITY_COOKIE_RE.test(c.name) && c.value) return true;
  }
  return false;
}

function planPageResponse(request: NextRequest, nonce: string, nonceCsp: string): PageResponsePlan {
  const { pathname, searchParams } = request.nextUrl;
  const internalRoute = internalRouteFor(pathname, searchParams);
  const servedPath = internalRoute ?? pathname;
  const nonceMode: PageResponsePlan = { internalRoute, nonce, csp: nonceCsp, cacheControl: null, sharedCacheable: false };

  if (!publicHashModeEnabled()) return nonceMode;
  if (pathname.startsWith("/api/")) return nonceMode;

  const route = publicCacheableRoute(servedPath);
  const documentHashes = prerenderScriptHashes(servedPath);
  if (!documentHashes) {
    return route ? { ...nonceMode, cacheControl: PRIVATE_CACHE_CONTROL } : nonceMode;
  }
  const anonymous = !hasVisitorIdentityCookie(request);
  const shared = Boolean(route) && anonymous;
  return {
    internalRoute,
    nonce: null,
    csp: buildHashContentSecurityPolicy(documentHashes),
    cacheControl: shared && route ? publicCacheControl(route) : PRIVATE_CACHE_CONTROL,
    sharedCacheable: shared,
  };
}

/**
 * Matcher notes:
 *
 * `/api` is deliberately INCLUDED — the rate-limit buckets above all live
 * under `/api/*`, and the previous proxy excluded them, which is how the
 * limiter ended up dead. The S9-A CSRF gate relies on the same coverage:
 * every `/api/**` route handler sits behind this matcher — the extension
 * exclusions are for static files, and the three dotted API paths
 * (`/api/openapi.json`, `/api/funding/calendar.ics`,
 * `/api/evaluations/batch/[id]/export.csv`) are GET-only with extensions
 * that are not in the list anyway. `src/proxy.test.ts` pins both facts.
 * Static assets and Next internals are skipped (they render no HTML and
 * consume no nonce).
 *
 * The `missing` clause keeps prefetched `next/link` navigations out, so a
 * prefetch cannot burn a rate-limit token or bust caches.
 */
export const config = {
  matcher: [
    {
      source:
        "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|woff|woff2|ttf|otf|css|js|map)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
