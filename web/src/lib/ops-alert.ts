// Ops alerts and operator notifications from the app — e-mail only.
//
// G40 (2026-12-24): the Telegram channel is gone. Every alert goes straight to
// ALERT_EMAIL / ADMIN_EMAIL through lib/ops-alert-email (the same SMTP
// transport the product uses). At most 30 an hour per process; never throws.
// The plain-node / shell counterpart is web/scripts/ops-alert-email.mjs.
import { isOpsAlertText, stripMarkdown } from "../../scripts/lib/ops-alert-dedup.mjs";

const MAX_PER_HOUR = 30;
let sentWindow: number[] = [];

/**
 * Mail one alert to the operator. true = delivered (or a repeat P2 held for
 * the daily digest); false = not configured, rate-limited or failed.
 * Under test it returns false without sending unless OPS_ALERT_EMAIL_TEST is
 * set (then mock `@/lib/ops-alert-email`).
 */
export async function sendOpsAlert(text: string): Promise<boolean> {
  if ((process.env.NODE_ENV === "test" || process.env.VITEST) && !process.env.OPS_ALERT_EMAIL_TEST) return false;
  const to = process.env.ALERT_EMAIL || process.env.ADMIN_EMAIL;
  if (!to) {
    console.error("[ops-alert] ALERT_EMAIL / ADMIN_EMAIL not set — alert not delivered");
    return false;
  }
  const now = Date.now();
  sentWindow = sentWindow.filter((t) => now - t < 3_600_000);
  if (sentWindow.length >= MAX_PER_HOUR) {
    console.error(`[ops-alert] over ${MAX_PER_HOUR} alerts/h — alert dropped`);
    return false;
  }
  sentWindow.push(now);
  try {
    const { sendOpsAlertEmail } = await import("@/lib/ops-alert-email");
    const plain = stripMarkdown(text);
    // O1 / L1-12: ops alerts are deduped per (kind, level, UTC day) — P2
    // repeats go to the daily digest; business notifications (new lead,
    // purchase, equity request) are never held.
    return await sendOpsAlertEmail({
      to,
      subject: `[blockid ops] ${plain.split("\n")[0].slice(0, 120)}`,
      text: plain,
      dedup: isOpsAlertText(plain),
    });
  } catch (err) {
    console.error("[ops-alert] e-mail failed:", err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * Protect dynamic text inside a marked-up alert (`*bold*`, `` `code` ``):
 * stripMarkdown() restores escaped characters literally, so a value such as
 * `snake_case` or `*.log` reaches the e-mail unchanged.
 */
export function mdEscape(s: string): string {
  return s.replace(/([_*`\[])/g, "\\$1");
}
