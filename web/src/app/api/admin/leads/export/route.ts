// GET /api/admin/leads/export — CSV of EXPRESS-consent contacts only (G37 D36).
//
// Spam Act 2003: a marketing list may only carry people who ticked an
// unticked box (contact form, sign-in follow-up, signup / register /
// /analyze). Accounts with inferred consent from before the 25/09/2026
// cut-over, people with no consent, anyone unsubscribed / suppressed, and
// QA / test rows never export. Admin only; no-store.

import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/reseller/require-admin";
import { getSupabaseAdmin } from "@/lib/supabase";
import { loadInbox, type InboxClient } from "@/lib/leads/inbox";
import { expressConsentCsv } from "@/lib/leads/model";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (!isAdmin(user)) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });

  const supabase = getSupabaseAdmin();
  const inbox = await loadInbox(supabase as unknown as InboxClient | null);
  const csv = expressConsentCsv(inbox.rows);
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="blockid-express-consent-${day}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
