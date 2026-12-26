// First-party visit rows (G42-A): `page_view`, `page_engaged`,
// `intake_attempt` in analytics_events with `source = 'web'` and
// `consent_granted` false. The param shapes below are the data contract the
// reports read (docs/plans/g42-real-traffic-full-review-2026-12-25.md § 2, 5).
// Every row also gets `identity` (account | visitor | day), and `visitor_id`
// when the visitor agreed to analytics.
//
// Not part of the AnalyticsEvent union on purpose: those names are audited
// against GA4, and these never leave our database (server.ts WEB_SOURCE).

import "server-only";
import { identityCaptureOn, identityLevel } from "./identity";
import { WEB_SOURCE, emitEventSafe } from "./server";
import type { Traffic } from "./traffic-class";
import { visitSessionId } from "./visit-session";

export const WEB_EVENT_NAMES = Object.freeze(["page_view", "page_engaged", "intake_attempt"] as const);

export interface PageViewParams {
  path: string;
  ref_host?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  device: "mobile" | "tablet" | "desktop";
  country?: string | null;
  lang?: string | null;
  signed_in: boolean;
  traffic: Traffic;
  bot_reason?: string | null;
}

/** One row per visible stretch of a page: SUM `seconds` per page view, take MAX `scroll_pct`. */
export interface PageEngagedParams {
  path: string;
  seconds: number;
  scroll_pct: number;
  traffic: Traffic;
}

export type IntakeOutcome = "started" | "submitted" | "rejected" | "failed" | "completed";

export interface IntakeAttemptParams {
  surface: string;
  input_kind: string;
  outcome: IntakeOutcome;
  /** An error CODE — never what the visitor typed, their e-mail or a file name. */
  reason?: string | null;
  traffic: Traffic;
}

type WebEvent =
  | { name: "page_view"; params: PageViewParams }
  | { name: "page_engaged"; params: PageEngagedParams }
  | { name: "intake_attempt"; params: IntakeAttemptParams };

export interface WebIdentity {
  /** The signed-in account. */
  userId: string | null;
  /** From visitorIdFromHeaders() — never the raw cookie, which may lack consent. */
  visitorId: string | null;
}

/**
 * Queue one row. Fire-and-forget; empty params are left out. Every web row
 * passes here, so this is where identity is dropped until Privacy v2.7 takes
 * effect — whatever the caller knows.
 */
export function emitWebEvent(event: WebEvent, headers: Headers, who: WebIdentity): void {
  const { userId, visitorId } = identityCaptureOn() ? who : { userId: null, visitorId: null };
  const params = { ...event.params, identity: identityLevel(userId, visitorId), visitor_id: visitorId };
  emitEventSafe({
    name: event.name,
    params: Object.fromEntries(Object.entries(params).filter(([, v]) => v !== null && v !== undefined)),
    userId,
    sessionId: visitSessionId(headers),
    consentGranted: false,
    source: WEB_SOURCE,
  });
}
