// Price-change notice — G38 subscription readiness (2026-12-13).
//
// Terms clause 4 promises at least 30 days' notice, by e-mail, before a new
// price applies at a subscriber's next renewal, and that a subscriber who
// cancels before then is never charged the changed price. Under the ACL
// subscription rules (ss 48B–48F, from 1 July 2027) a price change is also
// something the customer must be told about clearly. This module is the one
// wording and the one 30-day rule; /api/cron/price-change-notice sends it.

import { formatAud } from "@/lib/plans/trial-copy";

export const PRICE_NOTICE_MIN_DAYS = 30;
const DAY = 86_400;

/** True when `effectiveFromSec` is at least 30 full days after `nowSec`. */
export function priceNoticeLeadTimeOk(effectiveFromSec: number, nowSec: number): boolean {
  return Number.isFinite(effectiveFromSec) && effectiveFromSec - nowSec >= PRICE_NOTICE_MIN_DAYS * DAY;
}

/** History key so each subscriber is told about one change exactly once. */
export function priceNoticeKey(planId: string, effectiveFromSec: number): string {
  return `price_change_${planId}_${new Date(effectiveFromSec * 1000).toISOString().slice(0, 10)}`;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

function dateFmt(sec: number): string {
  return new Date(sec * 1000).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Sydney" });
}

export interface PriceChangeNoticeInput {
  name: string;
  planName: string;
  /** Current recurring amount (cents, inc. GST). */
  oldCents: number;
  /** New recurring amount (cents, inc. GST). */
  newCents: number;
  interval: "month" | "year";
  /** When the new price starts to apply (unix seconds). */
  effectiveFromSec: number;
}

export function renderPriceChangeNotice(a: PriceChangeNoticeInput): { subject: string; html: string; text: string } {
  const per = a.interval === "year" ? "year" : "month";
  const from = dateFmt(a.effectiveFromSec);
  const oldP = `${formatAud(a.oldCents)} per ${per}`;
  const newP = `${formatAud(a.newCents)} per ${per}`;
  const up = a.newCents > a.oldCents;
  const subject = `Price change: BlockID ${a.planName} will be ${newP} (inc. GST) from ${from}`;
  const lines = [
    `Hi ${a.name},`,
    `The price of your BlockID ${a.planName} subscription is changing from ${oldP} to ${newP} (both including GST). The new price applies from your first renewal on or after ${from}; until then you pay ${oldP}.`,
    up
      ? `If you are happy to continue, there is nothing to do. If not, cancel online before ${from} from Billing — no reason needed and no notice period — and you will never be charged the new price. You keep access until the end of the period you have already paid for.`
      : `There is nothing to do: the lower price applies automatically. You can still cancel online any time from Billing — no reason needed.`,
    `Refund policy: https://blockid.au/legal/terms#refunds. Your Australian Consumer Law rights are not affected.`,
  ];
  const html = `<!DOCTYPE html><html><body style="font-family:-apple-system,Segoe UI,sans-serif;color:#1e293b;">
  <div style="max-width:560px;margin:24px auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;">
    <h1 style="margin:0 0 12px;font-size:20px;">${esc(subject)}</h1>
    <p>${esc(lines[0])}</p>
    <p>${esc(lines[1])}</p>
    <p>${esc(lines[2])}</p>
    <p><a href="https://blockid.au/workspace/billing" style="display:inline-block;background:#3b82f6;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Manage or cancel →</a></p>
    <p style="color:#64748b;font-size:12px;">${esc(lines[3])}</p>
  </div></body></html>`;
  return { subject, html, text: lines.join("\n\n") };
}
