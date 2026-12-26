// GET /api/admin/submissions/export — CSV of the /admin/submissions report
// (G39-C). Same query as the page (?range=7d|30d|week&week=…&internal=1).
// Admin only; no-store; customer e-mails are masked in every row.

import { NextResponse } from "next/server";
import { ADMIN_EMAIL, getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/reseller/require-admin";
import { getSupabaseAdmin } from "@/lib/supabase";
import { loadSubmissionsReport, resolvePeriod, type SubmissionsClient } from "@/lib/admin/submissions-report";
import { AUDIT_REFUSED, recordContentView } from "@/lib/admin/content-audit";
import { submissionsCsv, submissionsCsvFilename } from "@/lib/admin/submissions-report-render";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (!isAdmin(user)) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });

  const url = new URL(req.url);
  const period = resolvePeriod({ range: url.searchParams.get("range"), week: url.searchParams.get("week") });
  const report = await loadSubmissionsReport(getSupabaseAdmin() as unknown as SubmissionsClient | null, {
    period,
    includeInternal: url.searchParams.get("internal") === "1",
    adminEmail: ADMIN_EMAIL,
  });
  const recorded = await recordContentView({
    adminId: user.id,
    resourceType: "submissions",
    resourceId: `${period.from}/${period.to}`,
    detail: { rows: report.rows.length, via: "csv" },
  });
  if (!recorded) return NextResponse.json({ error: AUDIT_REFUSED }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return new NextResponse(submissionsCsv(report), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${submissionsCsvFilename(report)}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
