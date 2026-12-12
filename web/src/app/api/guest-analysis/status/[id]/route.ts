/**
 * GET /api/guest-analysis/status/[id] — poll delivery status for a guest order.
 *
 * Public — no auth required. The success page polls this endpoint after
 * Stripe redirects the buyer to /one-click-report/success. Without proof of
 * payment the response is deliberately narrow: only the status transition
 * and (once delivered) the PDF URL. We do NOT echo email / input value /
 * report_data — those are PII or paid deliverables that must not leak via a
 * knowable UUID URL.
 *
 * G37 (Lane A item 5) — the PAYING SESSION gets the live report link. The
 * success URL carries `order=<id>` and Stripe's `session_id`
 * (create-order). When the caller passes `?session_id=` and it equals the
 * row's `stripe_session_id` (constant-time compare; the id is only ever
 * revealed to the buyer by Stripe's redirect), the response adds, once the
 * order is handed to the report job, the `analysisId` and the signed
 * `/analyze/<id>?t=…` link (download-token.ts, 30 days) so the page can move
 * the buyer onto the live stage timeline with its ETA. A wrong or missing
 * session id never sees either.
 *
 * Response:
 *   200 { status, deliveredAt, reportPdfUrl, verified, handedOff?, analysisId?, reportUrl?, refunded? }
 *   400 invalid id
 *   404 not found
 *   503 db not configured
 */

import { NextResponse } from "next/server";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";
import { mintDownloadToken } from "@/lib/analyses/first-analysis/download-token";
import { handedOffAnalysisId, sessionMatches } from "@/lib/guest-analysis/session-binding";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Database not configured" },
      { status: 503 },
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: "Database not configured" },
      { status: 503 },
    );
  }

  const { data, error } = await supabase
    .from("guest_analyses")
    .select("status, delivered_at, report_pdf_url, stripe_session_id, report_data")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    console.error(
      "[guest-analysis:status] query failed",
      error.message,
    );
    return NextResponse.json({ error: "Query failed" }, { status: 500 });
  }

  if (!data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let sessionId: string | null = null;
  try {
    sessionId = new URL(request.url).searchParams.get("session_id");
  } catch {
    sessionId = null;
  }
  const verified = sessionMatches(sessionId, data.stripe_session_id);

  const base = {
    status: data.status,
    deliveredAt: data.delivered_at ?? null,
    reportPdfUrl: data.report_pdf_url ?? null,
    verified,
  };
  if (!verified) {
    return NextResponse.json(base, { headers: { "cache-control": "no-store" } });
  }

  const analysisId = handedOffAnalysisId(data.report_data);
  const token = analysisId ? mintDownloadToken(analysisId) : null;
  return NextResponse.json(
    {
      ...base,
      handedOff: Boolean(analysisId),
      analysisId,
      reportUrl: analysisId && token ? `/analyze/${encodeURIComponent(analysisId)}?t=${encodeURIComponent(token)}` : null,
      refunded: data.status === "refunded",
    },
    { headers: { "cache-control": "no-store" } },
  );
}
