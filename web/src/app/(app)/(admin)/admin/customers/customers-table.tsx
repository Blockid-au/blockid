"use client";

import * as React from "react";
import Link from "next/link";
import { STATUS_LABEL, type CustomerRow, type CustomerStatus } from "@/lib/admin/customers/labels";
import { useHydrated } from "@/lib/use-hydrated";

const PAGE = 100;
const DAY_MS = 86_400_000;
const FIELD = "h-10 rounded-lg border border-surface-300 bg-white px-2 text-sm text-ink-800 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-navy/30 disabled:bg-surface-100";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" });

export interface CustomerFilters {
  text: string;
  status: CustomerStatus | "all";
  seen: "all" | "1" | "7" | "30";
  did: "all" | "submitted" | "paid" | "not_submitted";
}

export function filterCustomers(rows: readonly CustomerRow[], f: CustomerFilters, now: number): CustomerRow[] {
  const q = f.text.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!q || [r.email, r.source, r.plan, r.country, r.key].some((v) => v?.toLowerCase().includes(q))) &&
      (f.status === "all" || r.status === f.status) &&
      (f.seen === "all" || now - Date.parse(r.lastSeen) <= Number(f.seen) * DAY_MS) &&
      (f.did === "all" || (f.did === "paid" ? r.payments > 0 : f.did === "submitted" ? r.submissions > 0 : r.submissions === 0)),
  );
}

export function CustomersTable({ rows, now }: { rows: CustomerRow[]; now: string }) {
  const ready = useHydrated();
  const [f, setF] = React.useState<CustomerFilters>({ text: "", status: "all", seen: "all", did: "all" });
  const [limit, setLimit] = React.useState(PAGE);
  const shown = filterCustomers(rows, f, Date.parse(now));
  const set = <K extends keyof CustomerFilters>(k: K, v: CustomerFilters[K]) => {
    setF((p) => ({ ...p, [k]: v }));
    setLimit(PAGE);
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3" role="search">
        <label className="text-xs font-medium text-ink-700">
          <span className="block">Search</span>
          <input type="search" value={f.text} disabled={!ready} onChange={(e) => set("text", e.target.value)} placeholder="Address, source or plan" autoComplete="off" className={`${FIELD} w-64`} />
        </label>
        <label className="text-xs font-medium text-ink-700">
          <span className="block">Visits</span>
          <select value={f.status} disabled={!ready} onChange={(e) => set("status", e.target.value as CustomerFilters["status"])} className={FIELD}>
            <option value="all">All</option>
            {(Object.keys(STATUS_LABEL) as CustomerStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium text-ink-700">
          <span className="block">Last seen</span>
          <select value={f.seen} disabled={!ready} onChange={(e) => set("seen", e.target.value as CustomerFilters["seen"])} className={FIELD}>
            <option value="all">Any time</option>
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
        </label>
        <label className="text-xs font-medium text-ink-700">
          <span className="block">Did</span>
          <select value={f.did} disabled={!ready} onChange={(e) => set("did", e.target.value as CustomerFilters["did"])} className={FIELD}>
            <option value="all">Anything</option>
            <option value="submitted">Submitted something</option>
            <option value="not_submitted">Submitted nothing</option>
            <option value="paid">Paid</option>
          </select>
        </label>
        <p className="pb-2 text-sm text-ink-600" aria-live="polite" data-testid="customers-count">{shown.length} of {rows.length} customers</p>
      </div>
      <div className="overflow-x-auto rounded-xl border border-surface-300 bg-white">
        <table className="min-w-full text-left text-sm">
          <caption className="sr-only">Customers, last seen first</caption>
          <thead className="bg-surface-100 text-xs text-ink-600">
            <tr>
              {["Customer", "Visits", "Active days", "First seen", "Last seen", "Source", "Submissions", "Paid"].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-200">
            {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-ink-600">{rows.length ? "No customer matches these filters." : "No customers yet."}</td></tr>}
            {shown.slice(0, limit).map((r) => (
              <tr key={r.key} data-testid="customer-row">
                <td className="px-3 py-2">
                  <Link href={`/admin/customers/${r.key}`} prefetch={false} className="break-all font-medium text-brand-700 underline-offset-2 hover:underline">{r.email ?? `Visitor ${r.key.slice(0, 8)}`}</Link>
                  <p className="text-xs text-ink-600">{r.account ? `Account, ${r.plan ?? "free"} plan` : r.email ? "No account" : "Cookie only"}{r.country ? `, ${r.country}` : ""}</p>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-ink-700">{STATUS_LABEL[r.status]}</td>
                <td className="px-3 py-2 tabular-nums text-ink-700">{r.activeDays}</td>
                <td className="whitespace-nowrap px-3 py-2 text-ink-700">{day(r.firstSeen)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-ink-700">{day(r.lastSeen)}</td>
                <td className="px-3 py-2 text-ink-700">{r.source ?? "Not recorded"}</td>
                <td className="px-3 py-2 tabular-nums text-ink-700">{r.submissions}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-700">{r.payments ? `A$${(r.paidCents / 100).toFixed(2)}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length > limit && (
        <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="h-10 rounded-lg border border-surface-300 bg-white px-3 text-sm font-medium text-ink-700 hover:bg-surface-100">
          Show {Math.min(PAGE, shown.length - limit)} more
        </button>
      )}
    </div>
  );
}
