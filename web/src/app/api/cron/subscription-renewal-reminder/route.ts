// /api/cron/subscription-renewal-reminder — ongoing subscription notices
// (G38, 2026-12-13; prepared for ACL s 48E, in force 1 July 2027).
//
// Annual plans: one e-mail ~30 days before each renewal. Monthly plans: one
// e-mail every 182 days. Decision + copy live in
// lib/billing/subscription-reminders.ts; the exact amount and dates come
// from Stripe (lib/billing/subscription-charge.ts).
//
// SENDS by default since 13/12/2026 (founder decision: switch on before
// the s 48E regulations apply, and promise it in Terms v2.6 clause 3).
// SUBSCRIPTION_RENEWAL_REMINDERS=off (or dry_run) reports how many reminders
// WOULD go out and sends nothing — the kill switch.
// Schedule: daily `15 23 * * *` (09:15 AEST) in scripts/crontab.production.
//
// Auth: x-cron-secret header or Authorization Bearer = CRON_SECRET.

import { NextResponse } from "next/server";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";
import { sendEmail, complianceFooter } from "@/lib/email";
import { redactPii } from "@/lib/log-redact";
import { isCronAuthorised } from "@/lib/security/cron-auth";
import { getStripe } from "@/lib/stripe";
import { getPlanCached } from "@/lib/plans-db";
import { evaluatorPlanLabel } from "@/lib/plans/signup-plans";
import { resolveSubscriptionCharge } from "@/lib/billing/subscription-charge";
import { reminderDue, renderSubscriptionReminder, type HistoryEntry } from "@/lib/billing/subscription-reminders";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

export const POST = GET;

async function planName(planId: string | null): Promise<string> {
  if (!planId) return "subscription";
  try {
    const row = await getPlanCached(planId);
    return evaluatorPlanLabel(planId) ?? row?.name ?? planId;
  } catch {
    return evaluatorPlanLabel(planId) ?? planId;
  }
}

export async function GET(request: Request) {
  if (!isCronAuthorised(request, { xCronSecretHeader: true })) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "supabase_not_configured" }, { status: 503 });
  }
  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ error: "supabase_unavailable" }, { status: 503 });
  const flag = (process.env.SUBSCRIPTION_RENEWAL_REMINDERS ?? "").trim().toLowerCase();
  const send = flag !== "off" && flag !== "dry_run";

  const { data: rows, error } = await supabase
    .from("subscription_trial_state")
    .select("user_id, plan_id, stripe_subscription_id, status, cancel_at_period_end")
    .eq("status", "active")
    .not("stripe_subscription_id", "is", null);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const subs = ((rows ?? []) as Array<{ user_id: string; plan_id: string | null; stripe_subscription_id: string | null; cancel_at_period_end: boolean | null }>)
    .filter((r) => !r.cancel_at_period_end);
  if (subs.length === 0) return NextResponse.json({ ok: true, mode: send ? "send" : "dry_run", due: 0, sent: 0 });

  const userIds = subs.map((r) => r.user_id);
  const [{ data: users }, { data: lifecycle }] = await Promise.all([
    supabase.from("app_users").select("id, email, display_name").in("id", userIds),
    supabase.from("lifecycle_state").select("user_id, history").in("user_id", userIds),
  ]);
  const userById = new Map(((users ?? []) as Array<{ id: string; email: string; display_name: string | null }>).map((u) => [u.id, u]));
  const historyById = new Map(
    ((lifecycle ?? []) as Array<{ user_id: string; history: unknown }>).map((l) => [l.user_id, Array.isArray(l.history) ? (l.history as HistoryEntry[]) : []]),
  );

  const nowSec = Math.floor(Date.now() / 1000);
  let due = 0;
  let sent = 0;
  let skipped = 0;
  for (const row of subs) {
    const charge = await resolveSubscriptionCharge(row.stripe_subscription_id, getStripe);
    const history = historyById.get(row.user_id) ?? [];
    const reminder = reminderDue(charge, history, nowSec);
    if (!reminder || !charge) continue;
    due += 1;
    if (!send) continue;
    const user = userById.get(row.user_id);
    if (!user?.email) {
      skipped += 1;
      continue;
    }
    const { subject, html } = renderSubscriptionReminder({
      kind: reminder.kind,
      name: user.display_name ?? "there",
      planName: await planName(row.plan_id),
      charge,
    });
    const footer = await complianceFooter(user.email).catch(() => null);
    const result = await sendEmail({
      to: user.email,
      subject,
      html: footer ? html + footer.footerHtml : html,
      ...(footer ? { unsubscribeUrl: footer.unsubscribeUrl } : {}),
    }).catch(() => ({ ok: false }) as const);
    if (!result?.ok) {
      console.warn("[cron:subscription-renewal-reminder] not delivered", redactPii(user.email));
      skipped += 1;
      continue;
    }
    const entry: HistoryEntry = { event: reminder.key, at: new Date().toISOString(), kind: reminder.kind };
    const { error: upsertError } = await supabase
      .from("lifecycle_state")
      .upsert({ user_id: row.user_id, history: [...history, entry], updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (upsertError) console.error("[cron:subscription-renewal-reminder] lifecycle upsert failed", upsertError.message);
    sent += 1;
  }
  return NextResponse.json({ ok: true, mode: send ? "send" : "dry_run", due, sent, skipped });
}
