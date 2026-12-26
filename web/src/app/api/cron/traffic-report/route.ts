// POST /api/cron/traffic-report — the founder's daily numbers e-mail (G42-B):
// who visited, what they opened, what they submitted, who paid.
//
// Every figure comes from loadTrafficReport, the loader of /admin/traffic, for
// the 24 hours and 7 Sydney days ending at reportCutoff() (22:00 UTC); the
// links open the page on that same window. The operations e-mail
// (daily-admin-report) opens with the same headline and repeats nothing else.
// One recipient: ADMIN_EMAIL. The former sendOpsAlert copy is gone: since G40 it
// was a second e-mail with the same numbers.
//
// ?dry=1 answers with the rendered e-mail and sends nothing.
// Schedule: daily (scripts/crontab.production). Auth: Bearer CRON_SECRET.

import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { sendEmail } from "@/lib/email";
import { getGA4Report, isGAConfigured } from "@/lib/google-analytics";
import { isCronAuthorised } from "@/lib/security/cron-auth";
import { loadTrafficReport } from "@/lib/admin/traffic/load";
import { numbersEmailHtml, numbersEmailText, numbersRows, numbersSubject } from "@/lib/admin/traffic/email";
import { reportCutoff, resolveTrafficPeriod } from "@/lib/admin/traffic/period";
import type { AdminDb } from "@/lib/admin/traffic/query";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@blockid.au";
const GA_TIMEOUT_MS = 15_000;

export async function POST(request: Request) {
  if (!isCronAuthorised(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: "Database unavailable" }, { status: 503 });

  const now = new Date();
  const until = reportCutoff(now).toISOString();
  const db = supabase as unknown as AdminDb;
  const load = (range: "24h" | "7d") => loadTrafficReport(db, { period: resolveTrafficPeriod({ range, until, now }), adminEmail: ADMIN_EMAIL, now });
  const gaConnected = isGAConfigured();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const [day, week, ga] = await Promise.all([
    load("24h"),
    load("7d"),
    gaConnected
      ? Promise.race([getGA4Report(1), new Promise<null>((r) => { timer = setTimeout(() => r(null), GA_TIMEOUT_MS); })]).finally(() => clearTimeout(timer))
      : null,
  ]);

  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://blockid.au").replace(/\/+$/, "");
  const numbers = { day, week };
  const subject = numbersSubject(day);
  const html = numbersEmailHtml(numbers, { siteUrl, ga: { configured: gaConnected, report: ga } });
  const summary = { until, gaConnected, numbers: numbersRows(numbers) };

  if (new URL(request.url).searchParams.get("dry") === "1") {
    return NextResponse.json({ ok: true, dry: true, ...summary, subject, html });
  }

  const sent = await sendEmail({ to: ADMIN_EMAIL, subject, html, text: numbersEmailText(numbers, siteUrl) }).catch((e: unknown) => {
    console.error("[traffic-report] email failed", e);
    return { ok: false as const };
  });
  return NextResponse.json({ ok: true, ...summary, emailed: sent.ok });
}
