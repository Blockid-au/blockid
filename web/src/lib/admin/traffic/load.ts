// G42-B — the ONE loader behind /admin/traffic and both daily e-mails, so the
// numbers agree by construction. Read-only. Never throws: every block is a
// Read<T> whose failure is reported as unavailable, never as 0.

import { flagForEmail, isInternalEvent } from "@/lib/admin/identity";
import { loadSubmissionsReport, type SubmissionsClient, type SubmissionsReport } from "@/lib/admin/submissions-report";
import { aggregateWebTraffic, type WebEventRow, type WebTraffic } from "./aggregate";
import { buildPayments, paymentTotals, type GuestSaleRow, type OrderSaleRow, type Payment, type PaymentTotals, type RevenueRow } from "./payments";
import { countRows, ok, readAll, type AdminDb, type Read } from "./query";
import type { TrafficPeriod } from "./period";

export const WEB_EVENTS = ["page_view", "page_engaged", "intake_attempt"] as const;

export const WEB_COLUMNS = [
  "id",
  "ts",
  "event_name",
  "session_id",
  "user_id",
  ...["visitor_id", "identity", "path", "ref_host", "utm_source", "utm_medium", "utm_campaign", "device", "country", "seconds", "scroll_pct", "surface", "input_kind", "outcome", "reason"].map(
    (k) => `${k}:params->>${k}`,
  ),
].join(", ");

export interface AccountRow {
  id: string;
  email: string | null;
  plan: string | null;
  created_at: string;
  last_login_at: string | null;
}

export interface OtherTraffic {
  botViews: number;
  internalViews: number;
  /** Rows with a missing / unknown `traffic` tag: neither human nor hidden. */
  unclassifiedViews: number;
  internalAttempts: number;
  botReasons: { reason: string; count: number }[] | null;
}

export interface AccountStats {
  total: number;
  internalTotal: number;
  created: number;
  internalCreated: number;
  plans: { plan: string; count: number }[];
}

export interface FunnelStep {
  key: "visit" | "attempt" | "completed" | "checkout" | "paid";
  label: string;
  unit: string;
  count: number | null;
}

export interface TrafficReport {
  period: TrafficPeriod;
  generatedAt: string;
  /** First event ever recorded (null = tracking has not started). */
  trackingSince: Read<string | null>;
  web: Read<WebTraffic>;
  other: Read<OtherTraffic>;
  accounts: Read<AccountStats>;
  submissions: Read<SubmissionsReport>;
  payments: Read<{ window: PaymentTotals; allTime: PaymentTotals }>;
  checkouts: Read<number>;
  funnel: FunnelStep[];
}

export interface SalesData {
  accounts: AccountRow[];
  guests: GuestSaleRow[];
  orders: OrderSaleRow[];
  payments: Payment[];
}

