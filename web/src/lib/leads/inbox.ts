// G37 D36 — the admin leads inbox loader: one list over
//   leads                    (contact / demo form, sign-in follow-up, CTAs) — editable
//   tbr_leads                (investor interest on a shared report)        — read-only
//   contact_unlock_requests  (verified investor asked for a founder intro) — read-only
// each with its consent class (express / assumed / none). Fail-soft per
// table; works before 0480 (status / notes / follow-up read from nothing,
// name / topic / interest / consent read from payload) and says so.

import "server-only";
import { classifyCommercialConsent, commercialConsentFacts, type CommercialConsentFacts } from "@/lib/email-sends";
import { isMissingColumnError } from "./store";
import { isPendingConsentMethod } from "./contact-consent-token";
import {
  isTestLead,
  normaliseInterest,
  normaliseStatus,
  type InboxConsent,
  type InboxRow,
} from "./model";

/** Loose client: the query builder chain the loader uses (service-role admin client). */
interface Query extends PromiseLike<{ data: unknown; error: unknown }> {
  select: (cols: string) => Query;
  order: (col: string, opts: { ascending: boolean }) => Query;
  limit: (n: number) => Query;
  in: (col: string, vals: string[]) => Query;
}
export interface InboxClient {
  from: (table: string) => Query;
}

export const LEADS_FULL_COLUMNS =
  "id, email, source, payload, created_at, status, notes, topic, interest, name, follow_up_at, consent_at, consent_method";
export const LEADS_BASE_COLUMNS = "id, email, source, payload, created_at";
export const INBOX_LIMIT = 500;

export interface InboxResult {
  rows: InboxRow[];
  /** 0480 not applied: statuses / notes / follow-up dates cannot be saved yet. */
  migrationPending: boolean;
  /** Tables that could not be read (shown as a warning, never a crash). */
  warnings: string[];
}

type LeadRecord = {
  id: string;
  email: string | null;
  source: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
  status?: string | null;
  notes?: string | null;
  topic?: string | null;
  interest?: string | null;
  name?: string | null;
  follow_up_at?: string | null;
  consent_at?: string | null;
  consent_method?: string | null;
};

function str(v: unknown, max = 4000): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function consentFor(
  email: string,
  facts: Map<string, CommercialConsentFacts>,
  rowExpress: { at: string | null; detail: string | null; pending?: boolean },
): { consent: InboxConsent; detail: string | null } {
  const f = facts.get(email.trim().toLowerCase()) ?? {};
  const expressAt = rowExpress.at ?? f.expressConsentAt ?? null;
  const consent = classifyCommercialConsent({ ...f, expressConsentAt: expressAt });
  let detail: string | null = null;
  if (consent === "express") {
    detail = rowExpress.at
      ? rowExpress.detail
      : [f.expressMethod, f.expressVersion].filter(Boolean).join(" · ") || "email preferences";
  } else if (consent === "assumed") {
    detail = "account before 25/09/2026 (inferred)";
  } else if (f.optedOut) {
    detail = "unsubscribed / suppressed";
  } else if (rowExpress.pending) {
    detail = "requested — awaiting e-mail confirmation";
  }
  return { consent, detail };
}

