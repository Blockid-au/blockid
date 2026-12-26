// GET /api/account/export — the signed-in person's own data as one JSON file
// (Privacy clause 8). See lib/privacy/account-export.ts for what is in it.

import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { buildAccountExport } from "@/lib/privacy/account-export";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Authentication required" }, { status: 401 });
  const limited = enforceRateLimit("account-export", user.id, request, 5, 60 * 60_000);
  if (limited) return limited;
  const db = getSupabaseAdmin();
  if (!db) return NextResponse.json({ ok: false, error: "Export is unavailable right now — try again shortly." }, { status: 503 });

  const file = await buildAccountExport(db, user.id);
  return new NextResponse(JSON.stringify(file, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="blockid-my-data-${file.exported_at.slice(0, 10)}.json"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
