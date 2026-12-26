"use client";

import Link from "next/link";
import {
  BarChart3,
  Bell,
  FileText,
  TrendingUp,
  Users,
} from "lucide-react";
import { AdminLayout } from "@/components/admin/admin-layout";
import { planBadgeClass } from "@/lib/plan-badges";
import type { ReportKpis } from "@/lib/admin/report-kpis";
import type { PaygKpis } from "@/lib/admin/payg-kpis";

interface SviAccount {
  email: string;
  startup_name: string | null;
  current_svi: number;
  current_stage: number;
  plan: string;
  enrolled_at: string;
}

interface RecentAnalysis {
  email: string;
  total_svi: number;
  created_at: string;
}

interface AdminDashboardClientProps {
  user: { email: string; displayName?: string | null };
  stats: { users: number; analyses: number; accounts: number; notifications: number };
  sviAccounts: SviAccount[];
  recentAnalyses: RecentAnalysis[];
  /** S-R5 §E.5: report KPIs (reports/day, COGS median, grounded share, comparables N). */
  reportKpis?: ReportKpis | null;
  /** G35 P5: `platform_config.payg_enabled` — the PAYG tile shows when ON (or once v5 orders exist). */
  paygEnabled?: boolean;
}

function pct(v: number | null): string {
  return v == null ? "n/a" : `${Math.round(v * 100)} %`;
}

function aud(v: number | null): string {
  return v == null ? "n/a" : `A$${v.toFixed(2)}`;
}

