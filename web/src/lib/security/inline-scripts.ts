/**
 * The app's own first-party inline scripts — ONE source of truth for the
 * components that render them (root layout, GoogleAnalytics) and for the
 * proxy's CSP builders, which allow them by SHA-256 hash
 * (`lib/security/inline-script-hashes.ts`).
 *
 * S31-D (2026-09-13). Until now every inline script carried the per-request
 * nonce, which the root layout read via `headers()` — and that single call
 * made every route dynamic (`cache-control: private, no-store`, every
 * `revalidate` export inert; capacity audit §3). Hash sources let the same
 * scripts run without a nonce, so the layout no longer needs `headers()`
 * and public pages can be ISR + edge-cached. Hash sources are honoured in
 * both CSP modes: alongside `'nonce-…' 'strict-dynamic'` (dynamic pages) and
 * in the nonce-less hash policy (prerendered pages).
 *
 * RULES
 *   • The string rendered into the DOM must be byte-identical to the string
 *     hashed — render `{SNIPPET}` / `dangerouslySetInnerHTML` from these
 *     constants, never a copy. `inline-script-hashes.test.ts` pins them.
 *   • Snippets that depend on env (GA / GTM ids) are built by functions so
 *     the renderer and the proxy agree on the same env at runtime.
 *   • Keep this list short: every hash is ~50 bytes on every response.
 *   • This module is imported by a "use client" component — no Node
 *     built-ins here (hashing lives in inline-script-hashes.ts).
 */

/**
 * Light-only legacy preference migration, synchronous before first paint.
 * Renders as a plain `<script>` in `<head>` and shares its exact CSP hash.
 */
// G30: normalize legacy preferences before first paint. Keep the exported
// catalogue name stable so CSP hashes are derived from this exact new text.
export const THEME_RESTORE_SCRIPT =
  `(function(){var r=document.documentElement;r.classList.remove("dark");r.setAttribute("data-theme","light");r.style.colorScheme="light";try{localStorage.removeItem("blockid_theme");localStorage.setItem("blockid_theme_version","light-v1")}catch(e){}})()`;

/**
 * Google Consent Mode v2 defaults — DENIED before gtag.js loads (OAIC APP
 * 3 / APP 6 opt-in analytics). Must execute ahead of the afterInteractive
 * gtag.js tag; a parser-inserted `<head>` script always does.
 */
export const GTAG_CONSENT_DEFAULT_SCRIPT = [
  `window.dataLayer=window.dataLayer||[];`,
  `function gtag(){dataLayer.push(arguments);}`,
  `gtag('consent','default',{analytics_storage:'denied',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',functionality_storage:'granted',security_storage:'granted',wait_for_update:500});`,
].join("");

/** GTM bootstrap (only when NEXT_PUBLIC_GTM_ID is set). */
export function gtmInitScript(gtmId: string): string {
  return (
    `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});` +
    `var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;` +
    `j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})` +
    `(window,document,'script','dataLayer','${gtmId}');`
  );
}

/**
 * G37 F1-3 — query params that carry a capability and must never reach GA4.
 *   order + session_id — /one-click-report/success: together they unlock the
 *                        signed report link via /api/guest-analysis/status;
 *   t                  — the signed report link itself (/analyze/<id>?t=…);
 *   token              — every other tokenised link.
 * GA4 records page_location / page_referrer (even as consent-denied
 * cookieless pings), so anyone with GA access could rebuild the link.
 */
export const GA_REDACTED_QUERY_PARAMS = ["order", "session_id", "t", "token"] as const;

/**
 * GA4 `gtag('config', …)` bootstrap (only when NEXT_PUBLIC_GA_MEASUREMENT_ID is set).
 *
 * G37 F1-3: when the URL (or the referrer) carries one of
 * GA_REDACTED_QUERY_PARAMS, `page_location` / `page_referrer` are set to the
 * URL with those params removed (the rest — utm_* etc. — kept). A URL
 * without them leaves the config exactly as before (GA's own defaults).
 */
export function gaConfigScript(measurementId: string): string {
  const keys = GA_REDACTED_QUERY_PARAMS.map((k) => `'${k}'`).join(",");
  return (
    `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());` +
    `(function(){var c={send_page_view:true,custom_map:{dimension1:'article_category',` +
    `dimension2:'article_primary_keyword',dimension3:'content_type',dimension4:'article_reading_time'}};` +
    `var k=[${keys}];function r(h){if(!h)return null;try{var u=new URL(h),d=0;` +
    `for(var i=0;i<k.length;i++){if(u.searchParams.has(k[i])){u.searchParams.delete(k[i]);d=1}}return d?u.href:null}catch(e){return null}}` +
    `var l=r(location.href);if(l)c.page_location=l;var f=r(document.referrer);if(f)c.page_referrer=f;` +
    `gtag('config','${measurementId}',c)})();`
  );
}

/**
 * Only `[A-Za-z0-9_-]` ids are interpolated into script text; anything else
 * is treated as unset so a malformed env value can never break out of the
 * string literal (and the renderer + hasher drop it the same way).
 */
export function safeAnalyticsId(raw: string | undefined): string | null {
  const v = (raw ?? "").trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}

export interface AnalyticsIds {
  gaMeasurementId: string | null;
  gtmId: string | null;
}

/**
 * The analytics ids as the running bundle sees them. `NEXT_PUBLIC_*` reads
 * are literal so Next inlines them identically into the client, server and
 * proxy bundles at build time.
 */
export function analyticsIdsFromEnv(): AnalyticsIds {
  return {
    gaMeasurementId: safeAnalyticsId(process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID),
    gtmId: safeAnalyticsId(process.env.NEXT_PUBLIC_GTM_ID),
  };
}

/** Every first-party inline script the root layout can render, given the ids. */
export function firstPartyInlineScripts(ids: AnalyticsIds = analyticsIdsFromEnv()): string[] {
  const out = [THEME_RESTORE_SCRIPT, GTAG_CONSENT_DEFAULT_SCRIPT];
  if (ids.gtmId) out.push(gtmInitScript(ids.gtmId));
  if (ids.gaMeasurementId) out.push(gaConfigScript(ids.gaMeasurementId));
  return out;
}