/** Accounts + every sale, classified. Shared with the customers loader. */
export async function loadSales(db: AdminDb, adminEmail: string | null): Promise<{ accounts: Read<AccountRow[]>; sales: Read<SalesData> }> {
  const [accounts, revenue, guests, orders] = await Promise.all([
    readAll<AccountRow>((c) => db.from("app_users").select("id, email, plan, created_at, last_login_at", c).order("created_at", { ascending: true }).order("id", { ascending: true })),
    readAll<RevenueRow>((c) =>
      db
        .from("revenue_events")
        .select("id, ts, user_id, stripe_event_id, gross_aud_cents, kind, session_id:detail->>session_id, email:detail->>email, original_created:detail->>original_created, sale_session_id:detail->>sale_session_id, sale_event_id:detail->>sale_event_id", c)
        .order("id", { ascending: true }),
    ),
    readAll<GuestSaleRow>((c) =>
      db.from("guest_analyses").select("id, created_at, email, status, paid_amount_aud_cents, stripe_session_id, stripe_payment_intent", c).order("created_at", { ascending: true }).order("id", { ascending: true }),
    ),
    readAll<OrderSaleRow>((c) =>
      db
        .from("report_orders")
        .select("id, created_at, paid_at, user_id, product_sku, amount_aud, status, stripe_session_id, stripe_payment_intent_id", c)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
    ),
  ]);
  const failed = Object.entries({ app_users: accounts, revenue_events: revenue, guest_analyses: guests, report_orders: orders }).find(([, r]) => r.state !== "ok");
  if (accounts.state !== "ok" || revenue.state !== "ok" || guests.state !== "ok" || orders.state !== "ok") {
    const r = failed?.[1];
    return { accounts, sales: { state: "unavailable", error: `${failed?.[0]}: ${r?.state === "unavailable" ? r.error : "table missing"}` } };
  }
  const emails = new Map(accounts.value.map((a) => [a.id, a.email]));
  const payments = buildPayments({
    revenue: revenue.value,
    guests: guests.value,
    orders: orders.value,
    emailOf: (id) => emails.get(id) ?? null,
    flag: (e) => flagForEmail(e, adminEmail),
  });
  return { accounts, sales: ok({ accounts: accounts.value, guests: guests.value, orders: orders.value, payments }) };
}

async function loadTrackingSince(db: AdminDb): Promise<Read<string | null>> {
  const r = await readFirst<{ ts: string }>(db.from("analytics_events").select("ts").eq("source", "web").in("event_name", WEB_EVENTS).order("ts", { ascending: true }).limit(1));
  return r.state === "ok" ? ok(r.value?.ts ?? null) : r;
}

async function readFirst<T>(q: ReturnType<AdminDb["from"]>): Promise<Read<T | null>> {
  try {
    const { data, error } = await q;
    if (error) return { state: "unavailable", error: String((error as { message?: string }).message ?? "error").slice(0, 160) };
    return ok(((Array.isArray(data) ? data : []) as T[])[0] ?? null);
  } catch (e) {
    return { state: "unavailable", error: e instanceof Error ? e.message.slice(0, 160) : "error" };
  }
}

const BOT_REASON_ROWS = 20_000;

async function loadOther(db: AdminDb, p: TrafficPeriod): Promise<Read<OtherTraffic>> {
  const base = (event: string) =>
    db.from("analytics_events").select("id", { count: "exact", head: true }).eq("source", "web").eq("event_name", event).gte("ts", p.from).lt("ts", p.until);
  const [all, human, bot, internal, internalAttempts] = await Promise.all([
    countRows(base("page_view")),
    countRows(base("page_view").eq("params->>traffic", "human")),
    countRows(base("page_view").eq("params->>traffic", "bot")),
    countRows(base("page_view").eq("params->>traffic", "internal")),
    countRows(base("intake_attempt").eq("params->>traffic", "internal")),
  ]);
  for (const r of [all, human, bot, internal, internalAttempts]) if (r.state !== "ok") return r;
  const n = (r: Read<number>) => (r.state === "ok" ? r.value : 0);
  let botReasons: OtherTraffic["botReasons"] = [];
  if (n(bot) > 0) {
    const rows = await readAll<{ reason: string | null }>(
      (c) =>
        db
          .from("analytics_events")
          .select("id, reason:params->>bot_reason", c)
          .eq("source", "web")
          .eq("event_name", "page_view")
          .eq("params->>traffic", "bot")
          .gte("ts", p.from)
          .lt("ts", p.until)
          .order("ts", { ascending: true })
          .order("id", { ascending: true }),
      BOT_REASON_ROWS,
    );
    if (rows.state !== "ok") botReasons = null;
    else {
      const m = new Map<string, number>();
      for (const r of rows.value) m.set(r.reason ?? "not recorded", (m.get(r.reason ?? "not recorded") ?? 0) + 1);
      botReasons = [...m].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
    }
  }
  return ok({
    botViews: n(bot),
    internalViews: n(internal),
    unclassifiedViews: Math.max(0, n(all) - n(human) - n(bot) - n(internal)),
    internalAttempts: n(internalAttempts),
    botReasons,
  });
}

