// /admin/traffic — G42-B: who visited, which pages, where they stopped, what
// they submitted, who paid. Admin only (same gate as /admin/submissions).
// ?range=24h|7d|30d · &until=<ISO instant> (e-mail links: that exact window).

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ADMIN_EMAIL, getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/reseller/require-admin";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getGA4Report, isGAConfigured, type GA4Report } from "@/lib/google-analytics";
import { loadTrafficReport } from "@/lib/admin/traffic/load";
import { resolveTrafficPeriod } from "@/lib/admin/traffic/period";
import type { AdminDb } from "@/lib/admin/traffic/query";
import { TrafficView } from "./traffic-view";

export const metadata: Metadata = { title: "Traffic — BlockID Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const GA_TIMEOUT_MS = 8_000;
type Search = { range?: string | string[]; until?: string | string[] };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

async function gaWithin(days: number): Promise<GA4Report | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), GA_TIMEOUT_MS); });
  return Promise.race([getGA4Report(days), late]).finally(() => clearTimeout(timer));
}

export default async function AdminTrafficPage({ searchParams }: { searchParams?: Promise<Search> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/admin/traffic");
  if (!isAdmin(user)) redirect("/admin");

  const sp = searchParams ? await searchParams : {};
  const period = resolveTrafficPeriod({ range: one(sp.range), until: one(sp.until) });
  const configured = isGAConfigured();
  const [report, ga] = await Promise.all([
    loadTrafficReport(getSupabaseAdmin() as unknown as AdminDb | null, { period, adminEmail: ADMIN_EMAIL }),
    configured ? gaWithin(period.days) : null,
  ]);
  return <TrafficView user={{ email: user.email, displayName: user.displayName ?? null }} report={report} ga={{ configured, report: ga }} />;
}
