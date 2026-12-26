// G42-B — readers for /admin/customers. Every source is read completely or
// reported as missing; accounts, analyses, orders and sign-ins come from the
// tables that already existed, so customers from before tracking appear too.

import { appendAudit } from "@/lib/audit";
import { loadSales } from "@/lib/admin/traffic/load";
import { errText, ok, readAll, type AdminDb, type Read } from "@/lib/admin/traffic/query";
import {
  buildCustomers,
  type AnalysisRow,
  type ContentRef,
  type CustomerBook,
  type EventRow,
  type IdentityRow,
  type IntakeRow,
  type LeadRow,
  type SessionRow,
  type TimelineEntry,
} from "./build";

const EVENT_COLUMNS = [
  "id",
  "ts",
  "event_name",
  "source",
  "user_id",
  ...["visitor_id", "traffic", "qa", "path", "ref_host", "utm_source", "utm_medium", "utm_campaign", "device", "country", "seconds", "surface", "input_kind", "outcome", "reason"].map((k) => `${k}:params->>${k}`),
].join(", ");

export type SourceState = "ok" | "not_enabled" | "unavailable";
export interface SourceNote {
  source: string;
  state: SourceState;
  error?: string;
}

export interface CustomersReport {
  generatedAt: string;
  /** Unavailable only when accounts or sales cannot be read at all. */
  book: Read<CustomerBook>;
  /** Page-view tracking: null = no web event has arrived yet. */
  trackingStarted: boolean;
  notes: SourceNote[];
}

export async function loadCustomers(db: AdminDb | null, opts: { adminEmail?: string | null; now?: Date }): Promise<CustomersReport> {
  const now = opts.now ?? new Date();
  const adminEmail = opts.adminEmail ?? null;
  const generatedAt = now.toISOString();
  if (!db) return { generatedAt, book: { state: "unavailable", error: "the database is not configured" }, trackingStarted: false, notes: [] };

  const table = <T,>(name: string, cols: string, time: string, narrow: (q: ReturnType<AdminDb["from"]>) => ReturnType<AdminDb["from"]> = (q) => q, tie = "id") =>
    readAll<T>((c) => narrow(db.from(name).select(cols, c)).order(time, { ascending: true }).order(tie, { ascending: true }));

  const [{ sales }, events, identities, intakes, analyses, grants, sessions, leads] = await Promise.all([
    loadSales(db, adminEmail),
    table<EventRow>("analytics_events", EVENT_COLUMNS, "ts", (q) => q.or("user_id.not.is.null,params->>visitor_id.not.is.null")),
    table<IdentityRow>("customer_identities", "id, visitor_id, user_id, email, first_seen_at, last_seen_at, created_at", "created_at"),
    table<IntakeRow>("intake_records", "id, created_at, surface, input_kind, outcome, reason, visitor_id, user_id, email, analysis_id, guest_analysis_id, traffic", "created_at"),
    table<AnalysisRow>("analyses", "id, created_at, user_id, input_kind, full_report_status, full_report_email, summary_email", "created_at"),
    table<{ analysis_id: string | null; email: string | null }>("free_report_grants", "id, analysis_id, email", "submitted_at"),
    // `token` is the key of this table and is deliberately not selected.
    table<SessionRow>("sessions", "user_id, created_at, last_used_at", "created_at", undefined, "user_id"),
    table<LeadRow>("leads", "id, created_at, email, source", "created_at"),
  ]);

  const notes: SourceNote[] = [];
  const use = <T,>(source: string, r: Read<T[]>): T[] => {
    if (r.state === "ok") return r.value;
    notes.push(r.state === "unavailable" ? { source, state: r.state, error: r.error } : { source, state: r.state });
    return [];
  };
  const input = {
    events: use("Page views and actions", events),
    identities: use("Recognised visitors (consented cookie)", identities),
    intakes: use("Stored form submissions", intakes),
    analyses: use("Analyses", analyses),
    sessions: use("Sign-ins", sessions),
    leads: use("Contact forms", leads),
    grantEmails: new Map(use("Free report addresses", grants).flatMap((g) => (g.analysis_id && g.email ? [[g.analysis_id, g.email] as const] : []))),
  };
  if (sales.state !== "ok") return { generatedAt, book: sales, trackingStarted: false, notes };
  return {
    generatedAt,
    book: ok(buildCustomers({ ...input, ...sales.value }, { adminEmail, now })),
    trackingStarted: input.events.some((e) => e.source === "web"),
    notes,
  };
}

