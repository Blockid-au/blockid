// /api/admin/leads — the admin leads inbox (G37 D36).
//
//   GET   unified list (leads + tbr_leads + contact_unlock_requests) with the
//         consent class per row; `?interest= &status= &source= &show_test=1`
//         filter server-side (test / QA rows hidden by default).
//   POST  { id, status?, notes?, follow_up_at? } — edits ONE `leads` row
//         (the other two tables are read-only here). Closed status set,
//         bounded notes, ISO date or null. Before 0480 the columns do not
//         exist → 409 { error: "migration_pending" } instead of the silent
//         no-op the old route did (it wrote status / notes that never existed).
//
// Admin only (G36-A): signed in is not enough.

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/reseller/require-admin";
import { getSupabaseAdmin } from "@/lib/supabase";
import { apiRoute } from "@/lib/audit/api-route";
import { loadInbox, type InboxClient } from "@/lib/leads/inbox";
import { filterInbox, normaliseStatus } from "@/lib/leads/model";
import { isMissingColumnError } from "@/lib/leads/store";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NOTES_MAX = 4000;

async function guard(): Promise<NextResponse | null> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  if (!isAdmin(user)) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  return null;
}

export async function GET(req: NextRequest) {
  const denied = await guard();
  if (denied) return denied;

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ rows: [], migrationPending: false, warnings: [] }, { headers: NO_STORE });

  const inbox = await loadInbox(supabase as unknown as InboxClient);
  const q = req.nextUrl.searchParams;
  const rows = filterInbox(inbox.rows, {
    interest: q.get("interest") || null,
    status: q.get("status") || null,
    source: q.get("source") || null,
    hideTest: q.get("show_test") !== "1",
  });
  return NextResponse.json({ rows, migrationPending: inbox.migrationPending, warnings: inbox.warnings }, { headers: NO_STORE });
}

/** Validate a POST body → the update patch, or a 400 reason. Exported for tests. */
export function leadPatch(body: unknown): { ok: true; id: string; patch: Record<string, unknown> } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "invalid_body" };
  const b = body as Record<string, unknown>;
  const id = typeof b.id === "string" ? b.id.trim() : "";
  if (!UUID_RE.test(id)) return { ok: false, error: "invalid_id" };
  const patch: Record<string, unknown> = {};
  if ("status" in b) {
    const s = normaliseStatus(b.status);
    if (!s) return { ok: false, error: "invalid_status" };
    patch.status = s;
  }
  if ("notes" in b) {
    if (b.notes !== null && typeof b.notes !== "string") return { ok: false, error: "invalid_notes" };
    const n = typeof b.notes === "string" ? b.notes.trim() : "";
    if (n.length > NOTES_MAX) return { ok: false, error: "notes_too_long" };
    patch.notes = n || null;
  }
  if ("follow_up_at" in b) {
    const f = b.follow_up_at;
    if (f === null || f === "") patch.follow_up_at = null;
    else if (typeof f === "string" && Number.isFinite(Date.parse(f))) patch.follow_up_at = new Date(Date.parse(f)).toISOString();
    else return { ok: false, error: "invalid_follow_up_at" };
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: "nothing_to_update" };
  patch.updated_at = new Date().toISOString();
  return { ok: true, id, patch };
}

async function POST_handler(req: NextRequest) {
  const denied = await guard();
  if (denied) return denied;

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503, headers: NO_STORE });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400, headers: NO_STORE });
  }
  const parsed = leadPatch(body);
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: 400, headers: NO_STORE });

  const { data, error } = await supabase.from("leads").update(parsed.patch).eq("id", parsed.id).select("id");
  if (error) {
    if (isMissingColumnError(error)) {
      return NextResponse.json({ ok: false, error: "migration_pending" }, { status: 409, headers: NO_STORE });
    }
    console.error("[admin:leads] update failed", (error as { code?: string }).code ?? "unknown");
    return NextResponse.json({ ok: false, error: "update_failed" }, { status: 500, headers: NO_STORE });
  }
  if (!Array.isArray(data) || data.length === 0) {
    return NextResponse.json({ ok: false, error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}

// S20-A — audited via apiRoute (src/lib/audit/api-route.ts); exemptions live in src/lib/audit/allowlist.json.
export const POST = apiRoute({ route: "api/admin/leads/route.ts", method: "POST" }, POST_handler);
