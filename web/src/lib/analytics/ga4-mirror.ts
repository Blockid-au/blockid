// What the server may mirror to GA4 (Measurement Protocol), and in what shape.
// Pure — server.ts writeGa4 does the fetch, ga4-event-audit.ts uses the same
// rules to decide which rows SHOULD have arrived (G42-C).
//
// Rules
//   * a browser-originated row (`client`, `web`) goes only with consent; it
//     alone may carry its session and user id;
//   * a server / webhook row is telemetry about the business, not about a
//     person: the server does not know the visitor's cookie choice (the
//     `consentGranted: true` those emitters pass is a constant), so it is sent
//     without user, session or order identity, under one fixed client id.
//     A client id per event would also add a fake GA4 "user" for each one;
//   * QA, internal and bot rows are never sent;
//   * an event the browser tag already sends is not sent twice.

export interface Ga4MirrorEvent {
  event_id: string;
  event_name: string;
  user_id: string | null;
  session_id: string | null;
  params: Record<string, unknown>;
  consent_granted: boolean;
  source: string;
}

export interface Ga4Payload {
  client_id: string;
  user_id?: string;
  events: Array<{ name: string; params: Record<string, unknown> }>;
}

/** GA4 needs a client id; every server-side event shares this one ("one user" in the reports). */
export const GA4_SERVER_CLIENT_ID = "blockid.server";
/** Measurement Protocol cap per request. */
const MP_MAX_EVENTS = 25;

const BROWSER_SOURCES: ReadonlySet<string> = new Set(["client", "web"]);

/** Emitted by the server AND by `trackEvent()` in the browser: GA4 takes the browser one. */
export const GA4_BROWSER_TWINS: ReadonlySet<string> = new Set([
  "dossier_view",
  "funding_report_paid",
  "tbr_clarity_answered",
  "tbr_export",
  "tbr_section_view",
  "feedback_letter_viewed",
  "feedback_action_clicked",
  "checkout_completed",
]);

/** Params that identify a person, a payment or a customer record. */
const IDENTITY_PARAMS: ReadonlySet<string> = new Set([
  "user_id",
  "session_id",
  "email",
  "order_id",
  "upgrade_of_order_id",
  "invoice_id",
  "grant_id",
  "key_id",
  "reviewer_id",
  "token_hash",
  "organisation",
  "startup",
  "project_id",
  "analysis_id",
  "snapshot_id",
  "evaluation_id",
  "report_id",
  "slug",
  "url_host",
]);

/** `esic_gate.warn_missing` → `esic_gate_warn_missing`; GA4 drops names with other characters or > 40 long. */
export function ga4EventName(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 40);
}

/** QA run, internal account or bot — never business traffic. */
export function isNonCustomerRow(params: Record<string, unknown> | null | undefined): boolean {
  return params?.qa === true || params?.traffic === "internal" || params?.traffic === "bot";
}

export function shouldMirrorToGa4(e: Pick<Ga4MirrorEvent, "event_name" | "params" | "consent_granted" | "source">): boolean {
  if (isNonCustomerRow(e.params)) return false;
  if (BROWSER_SOURCES.has(e.source)) return e.consent_granted;
  return !GA4_BROWSER_TWINS.has(e.event_name);
}

function withoutIdentity(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).filter(([k]) => !IDENTITY_PARAMS.has(k)));
}

/** One payload per client id, ≤ 25 events each. */
export function buildGa4Payloads(batch: readonly Ga4MirrorEvent[]): Ga4Payload[] {
  const grouped = new Map<string, Ga4MirrorEvent[]>();
  for (const e of batch) {
    if (!shouldMirrorToGa4(e)) continue;
    const key = BROWSER_SOURCES.has(e.source) ? e.session_id || e.user_id || `anon-${e.event_id}` : GA4_SERVER_CLIENT_ID;
    const group = grouped.get(key);
    if (group) group.push(e);
    else grouped.set(key, [e]);
  }

  const out: Ga4Payload[] = [];
  for (const [clientId, events] of grouped) {
    const browser = clientId !== GA4_SERVER_CLIENT_ID;
    for (let i = 0; i < events.length; i += MP_MAX_EVENTS) {
      const chunk = events.slice(i, i + MP_MAX_EVENTS);
      const userId = browser ? chunk[0].user_id : null;
      out.push({
        client_id: clientId,
        ...(userId ? { user_id: userId } : {}),
        events: chunk.map((e) => ({
          name: ga4EventName(e.event_name),
          params: {
            ...withoutIdentity(e.params),
            engagement_time_msec: 1,
            ...(browser && e.session_id ? { session_id: e.session_id } : {}),
          },
        })),
      });
    }
  }
  return out;
}