export function accountStats(rows: readonly AccountRow[], period: Pick<TrafficPeriod, "from" | "until">, adminEmail: string | null): AccountStats {
  const from = Date.parse(period.from);
  const until = Date.parse(period.until);
  const out: AccountStats = { total: 0, internalTotal: 0, created: 0, internalCreated: 0, plans: [] };
  const plans = new Map<string, number>();
  for (const a of rows) {
    const at = Date.parse(a.created_at);
    if (at >= until) continue;
    const fresh = at >= from;
    if (flagForEmail(a.email, adminEmail)) {
      out.internalTotal += 1;
      if (fresh) out.internalCreated += 1;
      continue;
    }
    out.total += 1;
    if (fresh) out.created += 1;
    plans.set(a.plan ?? "free", (plans.get(a.plan ?? "free") ?? 0) + 1);
  }
  out.plans = [...plans].map(([plan, count]) => ({ plan, count })).sort((a, b) => b.count - a.count || a.plan.localeCompare(b.plan));
  return out;
}

interface CheckoutEvent {
  user_id: string | null;
  session_id: string | null;
  event_id: string;
  event_name: string;
  qa: string | null;
  kind: string | null;
}

/** Checkouts a customer opened: report orders + plan / pack Pay clicks (those write no order row). */
export function countCheckouts(sales: SalesData, events: readonly CheckoutEvent[], period: Pick<TrafficPeriod, "from" | "until">, adminEmail: string | null): number {
  const inWindow = (iso: string) => Date.parse(iso) >= Date.parse(period.from) && Date.parse(iso) < Date.parse(period.until);
  const emails = new Map(sales.accounts.map((a) => [a.id, a.email]));
  const internalUser = (id: string) => flagForEmail(emails.get(id), adminEmail) !== null;
  let n = sales.guests.filter((g) => inWindow(g.created_at) && !flagForEmail(g.email, adminEmail)).length;
  n += sales.orders.filter((o) => inWindow(o.created_at) && Number(o.amount_aud ?? 0) > 0 && !(o.user_id && internalUser(o.user_id))).length;
  const actors = new Set<string>();
  for (const e of events) {
    if (e.kind !== "plan" && e.kind !== "pack") continue;
    if (isInternalEvent({ event_name: e.event_name, user_id: e.user_id, params: { qa: e.qa === "true" } }, internalUser)) continue;
    actors.add(e.user_id ?? e.session_id ?? e.event_id);
  }
  return n + actors.size;
}

/** Reports that reached the customer, in full or in part. */
export function delivered(s: SubmissionsReport): number {
  return s.totals.byStatus.done + s.totals.byStatus.partial;
}

export function buildFunnel(r: Pick<TrafficReport, "web" | "submissions" | "checkouts" | "payments">): FunnelStep[] {
  const web = r.web.state === "ok" ? r.web.value : null;
  return [
    { key: "visit", label: "Visited", unit: "visitor-days", count: web?.visitorDays ?? null },
    { key: "attempt", label: "Tried an analysis or form", unit: "visitor-days", count: web?.attemptVisitorDays ?? null },
    // From the report tables: the `completed` event exists only for the few
    // forms that answer at once, never for /analyze or a paid report.
    { key: "completed", label: "Got their report", unit: "reports", count: r.submissions.state === "ok" ? delivered(r.submissions.value) : null },
    { key: "checkout", label: "Opened checkout", unit: "checkouts", count: r.checkouts.state === "ok" ? r.checkouts.value : null },
    { key: "paid", label: "Paid", unit: "payments", count: r.payments.state === "ok" ? r.payments.value.window.paid : null },
  ];
}

const NO_DB: Read<never> = { state: "unavailable", error: "the database is not configured" };