export async function loadInbox(sb: InboxClient | null): Promise<InboxResult> {
  const warnings: string[] = [];
  if (!sb) return { rows: [], migrationPending: false, warnings: ["Database not configured."] };

  // ── leads (with or without 0480) ─────────────────────────────────────────
  let migrationPending = false;
  let leadRows: LeadRecord[] = [];
  const full = await sb.from("leads").select(LEADS_FULL_COLUMNS).order("created_at", { ascending: false }).limit(INBOX_LIMIT);
  if (full.error && isMissingColumnError(full.error)) {
    migrationPending = true;
    const base = await sb.from("leads").select(LEADS_BASE_COLUMNS).order("created_at", { ascending: false }).limit(INBOX_LIMIT);
    if (base.error) warnings.push("leads could not be read.");
    else leadRows = (base.data ?? []) as LeadRecord[];
  } else if (full.error) {
    warnings.push("leads could not be read.");
  } else {
    leadRows = (full.data ?? []) as LeadRecord[];
  }

  // ── tbr_leads (investor interest on a shared report) ─────────────────────
  type TbrRecord = {
    id: number | string;
    investor_name: string | null;
    investor_email: string;
    investor_firm: string | null;
    investor_role: string | null;
    interest_level: string | null;
    message: string | null;
    created_at: string;
  };
  let tbrRows: TbrRecord[] = [];
  const tbr = await sb
    .from("tbr_leads")
    .select("id, investor_name, investor_email, investor_firm, investor_role, interest_level, message, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (tbr.error) warnings.push("tbr_leads could not be read.");
  else tbrRows = (tbr.data ?? []) as TbrRecord[];

  // ── contact_unlock_requests (investor → founder intro) ───────────────────
  type UnlockRecord = {
    id: string;
    investor_id: string;
    founder_email: string;
    ticker: string | null;
    slug: string | null;
    message: string | null;
    created_at: string;
  };
  let unlockRows: UnlockRecord[] = [];
  const unlock = await sb
    .from("contact_unlock_requests")
    .select("id, investor_id, founder_email, ticker, slug, message, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (unlock.error) warnings.push("contact_unlock_requests could not be read.");
  else unlockRows = (unlock.data ?? []) as UnlockRecord[];

  const investorEmails = new Map<string, { email: string; name: string | null }>();
  const investorIds = [...new Set(unlockRows.map((u) => u.investor_id).filter(Boolean))];
  if (investorIds.length > 0) {
    const users = await sb.from("app_users").select("id, email, display_name").in("id", investorIds);
    if (!users.error) {
      for (const u of (users.data ?? []) as Array<{ id: string; email: string; display_name: string | null }>) {
        investorEmails.set(u.id, { email: u.email, name: u.display_name });
      }
    }
  }

  // ── consent facts, one batch over every address ──────────────────────────
  const allEmails = [
    ...leadRows.map((r) => r.email ?? ""),
    ...tbrRows.map((r) => r.investor_email),
    ...[...investorEmails.values()].map((v) => v.email),
  ].filter(Boolean);
  const facts = await commercialConsentFacts(allEmails);

  const rows: InboxRow[] = [];

  for (const r of leadRows) {
    const p = r.payload ?? {};
    const email = (r.email ?? "").trim();
    // G37 F2-1 — a contact-form tick is double opt-in: `contact_form_pending`
    // (column or payload) is never express, whatever else the row says.
    const pending = isPendingConsentMethod(r.consent_method) || isPendingConsentMethod(p.consent_method);
    const rowConsentAt = pending
      ? null
      : (r.consent_at ?? (p.consent === true && typeof p.consent_version === "string" ? r.created_at : null));
    const rowConsentDetail =
      [r.consent_method ?? str(p.consent_method, 40), str(p.consent_version, 40)].filter(Boolean).join(" · ") || null;
    const c = consentFor(email, facts, { at: rowConsentAt, detail: rowConsentDetail, pending });
    rows.push({
      key: `leads:${r.id}`,
      table: "leads",
      id: String(r.id),
      email,
      name: r.name ?? str(p.name, 120),
      source: r.source ?? "",
      topic: r.topic ?? str(p.topic, 32),
      interest: normaliseInterest(r.interest ?? p.interest),
      message: str(p.message),
      status: normaliseStatus(r.status) ?? "new",
      notes: r.notes ?? null,
      followUpAt: r.follow_up_at ?? null,
      createdAt: r.created_at,
      consent: c.consent,
      consentDetail: c.detail,
      isTest: isTestLead({ source: r.source, email }),
      editable: !migrationPending,
    });
  }

  for (const r of tbrRows) {
    const c = consentFor(r.investor_email, facts, { at: null, detail: null });
    const who = [r.investor_role, r.investor_firm].filter(Boolean).join(", ");
    rows.push({
      key: `tbr_leads:${r.id}`,
      table: "tbr_leads",
      id: String(r.id),
      email: r.investor_email,
      name: r.investor_name ? (who ? `${r.investor_name} (${who})` : r.investor_name) : who || null,
      source: "tbr_lead",
      topic: r.interest_level ? `investor · ${r.interest_level}` : "investor",
      interest: null,
      message: r.message,
      status: null,
      notes: null,
      followUpAt: null,
      createdAt: r.created_at,
      consent: c.consent,
      consentDetail: c.detail,
      isTest: isTestLead({ source: "tbr_lead", email: r.investor_email }),
      editable: false,
    });
  }

  for (const r of unlockRows) {
    const inv = investorEmails.get(r.investor_id);
    const email = inv?.email ?? "";
    const c = email ? consentFor(email, facts, { at: null, detail: null }) : { consent: "none" as const, detail: null };
    rows.push({
      key: `contact_unlock_requests:${r.id}`,
      table: "contact_unlock_requests",
      id: String(r.id),
      email,
      name: inv?.name ?? null,
      source: "contact_unlock",
      topic: `intro → ${r.ticker ?? r.slug ?? r.founder_email}`,
      interest: null,
      message: r.message,
      status: null,
      notes: null,
      followUpAt: null,
      createdAt: r.created_at,
      consent: c.consent,
      consentDetail: c.detail,
      isTest: isTestLead({ source: "contact_unlock", email }),
      editable: false,
    });
  }

  rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { rows, migrationPending, warnings };
}
