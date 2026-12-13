// Ongoing subscription reminders — G38 (2026-12-13), prepared for ACL
// s 48E (Unfair Trading Practices Act 2026, in force 1 July 2027).
//
// s 48E lets regulations prescribe ongoing notices; none were made as at
// July 2026. The exposure-draft schedule was: before each annual renewal,
// and at least every six months for indefinite (monthly) subscriptions.
// BlockID prepares exactly that:
//   * annual plans  → one e-mail ~30 days before each renewal;
//   * monthly plans → one e-mail every 182 days since the start (or the
//     last such reminder).
// The cron that uses this ships in DRY-RUN; set
// SUBSCRIPTION_RENEWAL_REMINDERS=send to deliver (founder decision, or when
// the regulations are made — at the latest before 1 July 2027).

import type { SubscriptionCharge } from "./subscription-charge";
import { formatAud } from "@/lib/plans/trial-copy";

export const ANNUAL_NOTICE_DAYS = 30;
export const PERIODIC_NOTICE_DAYS = 182;
const DAY = 86_400;

export interface HistoryEntry {
  event?: string;
  at?: string;
  [k: string]: unknown;
}

export type ReminderKind = "annual_renewal" | "periodic";

export interface DueReminder {
  kind: ReminderKind;
  /** History event key — unique per renewal (annual) or per send (periodic). */
  key: string;
}

/**
 * Pure decision: is a reminder due now? `nowSec` is unix seconds.
 * Annual: the renewal is 29–31 days away and this renewal was not yet
 * reminded. Monthly: 182+ days since the later of the start date and the
 * last periodic reminder.
 */
export function reminderDue(
  charge: SubscriptionCharge | null,
  history: readonly HistoryEntry[],
  nowSec: number,
): DueReminder | null {
  if (!charge || charge.status !== "active" || charge.cancelAtPeriodEnd) return null;
  if (charge.interval === "year") {
    if (!charge.periodEnd) return null;
    const daysOut = (charge.periodEnd - nowSec) / DAY;
    if (daysOut < ANNUAL_NOTICE_DAYS - 1 || daysOut > ANNUAL_NOTICE_DAYS + 1) return null;
    const key = `renewal_reminder_${charge.periodEnd}`;
    return history.some((h) => h?.event === key) ? null : { kind: "annual_renewal", key };
  }
  if (charge.interval === "month") {
    const lastPeriodic = history
      .filter((h) => h?.event === "subscription_periodic_reminder" && typeof h.at === "string")
      .map((h) => Date.parse(h.at as string) / 1000)
      .filter((n) => Number.isFinite(n))
      .reduce((a, b) => Math.max(a, b), 0);
    const since = Math.max(lastPeriodic, charge.startDate ?? 0);
    if (!since) return null;
    if ((nowSec - since) / DAY < PERIODIC_NOTICE_DAYS) return null;
    return { kind: "periodic", key: "subscription_periodic_reminder" };
  }
  return null;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

function dateFmt(sec: number | null): string {
  if (!sec) return "your next billing date";
  return new Date(sec * 1000).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Sydney" });
}

export interface ReminderEmail {
  subject: string;
  html: string;
}

/** The e-mail: what renews, when, for how much, and how to cancel online. */
export function renderSubscriptionReminder(args: {
  kind: ReminderKind;
  name: string;
  planName: string;
  charge: SubscriptionCharge;
}): ReminderEmail {
  const price = `${formatAud(args.charge.amountCents)} (inc. GST)`;
  const when = dateFmt(args.charge.periodEnd);
  const per = args.charge.interval === "year" ? "year" : "month";
  const subject =
    args.kind === "annual_renewal"
      ? `Your BlockID ${args.planName} plan renews on ${when} for ${price}`
      : `Reminder: your BlockID ${args.planName} subscription renews every ${per}`;
  const lead =
    args.kind === "annual_renewal"
      ? `Your BlockID ${args.planName} subscription renews automatically on ${when}, and your card on file will be charged ${price} for another year.`
      : `This is your regular reminder that you have a BlockID ${args.planName} subscription. It renews automatically every ${per} for ${price}; the next charge is on ${when}.`;
  const html = `<!DOCTYPE html><html><body style="font-family:-apple-system,Segoe UI,sans-serif;color:#1e293b;">
  <div style="max-width:560px;margin:24px auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;">
    <h1 style="margin:0 0 12px;font-size:20px;">${esc(subject)}</h1>
    <p>Hi ${esc(args.name)},</p>
    <p>${esc(lead)}</p>
    <p>Nothing to do if you want to keep it. To stop it, cancel online any time before ${esc(when)} from Billing — no reason needed and no notice period. You keep access until the end of the period you have paid for.</p>
    <p><a href="https://blockid.au/workspace/billing" style="display:inline-block;background:#3b82f6;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Manage or cancel →</a></p>
    <p style="color:#64748b;font-size:12px;">Refund policy: https://blockid.au/legal/terms#refunds. Your Australian Consumer Law rights are not affected.</p>
  </div></body></html>`;
  return { subject, html };
}
