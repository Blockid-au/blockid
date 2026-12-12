"use client";

// /admin/leads — G37 D36 leads inbox. Filters (interest, status, source,
// show test rows), one row per lead with name / topic / interest / message /
// consent (express · assumed · none), inline status / notes / follow-up date
// for `leads` rows (tbr_leads + contact unlocks are read-only), a prefilled
// Reply mailto, and the express-consent-only CSV export. Light template; no
// inline scripts (CSP); every fetch error passes through userErrorMessage.

import * as React from "react";
import { Download, Inbox, Mail, Save } from "lucide-react";
import { AdminLayout } from "@/components/admin/admin-layout";
import { readErrorBody, userErrorMessage } from "@/lib/ui/user-error";
import {
  LEAD_INTERESTS,
  LEAD_INTEREST_LABELS,
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  filterInbox,
  replyMailto,
  type InboxConsent,
  type InboxRow,
  type LeadStatus,
} from "@/lib/leads/model";

export interface LeadsInboxClientProps {
  user: { email: string; displayName: string | null };
  initialRows: InboxRow[];
  migrationPending: boolean;
  warnings: string[];
}

const SELECT =
  "h-10 rounded-lg border border-surface-300 bg-white px-2 text-sm text-ink-800 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-navy/30";
const BTN_SECONDARY =
  "inline-flex h-10 items-center gap-1.5 rounded-lg border border-surface-300 bg-white px-3 text-sm font-medium text-ink-700 hover:bg-surface-100 focus:outline-none focus:ring-2 focus:ring-brand-navy/40 disabled:opacity-50";

const CONSENT_CLASS: Record<InboxConsent, string> = {
  express: "bg-green-100 text-green-800",
  assumed: "bg-amber-100 text-amber-800",
  none: "bg-surface-200 text-ink-600",
};
const CONSENT_LABEL: Record<InboxConsent, string> = { express: "Express", assumed: "Assumed", none: "None" };