export async function loadTrafficReport(
  db: AdminDb | null,
  opts: { period: TrafficPeriod; adminEmail?: string | null; now?: Date },
): Promise<TrafficReport> {
  const { period } = opts;
  const adminEmail = opts.adminEmail ?? null;
  const generatedAt = (opts.now ?? new Date()).toISOString();
  if (!db) {
    const parts = { web: NO_DB, submissions: NO_DB, checkouts: NO_DB, payments: NO_DB };
    return { period, generatedAt, trackingSince: NO_DB, other: NO_DB, accounts: NO_DB, ...parts, funnel: buildFunnel(parts) };
  }

  const [trackingSince, webRows, other, { accounts, sales }, submissionsRaw, checkoutEvents] = await Promise.all([
    loadTrackingSince(db),
    readAll<WebEventRow>((c) =>
      db
        .from("analytics_events")
        .select(WEB_COLUMNS, c)
        .eq("source", "web")
        .in("event_name", WEB_EVENTS)
        .eq("params->>traffic", "human")
        .gte("ts", period.from)
        .lt("ts", period.until)
        .order("ts", { ascending: true })
        .order("id", { ascending: true }),
    ),
    loadOther(db, period),
    loadSales(db, adminEmail),
    loadSubmissionsReport(db as unknown as SubmissionsClient, {
      period: { range: period.range === "30d" ? "30d" : "7d", from: period.from, to: period.until, label: period.label, weekStart: null },
      adminEmail,
      now: opts.now,
    }),
    readAll<CheckoutEvent>((c) =>
      db
        .from("analytics_events")
        .select("id, event_id, event_name, user_id, session_id, qa:params->>qa, kind:params->>kind", c)
        .eq("event_name", "checkout_started")
        .gte("ts", period.from)
        .lt("ts", period.until)
        .order("ts", { ascending: true })
        .order("id", { ascending: true }),
    ),
  ]);

  // Tracking that never started, or began after the window closed, is "no data", not zero visits.
  const started = trackingSince.state === "ok" && trackingSince.value !== null && Date.parse(trackingSince.value) < Date.parse(period.until);
  let web: Read<WebTraffic>;
  if (trackingSince.state !== "ok") web = trackingSince;
  else if (!started) web = { state: "not_enabled" };
  else if (webRows.state !== "ok") web = webRows;
  else {
    const internalIds = new Set(accounts.state === "ok" ? accounts.value.filter((a) => flagForEmail(a.email, adminEmail)).map((a) => a.id) : []);
    web = ok(aggregateWebTraffic(webRows.value.filter((r) => !(r.user_id && internalIds.has(r.user_id))), period));
  }

  // A failed or truncated source table makes the submissions count wrong, not smaller.
  const badSource = submissionsRaw.warnings.find((w) => !w.startsWith("ai_runs") && !w.startsWith("projects"));
  const submissions: Read<SubmissionsReport> = badSource ? { state: "unavailable", error: badSource } : ok(submissionsRaw);

  const payments: TrafficReport["payments"] = sales.state === "ok" ? ok({ window: paymentTotals(sales.value.payments, period), allTime: paymentTotals(sales.value.payments, { from: "1970-01-01T00:00:00Z", until: period.until }) }) : sales;
  const checkouts: Read<number> = sales.state !== "ok" ? sales : checkoutEvents.state !== "ok" ? checkoutEvents : ok(countCheckouts(sales.value, checkoutEvents.value, period, adminEmail));

  return {
    period,
    generatedAt,
    trackingSince,
    web,
    other: trackingSince.state === "ok" && !started ? { state: "not_enabled" } : other,
    accounts: accounts.state === "ok" ? ok(accountStats(accounts.value, period, adminEmail)) : accounts,
    submissions,
    payments,
    checkouts,
    funnel: buildFunnel({ web, submissions, checkouts, payments }),
  };
}