// ─── Submitted content ──────────────────────────────────────────────────────

export interface SubmittedContent {
  /** Label → plain text. Untrusted: render as text only, never as HTML or a link. */
  fields: { label: string; text: string }[];
}

const CONTENT_COLUMNS: Record<ContentRef["table"], string> = {
  analyses: "id, input_url, input_filename, input_text",
  guest_analyses: "id, input_value, input_filename",
  intake_records: "id, content",
  leads: "id, payload",
};
const FIELD_LABEL: Record<string, string> = { input_url: "Website", input_filename: "File", input_text: "Text", input_value: "Submitted" };
/** Per field on screen; intake content is stored up to 64 KB. */
export const CONTENT_MAX_CHARS = 20_000;
export const CONTENT_MAX_ENTRIES = 200;

function asText(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
  return s.length > CONTENT_MAX_CHARS ? `${s.slice(0, CONTENT_MAX_CHARS)}\n… (${s.length - CONTENT_MAX_CHARS} more characters stored)` : s;
}

export function contentFields(row: Record<string, unknown>): SubmittedContent {
  const fields: SubmittedContent["fields"] = [];
  for (const [k, v] of Object.entries(row)) {
    if (k === "id") continue;
    if ((k === "content" || k === "payload") && v && typeof v === "object" && !Array.isArray(v)) {
      for (const [ck, cv] of Object.entries(v)) {
        const text = asText(cv);
        if (text) fields.push({ label: ck.replace(/_/g, " "), text });
      }
      continue;
    }
    const text = asText(v);
    if (text) fields.push({ label: FIELD_LABEL[k] ?? k, text });
  }
  return { fields };
}

export const contentKey = (r: ContentRef) => `${r.table}:${r.id}`;

export type ContentResult = { state: "ok"; byRef: Map<string, SubmittedContent>; errors: string[]; truncated: boolean } | { state: "refused"; error: string };

/**
 * Read what a customer submitted. The audit row is written FIRST: if it cannot
 * be written, nothing is read or shown.
 */
export async function openCustomerContent(
  db: AdminDb,
  opts: { admin: { id: string }; customerKey: string; timeline: readonly TimelineEntry[] },
): Promise<ContentResult> {
  const all = opts.timeline.flatMap((t) => (t.content ? [t.content] : []));
  const refs = all.slice(0, CONTENT_MAX_ENTRIES);
  try {
    await appendAudit({
      user_id: opts.admin.id,
      actor: "admin",
      action: "customer.content.viewed",
      resource_type: "customer",
      resource_id: opts.customerKey,
      detail: { items: refs.map(contentKey) },
    });
  } catch (e) {
    console.error("[admin/customers] audit write failed — content withheld:", errText(e));
    return { state: "refused", error: "The view could not be recorded in the audit log, so the submitted content stays hidden." };
  }
  const byRef = new Map<string, SubmittedContent>();
  const errors: string[] = [];
  await Promise.all(
    (Object.keys(CONTENT_COLUMNS) as ContentRef["table"][]).map(async (table) => {
      const ids = refs.filter((r) => r.table === table).map((r) => r.id);
      for (let i = 0; i < ids.length; i += 50) {
        try {
          const { data, error } = await db.from(table).select(CONTENT_COLUMNS[table]).in("id", ids.slice(i, i + 50));
          if (error) errors.push(`${table}: ${errText(error)}`);
          else for (const row of (Array.isArray(data) ? data : []) as Record<string, unknown>[]) byRef.set(contentKey({ table, id: String(row.id) }), contentFields(row));
        } catch (e) {
          errors.push(`${table}: ${errText(e)}`);
        }
      }
    }),
  );
  return { state: "ok", byRef, errors, truncated: all.length > refs.length };
}