function fmtDate(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  return new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** ISO → yyyy-mm-dd for <input type="date">. */
function dateInput(iso: string | null): string {
  return iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : "";
}

interface Draft {
  status: LeadStatus;
  notes: string;
  followUp: string;
}

function LeadRowEditor({ row, onSaved }: { row: InboxRow; onSaved: (r: InboxRow) => void }) {
  const [draft, setDraft] = React.useState<Draft>({
    status: row.status ?? "new",
    notes: row.notes ?? "",
    followUp: dateInput(row.followUpAt),
  });
  const [state, setState] = React.useState<{ kind: "idle" | "saving" | "saved" | "error"; msg?: string }>({ kind: "idle" });
  const base = `lead-${row.id}`;

  async function save() {
    setState({ kind: "saving" });
    try {
      const res = await fetch("/api/admin/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id, status: draft.status, notes: draft.notes, follow_up_at: draft.followUp || null }),
      });
      if (res.status === 409) {
        setState({ kind: "error", msg: "Saving needs migration 0480 (not applied yet)." });
        return;
      }
      if (!res.ok) throw await readErrorBody(res);
      onSaved({ ...row, status: draft.status, notes: draft.notes.trim() || null, followUpAt: draft.followUp ? new Date(draft.followUp).toISOString() : null });
      setState({ kind: "saved" });
    } catch (err) {
      setState({ kind: "error", msg: userErrorMessage(err, "Could not save this lead. Please try again.") });
    }
  }

  return (
    <div className="grid gap-2 sm:grid-cols-[10rem_1fr_9rem_auto] sm:items-end" data-testid="lead-editor">
      <div>
        <label htmlFor={`${base}-status`} className="block text-xs font-medium text-ink-700">Status</label>
        <select
          id={`${base}-status`}
          className={`${SELECT} w-full`}
          value={draft.status}
          onChange={(e) => setDraft({ ...draft, status: e.target.value as LeadStatus })}
        >
          {LEAD_STATUSES.map((s) => (
            <option key={s} value={s}>{LEAD_STATUS_LABELS[s]}</option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${base}-notes`} className="block text-xs font-medium text-ink-700">Notes</label>
        <textarea
          id={`${base}-notes`}
          rows={1}
          maxLength={4000}
          className="block min-h-10 w-full rounded-lg border border-surface-300 bg-white px-2 py-2 text-sm text-ink-800 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-navy/30"
          value={draft.notes}
          onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
        />
      </div>
      <div>
        <label htmlFor={`${base}-follow`} className="block text-xs font-medium text-ink-700">Follow up on</label>
        <input
          id={`${base}-follow`}
          type="date"
          className={`${SELECT} w-full`}
          value={draft.followUp}
          onChange={(e) => setDraft({ ...draft, followUp: e.target.value })}
        />
      </div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={save} disabled={state.kind === "saving"} className={BTN_SECONDARY}>
          <Save className="h-4 w-4" aria-hidden="true" /> {state.kind === "saving" ? "Saving…" : "Save"}
        </button>
      </div>
      <p className="sm:col-span-4 text-xs" role="status" aria-live="polite">
        {state.kind === "saved" && <span className="text-green-700">Saved.</span>}
        {state.kind === "error" && <span className="text-red-700">{state.msg}</span>}
      </p>
    </div>
  );
}

export function LeadsInboxClient({ user, initialRows, migrationPending, warnings }: LeadsInboxClientProps) {
  const [rows, setRows] = React.useState<InboxRow[]>(initialRows);
  const [interest, setInterest] = React.useState("");
  const [status, setStatus] = React.useState("");
  const [source, setSource] = React.useState("");
  const [showTest, setShowTest] = React.useState(false);

  const sources = React.useMemo(() => [...new Set(rows.map((r) => r.source).filter(Boolean))].sort(), [rows]);
  const visible = filterInbox(rows, { interest: interest || null, status: status || null, source: source || null, hideTest: !showTest });
  const testCount = rows.filter((r) => r.isTest).length;
  const expressCount = rows.filter((r) => r.consent === "express" && !r.isTest).length;

  const onSaved = React.useCallback((next: InboxRow) => {
    setRows((prev) => prev.map((r) => (r.key === next.key ? next : r)));
  }, []);

  return (
    <AdminLayout user={user}>
      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">Admin</p>
            <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold text-ink-800">
              <Inbox strokeWidth={1.75} className="h-6 w-6 text-brand-600" aria-hidden="true" /> Leads inbox
            </h1>
            <p className="mt-1 text-sm text-ink-600">
              Contact and demo requests, sign-in follow-ups, investor interest and intro requests. Reply by hand — customer
              e-mail automation stays paused.
            </p>
          </div>
          <a href="/api/admin/leads/export" className={BTN_SECONDARY} download>
            <Download className="h-4 w-4" aria-hidden="true" /> Export express consent ({expressCount})
          </a>
        </header>

        {migrationPending && (
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Migration 0480 is not applied yet: the list reads from the stored form data and status, notes and follow-up
            dates cannot be saved.
          </p>
        )}
        {warnings.length > 0 && (
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {warnings.join(" ")}
          </p>
        )}

        <form className="flex flex-wrap items-end gap-3" aria-label="Filter leads" onSubmit={(e) => e.preventDefault()}>
          <div>
            <label htmlFor="leads-filter-interest" className="block text-xs font-medium text-ink-700">Interest</label>
            <select id="leads-filter-interest" className={SELECT} value={interest} onChange={(e) => setInterest(e.target.value)}>
              <option value="">All</option>
              {LEAD_INTERESTS.map((i) => (
                <option key={i} value={i}>{LEAD_INTEREST_LABELS[i]}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="leads-filter-status" className="block text-xs font-medium text-ink-700">Status</label>
            <select id="leads-filter-status" className={SELECT} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>{LEAD_STATUS_LABELS[s]}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="leads-filter-source" className="block text-xs font-medium text-ink-700">Source</label>
            <select id="leads-filter-source" className={SELECT} value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">All</option>
              {sources.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <label className="flex h-10 items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" checked={showTest} onChange={(e) => setShowTest(e.target.checked)} className="h-4 w-4" />
            Show test / QA rows ({testCount})
          </label>
          <p className="ml-auto text-sm text-ink-500" aria-live="polite">{visible.length} shown</p>
        </form>

        {visible.length === 0 ? (
          <p className="rounded-xl border border-surface-200 bg-white p-6 text-sm text-ink-600">No leads match these filters.</p>
        ) : (
          <ul className="space-y-3" aria-label="Leads">
            {visible.map((r) => (
              <li key={r.key} className="rounded-xl border border-surface-200 bg-white p-4" data-testid="lead-row" data-table={r.table}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink-800">
                      {r.name ?? r.email}{" "}
                      {r.name && <span className="font-normal text-ink-600">&lt;{r.email}&gt;</span>}
                    </p>
                    <p className="mt-0.5 text-xs text-ink-500">
                      {fmtDate(r.createdAt)} · {r.source}
                      {r.topic ? ` · ${r.topic}` : ""}
                      {r.interest ? ` · ${LEAD_INTEREST_LABELS[r.interest]}` : ""}
                      {r.isTest ? " · test" : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${CONSENT_CLASS[r.consent]}`}
                      title={r.consentDetail ?? undefined}
                    >
                      Consent: {CONSENT_LABEL[r.consent]}
                      {r.consentDetail ? <span className="sr-only"> ({r.consentDetail})</span> : null}
                    </span>
                    {r.email && (
                      <a href={replyMailto(r)} className={BTN_SECONDARY}>
                        <Mail className="h-4 w-4" aria-hidden="true" /> Reply
                      </a>
                    )}
                  </div>
                </div>
                {r.consentDetail && <p className="mt-1 text-xs text-ink-500">Consent: {r.consentDetail}</p>}
                {r.message && (
                  <p className="mt-2 whitespace-pre-wrap rounded-lg bg-surface-50 p-3 text-sm text-ink-700">{r.message}</p>
                )}
                <div className="mt-3">
                  {r.table === "leads" && r.editable ? (
                    <LeadRowEditor row={r} onSaved={onSaved} />
                  ) : (
                    <p className="text-xs text-ink-500">
                      {r.table === "leads"
                        ? `Status: ${r.status ? LEAD_STATUS_LABELS[r.status] : "New"} (read-only until 0480 is applied)`
                        : r.table === "tbr_leads"
                          ? "Investor interest on a shared report — read-only here; the founder was notified."
                          : "Investor intro request — read-only here."}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </AdminLayout>
  );
}
