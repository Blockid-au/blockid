// /api/cron/price-change-notice — the 30-day price-change e-mail (Terms
// clause 4; G38 subscription readiness, 2026-12-13).
//
// Run by hand when a plan price changes — never scheduled. POST JSON:
//   { "planId": "investor_angel", "newPriceCents": 8900,
//     "effectiveFrom": "2027-03-01", "send": false }
// It refuses an effective date less than 30 days away, finds every live
// subscription on that plan (not already cancelling), reads each one's
// current amount from Stripe, and e-mails old price → new price → date →
// how to cancel online. DRY-RUN unless "send": true; each subscriber gets
// a given change once (lifecycle_state history key).
// Runbook: docs/reviews/g38-au-regulatory-review-2026-12-13.md §6.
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
import { priceNoticeKey, priceNoticeLeadTimeOk, renderPriceChangeNotice } from "@/lib/billing/price-change-notice";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

interface HistoryEntry {
  event: string;
  at: string;
  [k: string]: unknown;
}

export async function POST(request: Request) {
  if (!isCronAuthorised(request, { xCronSecretHeader: true })) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let body: { planId?: unknown; newPriceCents?: unknown; effectiveFrom?: unknown; send?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "json_body_required" }, { status: 400 });
  }
  const planId = typeof body.planId === "string" && /^[a-z0-9_]{2,64}$/.test(body.planId) ? body.planId : null;
  const newCents = typeof body.newPriceCents === "number" && Number.isInteger(body.newPriceCents) && body.newPriceCents > 0 ? body.newPriceCents : null;
  const effectiveMs = typeof body.effectiveFrom === "string" ? Date.parse(body.effectiveFrom) : Number.NaN;
  if (!planId || !newCents || !Number.isFinite(effectiveMs)) {
    return NextResponse.json({ error: "planId, newPriceCents (integer cents) and effectiveFrom (ISO date) are required" }, { status: 400 });
  }
  const effectiveFromSec = Math.floor(effectiveMs / 1000);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!priceNoticeLeadTimeOk(effectiveFromSec, nowSec)) {
    return NextResponse.json({ error: "effective_from_less_than_30_days_away" }, { status: 422 });
  }
  if (!isSupabaseConfigured()) return NextResponse.json({ error: "supabase_not_configured" }, { status: 503 });
  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ error: "supabase_unavailable" }, { status: 503 });
  const send = body.send === true;

  const { data: rows, error } = await supabase
    .from("subscription_trial_state")
    .select("user_id, plan_id, stripe_subscription_id, status, cancel_at_period_end")
    .eq("plan_id", planId)
    .in("status", ["active", "trialing"])
    .not("stripe_subscription_id", "is", null);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const subs = ((rows ?? []) as Array<{ user_id: string; stripe_subscription_id: string | null; cancel_at_period_end: boolean | null }>).filter(
    (r) => !r.cancel_at_period_end,
  );
  const key = priceNoticeKey(planId, effectiveFromSec);
  if (subs.length === 0) return NextResponse.json({ ok: true, mode: send ? "send" : "dry_run", key, due: 0, sent: 0 });

  const userIds = subs.map((r) => r.user_id);
  const [{ data: users }, { data: lifecycle }] = await Promise.all([
    supabase.from("app_users").select("id, email, display_name").in("id", userIds),
    supabase.from("lifecycle_state").select("user_id, history").in("user_id", userIds),
  ]);
  const userById = new Map(((users ?? []) as Array<{ id: string; email: string; display_name: string | null }>).map((u) => [u.id, u]));
  const historyById = new Map(
    ((lifecycle ?? []) as Array<{ user_id: string; history: unknown }>).map((l) => [l.user_id, Array.isArray(l.history) ? (l.history as HistoryEntry[]) : []]),
  );
  let planName = evaluatorPlanLabel(planId) ?? planId;
  try {
    planName = evaluatorPlanLabel(planId) ?? (await getPlanCached(planId))?.name ?? planId;
  } catch {
    /* keep the id */
  }

  let due = 0;
  let sent = 0;
  let skipped = 0;
  let sampleSubject: string | null = null;
  for (const row of subs) {
    const history = historyById.get(row.user_id) ?? [];
    if (history.some((h) => h?.event === key)) continue;
    const charge = await resolveSubscriptionCharge(row.stripe_subscription_id, getStripe);
    if (!charge || charge.amountCents === newCents) continue;
    const user = userById.get(row.user_id);
    const notice = renderPriceChangeNotice({
      name: user?.display_name ?? "there",
      planName,
      oldCents: charge.amountCents,
      newCents,
      interval: charge.interval === "year" ? "year" : "month",
      effectiveFromSec,
    });
    due += 1;
    sampleSubject ??= notice.subject;
    if (!send) continue;
    if (!user?.email) {
      skipped += 1;
      continue;
    }
    const footer = await complianceFooter(user.email).catch(() => null);
    const result = await sendEmail({
      to: user.email,
      subject: notice.subject,
      html: footer ? notice.html + footer.footerHtml : notice.html,
      ...(footer ? { unsubscribeUrl: footer.unsubscribeUrl } : {}),
    }).catch(() => ({ ok: false }) as const);
    if (!result?.ok) {
      console.warn("[cron:price-change-notice] not delivered", redactPii(user.email));
      skipped += 1;
      continue;
    }
    const entry: HistoryEntry = { event: key, at: new Date().toISOString(), new_price_cents: newCents };
    const { error: upsertError } = await supabase
      .from("lifecycle_state")
      .upsert({ user_id: row.user_id, history: [...history, entry], updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (upsertError) console.error("[cron:price-change-notice] lifecycle upsert failed", upsertError.message);
    sent += 1;
  }
  return NextResponse.json({ ok: true, mode: send ? "send" : "dry_run", key, due, sent, skipped, sample_subject: sampleSubject });
}
