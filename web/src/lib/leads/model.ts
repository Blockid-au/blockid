// G37 D36 — the leads follow-up model, shared by /api/lead, the admin inbox
// (/admin/leads + /api/admin/leads) and the CSV export. Isomorphic: no
// server-only imports, so the client inbox renders the same labels.

import {
  FOLLOW_UP_INTERESTS,
  FOLLOW_UP_INTEREST_LABELS,
  normaliseInterest,
  type FollowUpInterest,
} from "@/lib/email/marketing-consent-copy";

export { FOLLOW_UP_INTERESTS as LEAD_INTERESTS, FOLLOW_UP_INTEREST_LABELS as LEAD_INTEREST_LABELS, normaliseInterest };
export type LeadInterest = FollowUpInterest;

/** Mirrors the leads_status_check CHECK in 0480. */
export const LEAD_STATUSES = ["new", "contacted", "demo_booked", "qualified", "won", "lost", "spam"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_STATUS_LABELS: Readonly<Record<LeadStatus, string>> = {
  new: "New",
  contacted: "Contacted",
  demo_booked: "Demo booked",
  qualified: "Qualified",
  won: "Won",
  lost: "Lost",
  spam: "Spam",
};

export function normaliseStatus(raw: unknown): LeadStatus | null {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (LEAD_STATUSES as readonly string[]).includes(v) ? (v as LeadStatus) : null;
}

/** Contact-form topic → the interest it implies (default for the form + the 0480 backfill). */
export function interestFromTopic(topic: string | null | undefined): LeadInterest {
  switch ((topic ?? "").trim().toLowerCase()) {
    case "demo":
    case "pilot":
      return "demo";
    case "sales":
      return "report";
    case "partnership":
      return "partnership";
    case "press":
      return "content";
    default:
      return "other";
  }
}

/**
 * Interest picked on the form → the routing topic for the admin alert. A
 * topic that only the URL can set (support / legal / press / general) is kept
 * when the interest does not name a more specific one.
 */
export function topicForInterest(interest: LeadInterest, urlTopic: string): string {
  switch (interest) {
    case "demo":
      return "demo";
    case "report":
      return "sales";
    case "partnership":
      return "partnership";
    case "content":
      return urlTopic === "press" ? "press" : "general";
    default:
      return ["support", "legal", "press", "general"].includes(urlTopic) ? urlTopic : "general";
  }
}

// QA / test traffic seen in production `leads` (12/12/2026): sources `qa`,
// `test`, `api-test`, QA-suite addresses, and an SQLi probe. Hidden by default
// in the inbox, never re-labelled in the DB.
const TEST_SOURCE_RE = /(^|[-_\s])(qa|test|tests|testing|e2e|smoke|probe|api-test)([-_\s]|$)/i;
const TEST_EMAIL_RE = /(^|[.+_-])(qa|test|e2e|smoke)([.+_-]|\d|@)|@(example\.(com|org|net)|test\.(com|local)|mailinator\.com)$/i;
const PROBE_RE = /('|--|;|\/\*|\bunion\b\s+\bselect\b|\bor\b\s+1\s*=\s*1|<script)/i;

export function isTestLead(row: { source?: string | null; email?: string | null }): boolean {
  const source = row.source ?? "";
  const email = row.email ?? "";
  if (TEST_SOURCE_RE.test(source) || PROBE_RE.test(source)) return true;
  if (TEST_EMAIL_RE.test(email) || PROBE_RE.test(email)) return true;
  return false;
}

/** Where an inbox row came from — only `leads` rows are editable. */
export type LeadTable = "leads" | "tbr_leads" | "contact_unlock_requests";

export type InboxConsent = "express" | "assumed" | "none";

export interface InboxRow {
  /** `<table>:<id>` — unique across the three tables. */
  key: string;
  table: LeadTable;
  id: string;
  email: string;
  name: string | null;
  source: string;
  topic: string | null;
  interest: LeadInterest | null;
  message: string | null;
  status: LeadStatus | null;
  notes: string | null;
  followUpAt: string | null;
  createdAt: string;
  consent: InboxConsent;
  /** Method + version of an express consent, when known (e.g. "contact_form · 2026-12-12.v2"). */
  consentDetail: string | null;
  isTest: boolean;
  editable: boolean;
}

export interface InboxFilters {
  interest?: string | null;
  status?: string | null;
  source?: string | null;
  /** Default true — QA / test rows are hidden unless asked for. */
  hideTest?: boolean;
}

export function filterInbox(rows: InboxRow[], f: InboxFilters): InboxRow[] {
  const hideTest = f.hideTest ?? true;
  return rows.filter((r) => {
    if (hideTest && r.isTest) return false;
    if (f.interest && r.interest !== f.interest) return false;
    if (f.status && (r.status ?? "") !== f.status) return false;
    if (f.source && r.source !== f.source) return false;
    return true;
  });
}

function csvCell(v: string | null | undefined): string {
  let s = v ?? "";
  // CSV/formula injection guard — a cell starting with = + - @ (or a tab / CR)
  // is prefixed so a spreadsheet never evaluates it.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const EXPORT_COLUMNS = ["email", "name", "interest", "topic", "source", "consent", "consent_detail", "created_at"] as const;

/**
 * CSV of EXPRESS-consent contacts only (Spam Act 2003: assumed consent from
 * before the 25/09/2026 cut-over is not an exportable marketing list). Test
 * rows never export. One line per address (the newest row wins).
 */
export function expressConsentCsv(rows: InboxRow[]): string {
  const seen = new Set<string>();
  const lines: string[] = [EXPORT_COLUMNS.join(",")];
  const sorted = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const r of sorted) {
    if (r.consent !== "express" || r.isTest) continue;
    const e = r.email.trim().toLowerCase();
    if (!e || seen.has(e)) continue;
    seen.add(e);
    lines.push(
      [e, r.name, r.interest, r.topic, r.source, r.consent, r.consentDetail, r.createdAt].map(csvCell).join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}

/** Prefilled "Reply" mailto for one inbox row. */
export function replyMailto(row: Pick<InboxRow, "email" | "name" | "interest" | "topic" | "message">): string {
  const first = (row.name ?? "").trim().split(/\s+/)[0] || "there";
  const about =
    row.interest === "demo"
      ? "your BlockID demo request"
      : row.interest
        ? `your note about ${FOLLOW_UP_INTEREST_LABELS[row.interest].toLowerCase()}`
        : "your message to BlockID";
  const subject = `Re: ${about}`;
  const quoted = (row.message ?? "").trim().slice(0, 600);
  const body = [
    `Hi ${first},`,
    "",
    `Thanks for getting in touch about ${about.replace(/^your /, "")}.`,
    row.interest === "demo"
      ? "Would any of these times suit a 20-minute call (Sydney time)? [add 2–3 slots]"
      : "[your reply]",
    "",
    "Kind regards,",
    "BlockID",
    ...(quoted ? ["", "> " + quoted.replace(/\n/g, "\n> ")] : []),
  ].join("\n");
  return `mailto:${row.email.trim()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
