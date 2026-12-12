// G37 Lane A item 5 — bind the live report link to the paying Stripe session.
//
// The success URL create-order hands Stripe is
// `/one-click-report/success?order=<guest order id>&session_id={CHECKOUT_SESSION_ID}`.
// Stripe reveals the session id only to the buyer it redirects, so
// "the caller knows the session id stamped on this order row" is the proof
// that it is the paying browser (or someone the buyer shared the URL with).
// GET /api/guest-analysis/status/[id] hands the analysis id + signed
// `/analyze/<id>?t=` link ONLY when this check passes.
//
// Pure `node:crypto`; shared by the route and its test.

import { timingSafeEqual } from "node:crypto";

/** Stripe Checkout Session ids: `cs_test_…` / `cs_live_…`. */
export const CHECKOUT_SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Constant-time equality of the caller's session id and the row's. */
export function sessionMatches(given: string | null | undefined, stored: unknown): boolean {
  if (!given || typeof stored !== "string" || !CHECKOUT_SESSION_RE.test(given)) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(stored, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `report_data.fullReport.analysisId` once the runner handed the order to the report job. */
export function handedOffAnalysisId(reportData: unknown): string | null {
  if (!reportData || typeof reportData !== "object") return null;
  const full = (reportData as { fullReport?: { analysisId?: unknown } }).fullReport;
  const id = full?.analysisId;
  return typeof id === "string" && UUID_RE.test(id) ? id : null;
}
