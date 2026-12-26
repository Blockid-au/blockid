// /admin/submissions — G39-C (founder 13/12/2026): every valuation and
// business-report submission in a period, with status, revenue, AI cost, run
// time, title / website / stored summary / valuation and the masked customer.
// Admin only (same inline gate as /admin/leads and /admin/funnel). Query:
// ?range=7d|30d|week · &week=YYYY-MM-DD (any day of the Sydney week) ·
// &internal=1 to include QA / internal rows. CSV: /api/admin/submissions/export.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ADMIN_EMAIL, getCurrentUser } from "@/lib/auth";
import { getSupabaseAdmin } from "@/lib/supabase";
import { loadSubmissionsReport, resolvePeriod, type SubmissionsClient } from "@/lib/admin/submissions-report";
import { AUDIT_REFUSED, recordContentView } from "@/lib/admin/content-audit";
import { SubmissionsView } from "./submissions-view";

export const metadata: Metadata = {
  title: "Submissions — BlockID Admin",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Search = { range?: string | string[]; week?: string | string[]; internal?: string | string[] };

function one(v: string | string[] | undefined): string | null {
  return typeof v === "string" ? v : Array.isArray(v) ? v[0] ?? null : null;
}

export default async function AdminSubmissionsPage({ searchParams }: { searchParams?: Promise<Search> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/admin/submissions");
  const isAdmin = user.email === ADMIN_EMAIL || user.role === "admin";
  if (!isAdmin) redirect("/admin");

  const sp = searchParams ? await searchParams : {};
  const period = resolvePeriod({ range: one(sp.range), week: one(sp.week) });
  const internal = one(sp.internal) === "1";
  let report = await loadSubmissionsReport(getSupabaseAdmin() as unknown as SubmissionsClient | null, {
    period,
    includeInternal: internal,
    adminEmail: ADMIN_EMAIL,
  });

  // The rows show titles, websites and summaries of what customers submitted.
  if (report.rows.length > 0) {
    const recorded = await recordContentView({
      adminId: user.id,
      resourceType: "submissions",
      resourceId: `${period.from}/${period.to}`,
      detail: { rows: report.rows.length, via: "page" },
    });
    if (!recorded) report = { ...report, rows: [], warnings: [...report.warnings, AUDIT_REFUSED] };
  }

  return (
    <SubmissionsView
      user={{ email: user.email, displayName: user.displayName ?? null }}
      report={report}
      query={{ range: period.range, week: period.weekStart, internal }}
    />
  );
}
