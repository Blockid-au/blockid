// G42-B (§ 5): every time an admin opens what customers submitted, one
// audit_events row is written BEFORE anything is shown. false = it could not be
// recorded, and the caller must withhold the content.

import { appendAudit } from "@/lib/audit";

export const AUDIT_REFUSED = "The view could not be recorded in the audit log, so the submitted content stays hidden.";

export async function recordContentView(opts: { adminId: string; resourceType: "customer" | "submissions"; resourceId: string; detail: Record<string, unknown> }): Promise<boolean> {
  try {
    await appendAudit({
      user_id: opts.adminId,
      actor: "admin",
      action: opts.resourceType === "customer" ? "customer.content.viewed" : "submissions.content.viewed",
      resource_type: opts.resourceType,
      resource_id: opts.resourceId,
      detail: opts.detail,
    });
    return true;
  } catch (e) {
    console.error("[admin/content-audit] write failed, content withheld:", e instanceof Error ? e.message : String(e));
    return false;
  }
}
