// The account data export (APP 12; Privacy clause 8). One JSON file with the
// rows that belong to the signed-in account.
//
// Keyed by account id ONLY. A password sign-up does not prove the address is
// the person's, so rows that merely carry the same e-mail (a guest's
// submission before sign-up) are not handed over here; the file says how to
// ask for them. Columns are listed one by one: no hashes, tokens, access
// links or Stripe ids.

import "server-only";
import { isMissingTable } from "@/lib/analytics/identity";

export interface ExportDataset {
  key: string;
  table: string;
  columns: string;
  /** Column holding the account id. */
  by: "id" | "user_id";
  /** Newest first on this column. */
  order: string;
  only?: { column: string; value: string };
}

export const EXPORT_DATASETS: readonly ExportDataset[] = Object.freeze([
  { key: "account", table: "app_users", by: "id", order: "created_at", columns: "id, email, display_name, created_at, last_login_at, plan, account_type, startup_name, startup_stage, industry, startup_goals, investor_firm, investor_url, jurisdiction" },
  { key: "projects", table: "projects", by: "user_id", order: "created_at", columns: "id, name, description, industry, stage, github_url, abn, created_at, updated_at, archived_at" },
  { key: "analyses", table: "analyses", by: "user_id", order: "created_at", columns: "id, created_at, input_kind, input_text, input_url, input_filename, stage_label, svi_total, svi" },
  { key: "report_orders_as_guest", table: "guest_analyses", by: "user_id", order: "created_at", columns: "id, created_at, email, input_type, input_filename, status, paid_amount_aud_cents, delivered_at" },
  { key: "funding_reports", table: "funding_reports", by: "user_id", order: "created_at", columns: "id, created_at, status, intake" },
  { key: "submissions", table: "intake_records", by: "user_id", order: "created_at", columns: "id, created_at, surface, input_kind, outcome, reason, email, content, analysis_id, guest_analysis_id" },
  { key: "recognised_browsers", table: "customer_identities", by: "user_id", order: "last_seen_at", columns: "visitor_id, email, first_seen_at, last_seen_at" },
  { key: "visits", table: "analytics_events", by: "user_id", order: "ts", columns: "ts, event_name, params", only: { column: "source", value: "web" } },
]);

export const EXPORT_MAX_ROWS = 5_000;
const PAGE = 1_000;

export interface ExportDb {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface ExportedDataset {
  rows: unknown[];
  /** `unavailable` = could not be read this time; `not_enabled` = we do not store this yet. */
  status: "ok" | "truncated" | "not_enabled" | "unavailable";
}

export interface AccountExport {
  exported_at: string;
  about: string;
  data: Record<string, ExportedDataset>;
}

async function readDataset(db: ExportDb, set: ExportDataset, userId: string): Promise<ExportedDataset> {
  const rows: unknown[] = [];
  while (rows.length < EXPORT_MAX_ROWS) {
    let q = db.from(set.table).select(set.columns).eq(set.by, userId);
    if (set.only) q = q.eq(set.only.column, set.only.value);
    const { data, error } = await q.order(set.order, { ascending: false }).range(rows.length, rows.length + PAGE - 1);
    if (error) {
      if (isMissingTable(error)) return { rows: [], status: "not_enabled" };
      console.warn(`[account-export] ${set.table} not read: ${error.code ?? "unknown"}`);
      return { rows, status: "unavailable" };
    }
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return { rows, status: "ok" };
  }
  return { rows, status: "truncated" };
}

export async function buildAccountExport(db: ExportDb, userId: string, now: Date = new Date()): Promise<AccountExport> {
  const data: Record<string, ExportedDataset> = {};
  for (const set of EXPORT_DATASETS) data[set.key] = await readDataset(db, set, userId);
  return {
    exported_at: now.toISOString(),
    about:
      `Data BlockID.au holds against your account, newest first, up to ${EXPORT_MAX_ROWS} rows per section. ` +
      "For uploaded files, finished reports, or anything you sent before you had an account, write to privacy@blockid.au — we answer within 30 days.",
    data,
  };
}
