// /admin/customers/[key] — one customer, one timeline (G42-B). [key] is an
// opaque hash, never an address; "unidentified" lists the submissions that
// carry no identity at all. Submitted content opens only on request
// (?content=1, a plain form so nothing prefetches it): openCustomerContent
// writes the audit_events row first and shows nothing if that fails.

import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AdminLayout } from "@/components/admin/admin-layout";
import { ADMIN_EMAIL, getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/reseller/require-admin";
import { getSupabaseAdmin } from "@/lib/supabase";
import { ANON_KEY, type CustomerRecord, type TimelineEntry } from "@/lib/admin/customers/build";
import { STATUS_LABEL } from "@/lib/admin/customers/labels";
import { contentKey, loadCustomers, openCustomerContent, type ContentResult } from "@/lib/admin/customers/load";
import { fmtAud } from "@/lib/admin/submissions-report-render";
import { n, sydneyDay, sydneyWhen } from "@/lib/admin/traffic/format";
import type { AdminDb } from "@/lib/admin/traffic/query";
import { SourceNotes } from "../source-notes";

export const metadata: Metadata = { title: "Customer — BlockID Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TIMELINE_MAX = 500;

export default async function AdminCustomerPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams?: Promise<{ content?: string | string[] }> }) {
  const { key } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/admin/customers");
  if (!isAdmin(user)) redirect("/admin");
  if (key !== ANON_KEY && !/^[0-9a-f]{24}$/.test(key)) notFound();

  const db = getSupabaseAdmin() as unknown as AdminDb | null;
  const report = await loadCustomers(db, { adminEmail: ADMIN_EMAIL });
  const layoutUser = { email: user.email, displayName: user.displayName ?? null };
  if (report.book.state !== "ok") {
    return (
      <AdminLayout user={layoutUser}>
        <p role="alert" className="p-6 text-sm text-ink-800">This customer is unavailable: {report.book.state === "unavailable" ? report.book.error : "a required table is missing"}</p>
      </AdminLayout>
    );
  }
  const book = report.book.value;
  const customer: CustomerRecord | null = key === ANON_KEY ? null : book.customers.find((c) => c.key === key) ?? null;
  if (key !== ANON_KEY && !customer) notFound();
  const all = customer ? customer.timeline : book.unidentified;
  const timeline = all.slice(0, TIMELINE_MAX);

  const wantsContent = (searchParams ? (await searchParams).content : undefined) === "1";
  const hasContent = timeline.some((t) => t.content);
  const content = wantsContent && hasContent && db ? await openCustomerContent(db, { admin: user, customerKey: key, timeline }) : null;

  return (
    <AdminLayout user={layoutUser}>
      <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-6">
        <header>
          <p className="text-sm"><Link href="/admin/customers" className="text-brand-700 underline">All customers</Link></p>
          <h1 className="mt-1 break-all text-2xl font-semibold text-ink-800">{customer ? customer.email ?? `Visitor ${customer.key.slice(0, 8)}` : "Submissions with no identity"}</h1>
          <p className="mt-1 text-sm text-ink-600">
            {customer
              ? `${customer.account ? `Account, ${customer.plan ?? "free"} plan` : customer.email ? "Gave an address, no account" : "Accepted the analytics cookie, no address"}. ${STATUS_LABEL[customer.status]}.`
              : "No account, address or accepted cookie came with these. They may be from one person or many."}
          </p>
        </header>
        <SourceNotes notes={report.notes} trackingStarted={report.trackingStarted} />
        {customer && <Facts c={customer} />}
        {customer?.email && <p className="text-xs text-ink-600">An address typed into a form is not verified, so an entry made without signing in may be someone else using this address.</p>}

        <section aria-labelledby="timeline-h">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="timeline-h" className="text-base font-semibold text-ink-800">What they did</h2>
            {hasContent && !(content?.state === "ok") && (
              <form method="get">
                <input type="hidden" name="content" value="1" />
                <button type="submit" className="h-10 rounded-lg border border-surface-300 bg-white px-3 text-sm font-medium text-ink-700 hover:bg-surface-100">Show what they submitted</button>
                <p className="mt-1 text-xs text-ink-600">Each opening is recorded in the audit log.</p>
              </form>
            )}
          </div>
          {content?.state === "refused" && <p role="alert" className="mt-2 text-sm text-ink-800">{content.error}</p>}
          {content?.state === "ok" && content.errors.length > 0 && <p role="alert" className="mt-2 text-sm text-ink-800">Some content could not be read: {content.errors.join(" · ")}</p>}
          {content?.state === "ok" && content.truncated && <p className="mt-2 text-sm text-ink-600">Content is shown for the latest 200 submissions.</p>}
          {timeline.length === 0 && <p className="mt-3 text-sm text-ink-600">Nothing recorded.</p>}
          <ol className="mt-3 divide-y divide-surface-200 rounded-xl border border-surface-300 bg-white">
            {timeline.map((t, i) => <Entry key={i} t={t} content={content} />)}
          </ol>
          {all.length > timeline.length && <p className="mt-2 text-sm text-ink-600">Showing the latest {n(timeline.length)} of {n(all.length)} entries.</p>}
        </section>
      </div>
    </AdminLayout>
  );
}

function Facts({ c }: { c: CustomerRecord }) {
  const facts: [string, string][] = [
    ["First seen", sydneyDay(c.firstSeen)],
    ["Last seen", sydneyDay(c.lastSeen)],
    ["Active days", n(c.activeDays)],
    ["Source", c.source ?? "Not recorded"],
    ["Submissions", n(c.submissions)],
    ["Page views", n(c.pageViews)],
    ["Paid", c.payments ? `${fmtAud(c.paidCents)} in ${n(c.payments)} ${c.payments === 1 ? "payment" : "payments"}` : "Nothing"],
    ["Country", c.country ?? "Not recorded"],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border border-surface-300 bg-white p-4 sm:grid-cols-4">
      {facts.map(([k, v]) => <div key={k}><dt className="text-xs text-ink-600">{k}</dt><dd className="break-words text-sm font-medium text-ink-800">{v}</dd></div>)}
    </dl>
  );
}

function Entry({ t, content }: { t: TimelineEntry; content: ContentResult | null }) {
  const opened = t.content && content?.state === "ok" ? content.byRef.get(contentKey(t.content)) : undefined;
  return (
    <li className="grid gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[11rem_1fr]" data-testid="timeline-entry">
      <time dateTime={t.at} className="text-sm text-ink-600">{sydneyWhen(t.at)}</time>
      <div className="min-w-0">
        <p className="break-words text-sm font-medium text-ink-800">{t.title}</p>
        {t.detail && <p className="break-words text-xs text-ink-600">{t.detail}</p>}
        {opened && (opened.fields.length === 0
          ? <p className="mt-1 text-xs text-ink-600">Nothing stored for this submission.</p>
          : opened.fields.map((f, i) => (
              <div key={i} className="mt-2">
                <p className="text-xs font-medium text-ink-700">{f.label}</p>
                {/* Untrusted customer input: a text node, never markup or a link. */}
                <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-surface-300 bg-surface-100 p-2 font-sans text-sm text-ink-800">{f.text}</pre>
              </div>
            )))}
      </div>
    </li>
  );
}
