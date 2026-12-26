// POST /api/visit — the first-party visit beacon (G42-A). Replies 204.
//
//   {k:"view", p, r?, us?, um?, uc?, w?}   → page_view
//   {k:"engaged", p, s, d, w?}             → page_engaged (one per visible stretch)
//   {k:"intake", surface, kind, outcome, reason?, w?} → intake_attempt the server cannot see
//   {k:"consent"}                          → the visitor just pressed Accept
//
// The browser only says where it is. Who it is — human / bot / internal,
// signed in, country, language, device — is read from the request here. What
// a row may hold is decided in lib/analytics/traffic-class.ts.
//
// This is also the one place that sets or removes `blockid_vid`
// (lib/analytics/visitor-id.ts): set on consent once identityCaptureOn(),
// removed on refusal or GPC at any time.
//
// GET /api/visit → {ask}: should the banner ask somebody who accepted under
// the old wording whether we may recognise their browser? Records nothing.

import { z } from "zod";
import { SESSION_COOKIE } from "@/lib/auth-cookie";
import { hasVisitorConsent, identityCaptureOn, linkIdentity, shouldAskRecognition, visitorIdFromHeaders } from "@/lib/analytics/identity";
import { CLIENT_INTAKE_KINDS, CLIENT_INTAKE_OUTCOMES, CLIENT_INTAKE_REASONS, CLIENT_INTAKE_SURFACES } from "@/lib/analytics/intake-surfaces";
import {
  classifyTraffic,
  cookieValue,
  countryFromHeaders,
  deviceFromUa,
  hasOptOutSignal,
  langFromHeaders,
  normalisePath,
  normaliseRefHost,
  normaliseUtm,
} from "@/lib/analytics/traffic-class";
import { CONSENT_COOKIE, VISITOR_COOKIE, clearVisitorCookie, visitorCookie } from "@/lib/analytics/visitor-id";
import { emitWebEvent } from "@/lib/analytics/web-events";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const MAX_BODY_BYTES = 2_048;
export const RATE_MAX = 240;

const flag = z.literal(1).optional();
const text = z.string().max(512).nullish();
const Body = z.discriminatedUnion("k", [
  z.object({ k: z.literal("view"), p: z.string().max(1_024), r: text, us: text, um: text, uc: text, w: flag }),
  z.object({ k: z.literal("engaged"), p: z.string().max(1_024), s: z.number().min(0), d: z.number().min(0), w: flag }),
  z.object({
    k: z.literal("intake"),
    surface: z.enum(CLIENT_INTAKE_SURFACES),
    kind: z.enum(CLIENT_INTAKE_KINDS),
    outcome: z.enum(CLIENT_INTAKE_OUTCOMES),
    reason: z.enum(CLIENT_INTAKE_REASONS).nullish(),
    w: flag,
  }),
  z.object({ k: z.literal("consent") }),
]);

const reply = (status: number, setCookie?: string | null) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", ...(setCookie ? { "Set-Cookie": setCookie } : {}) } });

function hostOf(value: string | null): string | null {
  try {
    return value ? new URL(value).host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Our own pages only: a third-party site must not be able to fill the visit table. */
function isSameOrigin(headers: Headers, host: string): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  return hostOf(headers.get("origin")) === host;
}

/** `{slug}.blockid.au/x` is `/startup/{slug}/x`; the slug names a customer, so it is dropped. */
function pathOnHost(hostname: string, path: string): string {
  const customer = hostname.endsWith(".blockid.au") && hostname !== "www.blockid.au";
  return customer && path.startsWith("/") ? `/startup/x${path}` : path;
}

export async function GET(request: Request): Promise<Response> {
  return Response.json({ ask: shouldAskRecognition(request.headers) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const { headers } = request;
  const host = (headers.get("host") ?? "").toLowerCase();
  if (!isSameOrigin(headers, host)) return reply(403);
  if (enforceRateLimit("visit", null, request, RATE_MAX, 60_000)) return reply(429);

  if (Number(headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return reply(413);
  const raw = await request.text().catch(() => "");
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return reply(413);
  let json: unknown = null;
  try {
    json = JSON.parse(raw);
  } catch {
    /* falls through to the schema */
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) return reply(400);
  const body = parsed.data;

  let user: { id: string; email?: string | null; role?: string | null } | null = null;
  if (cookieValue(headers, SESSION_COOKIE)) {
    try {
      const { getCurrentUser } = await import("@/lib/auth");
      user = await getCurrentUser();
    } catch {
      user = null;
    }
  }
  const { traffic, bot_reason } = classifyTraffic(headers, { actor: user, webdriver: "w" in body && body.w === 1 });

  const hostname = host.split(":")[0];
  let visitorId = visitorIdFromHeaders(headers);
  let setCookie: string | null = null;
  if (hasVisitorConsent(headers)) {
    // Only browsers of people get an id; a bot has nothing to come back to.
    if (identityCaptureOn() && !visitorId && traffic === "human") {
      visitorId = crypto.randomUUID();
      setCookie = visitorCookie(visitorId, { secure: hostname !== "localhost" && hostname !== "127.0.0.1" });
    }
  } else if (cookieValue(headers, VISITOR_COOKIE) && (hasOptOutSignal(headers) || cookieValue(headers, CONSENT_COOKIE) === "denied")) {
    setCookie = clearVisitorCookie();
  }
  if (traffic === "human") void linkIdentity({ visitorId, userId: user?.id, email: user?.email });
  if (body.k === "consent") return reply(204, setCookie);

  const who = { userId: user?.id ?? null, visitorId };
  if (body.k === "intake") {
    const { surface, kind, outcome, reason } = body;
    emitWebEvent({ name: "intake_attempt", params: { surface, input_kind: kind, outcome, reason, traffic } }, headers, who);
    return reply(204, setCookie);
  }

  const path = normalisePath(pathOnHost(hostname, body.p));
  if (!path) return reply(400);
  if (body.k === "engaged") {
    const seconds = Math.min(1_800, Math.round(body.s));
    const scroll_pct = Math.min(100, Math.round(body.d));
    if (seconds > 0) emitWebEvent({ name: "page_engaged", params: { path, seconds, scroll_pct, traffic } }, headers, who);
    return reply(204, setCookie);
  }
  emitWebEvent(
    {
      name: "page_view",
      params: {
        path,
        ref_host: normaliseRefHost(body.r, hostname),
        utm_source: normaliseUtm(body.us),
        utm_medium: normaliseUtm(body.um),
        utm_campaign: normaliseUtm(body.uc),
        device: deviceFromUa(headers.get("user-agent")),
        country: countryFromHeaders(headers),
        lang: langFromHeaders(headers),
        signed_in: user !== null,
        traffic,
        bot_reason,
      },
    },
    headers,
    who,
  );
  return reply(204, setCookie);
}
