// /admin/leads — the leads inbox (G37 D36). Admin only (same inline guard as
// /admin/validation). One list over leads (contact / demo form, sign-in
// follow-up, CTAs — editable), tbr_leads and contact_unlock_requests
// (read-only), with the consent class per row; the client posts edits to
// /api/admin/leads and links the express-consent CSV export.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ADMIN_EMAIL, getCurrentUser } from "@/lib/auth";
import { getSupabaseAdmin } from "@/lib/supabase";
import { loadInbox, type InboxClient } from "@/lib/leads/inbox";
import { LeadsInboxClient } from "./leads-inbox-client";

export const metadata: Metadata = {
  title: "Leads inbox — Admin",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function AdminLeadsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/admin/leads");
  const isAdmin = user.email === ADMIN_EMAIL || user.role === "admin";
  if (!isAdmin) redirect("/admin");

  const inbox = await loadInbox(getSupabaseAdmin() as unknown as InboxClient | null);

  return (
    <LeadsInboxClient
      user={{ email: user.email, displayName: user.displayName ?? null }}
      initialRows={inbox.rows}
      migrationPending={inbox.migrationPending}
      warnings={inbox.warnings}
    />
  );
}
