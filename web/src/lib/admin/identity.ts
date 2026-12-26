// G42-B — the ONE definition of "this is us, not a customer" for every admin
// report (/admin/submissions, /admin/traffic, both daily e-mails).
//
//   qa        seeded / live-QA / erased accounts (QA_ACCOUNT_EMAIL_PATTERNS,
//             shared with the traction snapshot and the drip suppressor) and
//             addresses on domains reserved for documentation (example.com …)
//   internal  any @blockid.au address, the admin address, and whatever the
//             operator lists in REPORT_INTERNAL_EMAILS (comma separated full
//             addresses or "@domain" entries — kept in the environment because
//             the repository is public)
//
// Events carry no address: a row is internal when it is tagged `qa: true`
// (funnel-core isQaRow, the rule scripts/funnel-report.mjs uses), classified
// `traffic: "internal"` by the G42 beacon, or belongs to an internal account.

import { isExcludedAccountEmail } from "@/lib/traction/snapshot";
import { isQaRow, type FunnelEventRow } from "@/lib/funnel/core";

export type IdentityFlag = "qa" | "internal" | null;

const RESERVED_DOMAIN = /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|net|org)|test|invalid|localhost)$/i;

export function internalAllowList(raw: string | undefined = process.env.REPORT_INTERNAL_EMAILS): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.includes("@"));
}

export function flagForEmail(
  email: string | null | undefined,
  adminEmail?: string | null,
  extra: readonly string[] = internalAllowList(),
): IdentityFlag {
  if (typeof email !== "string" || !email.trim()) return null;
  const e = email.trim().toLowerCase();
  if (/^qa-/i.test(e) || isExcludedAccountEmail(e) || RESERVED_DOMAIN.test(e)) return "qa";
  if (/@blockid\.au$/i.test(e) || (adminEmail && e === adminEmail.trim().toLowerCase())) return "internal";
  if (extra.some((x) => (x.startsWith("@") ? e.endsWith(x) : e === x))) return "internal";
  return null;
}

/** An analytics_events row produced by QA, a BlockID tool or a team account. */
export function isInternalEvent(
  row: Pick<FunnelEventRow, "event_name" | "params" | "user_id">,
  isInternalUser: (userId: string) => boolean = () => false,
): boolean {
  if (isQaRow(row)) return true;
  if (row.params?.traffic === "internal") return true;
  return Boolean(row.user_id && isInternalUser(row.user_id));
}
