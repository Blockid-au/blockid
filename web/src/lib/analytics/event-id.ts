// The ONE place analytics ids are made uuid-safe (G42-A).
//
// `analytics_events.event_id` and `user_id` are uuid columns, and the sink
// writes up to 20 events in one upsert: a single `payg_paid:cs_…` id used to
// fail the whole batch ("invalid input syntax for type uuid").

import { createHash } from "node:crypto";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * uuid-shaped SHA-1 of `blockid:funnel:<step>:<key>` (v5-style: version
 * nibble 5, RFC 4122 variant). Same (step, key) → same id, always. Rows are
 * already stored under these ids — never change the recipe.
 */
export function funnelEventId(step: string, key: string): string {
  const hex = createHash("sha1").update(`blockid:funnel:${step}:${key}`).digest("hex").slice(0, 32);
  const v = `5${hex.slice(13, 16)}`;
  const variant = ((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + hex.slice(17, 20);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${v}-${variant}-${hex.slice(20, 32)}`;
}

/** A uuid passes through untouched; any other string maps to a deterministic uuid (idempotency kept). */
export function normaliseEventId(raw: string): string {
  return UUID_RE.test(raw) ? raw : funnelEventId("raw", raw);
}

/** `user_id` is a FK to app_users: a value that is not a uuid can never match, so it becomes null. */
export function normaliseUserId(raw: string | null | undefined): string | null {
  return typeof raw === "string" && UUID_RE.test(raw) ? raw : null;
}