/** S-R5 §E.5 — the four report KPIs the spec asks for on the admin dashboard. */
function ReportKpiTile({ k }: { k: ReportKpis }) {
  const cells = [
    { label: "Reports / day", value: String(k.reportsPerDay), sub: `${k.reportsTotal} in ${k.windowDays} d · ${k.reportsToday} today` },
    { label: "COGS median", value: aud(k.cogsMedianAud), sub: k.cogsByTier.length ? k.cogsByTier.map((t) => `${t.tier} ${aud(t.avgAud)} ×${t.count}`).join(" · ") : "no report spend today" },
    { label: "Grounded share", value: pct(k.groundedMedian), sub: k.groundedSampled ? `${pct(k.groundedAtGateShare)} at the 80 % gate · n=${k.groundedSampled}` : "no v2 reports in window" },
    // G19-S45 (D6): report-clarity survey — median 0–10, N and the share ≥ 8 over 30 days.
    { label: "Report clarity (30 d)", value: k.clarity?.median === null || k.clarity?.median === undefined ? "—" : `${k.clarity.median.toFixed(1)} / 10`, sub: k.clarity?.n ? `n=${k.clarity.n} · ${pct(k.clarity.shareAtLeast8)} scored ≥ 8${k.clarity.onTarget ? " · on target" : ""}` : "no survey answers yet" },
    { label: "AU comparables", value: String(k.comparablesN), sub: `${k.comparablesWithMultiplesN} with multiples · ${k.comparablesSource === "table" ? "verified table" : "static fallback"}` },
    // G19-S46: per-run pipeline telemetry (tbr-quality.jsonl, last 24 h) — the /api/status.tbr_quality twin.
    {
      label: "Pipeline (24 h)",
      value: k.pipeline && k.pipeline.status !== "missing" ? `${k.pipeline.last24h.runs} run${k.pipeline.last24h.runs === 1 ? "" : "s"} · ${k.pipeline.status}` : "—",
      sub:
        k.pipeline && k.pipeline.status !== "missing"
          ? `grounded ${pct(k.pipeline.last24h.groundedShareMedian)} · US$${(k.pipeline.last24h.costUsdMedian ?? 0).toFixed(3)} / report · ${pct(k.pipeline.last24h.anyDegradedShare ?? k.pipeline.last24h.degradedShare)} of runs with a degraded chapter · ${k.pipeline.last24h.fullyDegradedRuns ?? k.pipeline.last24h.noReportRuns ?? 0} with no report`
          : "no pipeline run logged in 24 h",
    },
  ];
  return (
    <div className="rounded-2xl border border-surface-200 bg-white p-5 shadow-sm" data-testid="report-kpis">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-ink-800">Report KPIs (7 days)</h2>
        <Link href="/admin/comparables" className="text-xs text-brand-600 hover:underline">
          Review comparables
        </Link>
      </div>
      <div className="mt-4 grid grid-cols-2 lg:grid-cols-3 gap-4">
        {cells.map((c) => (
          <div key={c.label}>
            <p className="text-xs text-ink-700">{c.label}</p>
            <p className="text-2xl font-bold font-mono text-ink-800">{c.value}</p>
            <p className="text-xs text-ink-600 mt-0.5">{c.sub}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-ink-600">{k.comparablesCopy}. Targets: COGS ≤ A$0.60 standard, grounded median ≥ 0.85, clarity median ≥ 8.5 with N ≥ 30, pipeline watch when grounded &lt; 0.85 or &gt; 20 % of runs degraded.</p>
    </div>
  );
}

/** G35 P5 §6.8 — Pricing v5 pay-as-you-go KPIs. */
export function PaygKpiTile({ k, enabled }: { k: PaygKpis; enabled: boolean }) {
  const tiers = (w: PaygKpis["last7"]) =>
    `Snapshot ${w.byTier.snapshot} · Full ${w.byTier.full} · Verified ${w.byTier.verified} · upgrades ${w.byTier.upgrade}${w.byTier.funding ? ` · Money Finder ${w.byTier.funding}` : ""}`;
  const audCents = (c: number) => `A$${(c / 100).toLocaleString("en-AU", { maximumFractionDigits: 0 })}`;
  const cells = [
    { label: "PAYG orders (7 d)", value: String(k.last7.orders), sub: tiers(k.last7) },
    { label: "PAYG orders (30 d)", value: String(k.last30.orders), sub: `${tiers(k.last30)}${k.last30.refunded ? ` · ${k.last30.refunded} refunded` : ""}` },
    { label: "PAYG revenue", value: audCents(k.last30.revenueCents), sub: `30 d inc. GST · 7 d ${audCents(k.last7.revenueCents)}` },
    { label: "Snapshot → Full", value: pct(k.snapshotToFull.rate), sub: `${k.snapshotToFull.upgraded} of ${k.snapshotToFull.cohort} Snapshot buyers (30 d)` },
    { label: "Verified SLA hit rate", value: pct(k.verifiedSla.rate), sub: `${k.verifiedSla.onTime} on time · ${k.verifiedSla.late} late · ${k.verifiedSla.breached} breached (due in 30 d) · ${k.verifiedSla.open} in review` },
    { label: "PAYG → subscription", value: pct(k.buyersSubscribed.rate), sub: `${k.buyersSubscribed.subscribed} of ${k.buyersSubscribed.buyers} PAYG buyers subscribed after buying` },
  ];
  return (
    <div className="rounded-2xl border border-surface-200 bg-white p-5 shadow-sm" data-testid="payg-kpis">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-ink-800">Pay as you go (Pricing v5)</h2>
        <span className="text-xs text-ink-600">{enabled ? "payg_enabled: on" : "payg_enabled: off"}</span>
      </div>
      <div className="mt-4 grid grid-cols-2 lg:grid-cols-3 gap-4">
        {cells.map((c) => (
          <div key={c.label}>
            <p className="text-xs text-ink-700">{c.label}</p>
            <p className="text-2xl font-bold font-mono text-ink-800">{c.value}</p>
            <p className="text-xs text-ink-600 mt-0.5">{c.sub}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AdminDashboardClient({
  user,
  stats,
  sviAccounts,
  recentAnalyses,
  reportKpis = null,
  paygEnabled = false,
}: AdminDashboardClientProps) {
  return (
    <AdminLayout user={user}>
      <div className="max-w-6xl mx-auto px-6 py-8 space-y-8">
        <div>
          <h1 className="text-2xl font-bold text-ink-800">BlockID Admin</h1>
          <p className="text-sm text-ink-700 mt-1">
            Manage users, SVI accounts, and system configuration.
          </p>
        </div>

        {/* Stats Grid */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            {
              label: "App Users",
              value: stats.users,
              icon: Users,
              color: "text-brand-600",
            },
            {
              label: "SVI Analyses",
              value: stats.analyses,
              icon: FileText,
              color: "text-bull",
            },
            {
              label: "SVI Accounts",
              value: stats.accounts,
              icon: TrendingUp,
              color: "text-bull",
            },
            {
              label: "Notifications Sent",
              value: stats.notifications,
              icon: Bell,
              color: "text-warn",
            },
          ].map(({ label, value, icon: Icon, color }) => (
            <div
              key={label}
              className="rounded-2xl border border-surface-200 bg-white p-5 shadow-sm"
            >
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs uppercase tracking-[0.15em] text-ink-700 font-medium">
                  {label}
                </p>
                <Icon strokeWidth={1.75} className={`h-4 w-4 ${color}`} />
              </div>
              <p className="text-3xl font-bold font-mono text-ink-800">
                {value}
              </p>
            </div>
          ))}
        </div>

        {reportKpis ? <ReportKpiTile k={reportKpis} /> : null}
        {reportKpis?.payg && (paygEnabled || reportKpis.payg.last30.orders > 0 || reportKpis.payg.last30.refunded > 0) ? (
          <PaygKpiTile k={reportKpis.payg} enabled={paygEnabled} />
        ) : null}

        {/* SVI Accounts Table */}
        <div className="rounded-2xl border border-surface-200 bg-white overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-surface-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink-800">
              SVI Accounts
            </h2>
            <span className="text-xs text-ink-700">
              {sviAccounts.length} accounts
            </span>
          </div>
          <div className="overflow-auto max-h-[75vh]">
            <table className="w-full text-sm">
              <thead className="text-left text-[11px] font-semibold uppercase tracking-wider text-secondary [&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:border-b [&_th]:border-line-subtle [&_th]:bg-surface-sunken">
                <tr className="border-b border-surface-200 bg-surface-100">
                  <th className="text-left px-6 py-3 text-xs text-ink-700 font-medium">
                    Email
                  </th>
                  <th className="text-left px-4 py-3 text-xs text-ink-700 font-medium">
                    Startup
                  </th>
                  <th className="text-right px-4 py-3 text-xs text-ink-700 font-medium">
                    SVI
                  </th>
                  <th className="text-right px-4 py-3 text-xs text-ink-700 font-medium">
                    Stage
                  </th>
                  <th className="text-left px-4 py-3 text-xs text-ink-700 font-medium">
                    Plan
                  </th>
                  <th className="text-left px-4 py-3 text-xs text-ink-700 font-medium">
                    Enrolled
                  </th>
                </tr>
              </thead>
              <tbody className="[&>tr:nth-child(even)]:bg-surface-sunken">
                {sviAccounts.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-6 py-8 text-center text-ink-600 text-sm"
                    >
                      No SVI accounts yet
                    </td>
                  </tr>
                ) : (
                  sviAccounts.map((acc) => (
                    <tr
                      key={acc.email}
                      className="border-b border-surface-200/50 hover:bg-surface-50 transition-colors"
                    >
                      <td className="px-6 py-3 text-ink-600 font-mono text-xs">
                        {acc.email}
                      </td>
                      <td className="px-4 py-3 text-ink-600 text-xs">
                        {acc.startup_name ?? "\u2014"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span
                          className={`font-mono font-bold text-sm ${acc.current_svi >= 140 ? "text-bull" : acc.current_svi >= 120 ? "text-brand-600" : acc.current_svi >= 100 ? "text-warn" : "text-bear"}`}
                        >
                          {acc.current_svi}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right text-ink-600 text-xs">
                        {acc.current_stage}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-[10px] font-medium rounded px-1.5 py-0.5 ${planBadgeClass(acc.plan)}`}
                        >
                          {acc.plan}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-ink-700 text-xs">
                        {new Date(acc.enrolled_at).toLocaleDateString("en-AU")}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Recent SVI Analyses */}
        <div className="rounded-2xl border border-surface-200 bg-white overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-surface-200">
            <h2 className="text-sm font-semibold text-ink-800">
              Recent Analyses
            </h2>
          </div>
          <div className="divide-y divide-surface-200/50">
            {recentAnalyses.length === 0 ? (
              <p className="px-6 py-6 text-center text-ink-600 text-sm">
                No analyses yet
              </p>
            ) : (
              recentAnalyses.map((a, i) => (
                <div
                  key={i}
                  className="px-6 py-3 flex items-center justify-between"
                >
                  <span className="text-ink-600 font-mono text-xs">
                    {a.email}
                  </span>
                  <div className="flex items-center gap-4">
                    <span
                      className={`font-mono font-bold text-sm ${(a.total_svi ?? 0) >= 120 ? "text-bull" : (a.total_svi ?? 0) >= 100 ? "text-warn" : "text-bear"}`}
                    >
                      {a.total_svi} SVI
                    </span>
                    <span className="text-ink-600 text-xs">
                      {new Date(a.created_at).toLocaleString("en-AU")}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Config Links */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            {
              href: "/admin/self-analysis",
              label: "BlockID Self-Assessment",
              desc: "Our own SVI analysis — platform health and next steps",
              highlight: true,
            },
            {
              href: "/admin/growth",
              label: "Growth Intelligence",
              desc: "AI-powered funnel analysis & revenue recommendations",
              highlight: true,
            },
            {
              href: "/admin/leads",
              label: "Leads inbox",
              desc: "Contact / demo requests + follow-up — status, notes, express-consent CSV",
              highlight: true,
            },
            {
              href: "/admin/traffic",
              label: "Traffic",
              desc: "Who visited, which pages, where they stopped, who paid. Bots and team shown apart",
              highlight: true,
            },
            {
              href: "/admin/customers",
              label: "Customers",
              desc: "New and returning customers, and a timeline of what each one did",
              highlight: true,
            },
            {
              href: "/admin/submissions",
              label: "Submissions",
              desc: "Every valuation / business report: status, revenue, AI cost, run time — weekly e-mail + CSV",
              highlight: true,
            },
            {
              href: "/admin/comparables",
              label: "AU Comparables",
              desc: "Review the weekly ingest — verified rows are what reports cite",
            },
            {
              href: "/admin/rnd",
              label: "AI R&D Agent",
              desc: "AI-powered market research, feature proposals & CTA optimization",
              highlight: true,
            },
            {
              href: "/admin/roadmap",
              label: "Product Roadmap",
              desc: "Track phases, milestones and KPIs",
            },
            {
              href: "/admin/team",
              label: "Team & AI Agents",
              desc: "View team members and AI agent ecosystem",
            },
            {
              href: "/admin/users",
              label: "Manage Users",
              desc: "View all users, update plans, reset access",
            },
            {
              href: "/admin/credits",
              label: "Credit Management",
              desc: "Grant, revoke, and monitor user credit balances",
            },
            {
              href: "/admin/ai-keys",
              label: "AI Provider Keys",
              desc: "Monitor & manage AI fallback chain, test connections",
            },
            {
              href: "/admin/config",
              label: "System Config",
              desc: "SVI weights, risk penalties, benchmarks",
            },
            {
              href: "/admin/notifications",
              label: "Notifications",
              desc: "Send manual reports, view delivery logs",
            },
            {
              href: "/admin/documents",
              label: "Project Documents",
              desc: "Upload and sync files to Google Drive",
            },
            {
              href: "/admin/accelerator",
              label: "Accelerator Cohorts",
              desc: "Track cohort SVI progress and manage programs",
            },
          ].map(
            ({
              href,
              label,
              desc,
              highlight,
            }: {
              href: string;
              label: string;
              desc: string;
              highlight?: boolean;
            }) => (
              <Link
                key={href}
                href={href}
                className={`block rounded-xl border px-5 py-4 transition-colors shadow-sm ${highlight ? "border-brand-500/40 bg-brand-50 hover:border-brand-500" : "border-surface-200 bg-white hover:border-brand-600/40"}`}
              >
                {highlight && (
                  <BarChart3
                    strokeWidth={1.75}
                    className="h-4 w-4 text-brand-600 mb-1.5"
                  />
                )}
                <p className="text-sm font-semibold text-ink-800">{label}</p>
                <p className="text-xs text-ink-700 mt-1">{desc}</p>
              </Link>
            ),
          )}
        </div>
      </div>
    </AdminLayout>
  );
}
