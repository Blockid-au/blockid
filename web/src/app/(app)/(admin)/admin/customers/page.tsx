// /admin/customers — G42-B: everyone we can recognise, new and returning.
// Admin only (same gate as /admin/submissions). Search and filters run in the
// browser, so an address typed into the search never reaches a URL or a log.

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminLayout } from "@/components/admin/admin-layout";
import { ADMIN_EMAIL, getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/reseller/require-admin";
import { getSupabaseAdmin } from "@/lib/supabase";
import { ANON_KEY, type CustomerRow } from "@/lib/admin/customers/build";
import { loadCustomers } from "@/lib/admin/customers/load";
import type { AdminDb } from "@/lib/admin/traffic/query";
import { n } from "@/lib/admin/traffic/format";
import { CustomersTable } from "./customers-table";
import { SourceNotes } from "./source-notes";

export const metadata: Metadata = { title: "Customers — BlockID Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function AdminCustomersPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/admin/customers");
  if (!isAdmin(user)) redirect("/admin");

  const report = await loadCustomers(getSupabaseAdmin() as unknown as AdminDb | null, { adminEmail: ADMIN_EMAIL });
  const book = report.book.state === "ok" ? report.book.value : null;
  // The timelines stay on the server; the table needs only the summary.
  const rows: CustomerRow[] = book
    ? book.customers.map((c) => ({
        key: c.key, email: c.email, account: c.account, plan: c.plan, status: c.status, activeDays: c.activeDays, firstSeen: c.firstSeen, lastSeen: c.lastSeen,
        source: c.source, country: c.country, submissions: c.submissions, pageViews: c.pageViews, payments: c.payments, paidCents: c.paidCents,
      }))
    : [];
  return (
    <AdminLayout user={{ email: user.email, displayName: user.displayName ?? null }}>
      <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
        <header>
          <h1 className="text-2xl font-semibold text-ink-800">Customers</h1>
          <p className="mt-1 max-w-3xl text-sm text-ink-600">
            Everyone we can recognise: an account, an address given for a report, or a visitor who accepted the analytics cookie. Visitors who did neither are counted on the <Link href="/admin/traffic" className="text-brand-700 underline">traffic page</Link> per day and cannot be shown as coming back.
          </p>
        </header>
        <SourceNotes notes={report.notes} trackingStarted={report.trackingStarted} />
        {book ? (
          <>
            <CustomersTable rows={rows} now={report.generatedAt} />
            <p className="text-sm text-ink-600">
              {n(book.hiddenInternal)} team and test accounts are hidden.
              {book.sharedBrowsers > 0 && ` ${n(book.sharedBrowsers)} browsers were used by more than one person and are listed separately.`}
              {book.unidentified.length > 0 && <> {n(book.unidentified.length)} submissions came with no address or account. <Link href={`/admin/customers/${ANON_KEY}`} prefetch={false} className="text-brand-700 underline">See them</Link></>}
            </p>
          </>
        ) : (
          <p role="alert" className="rounded-lg border border-surface-300 bg-white px-3 py-2 text-sm text-ink-800">
            Customers are unavailable: {report.book.state === "unavailable" ? report.book.error : "a required table is missing"}
          </p>
        )}
      </div>
    </AdminLayout>
  );
}
