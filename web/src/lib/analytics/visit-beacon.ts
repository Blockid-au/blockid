// Browser half of the first-party visit count (G42-A). Sends to
// /api/visit; the server decides what is stored. No cookie, no storage, no
// React here so the logic is tested without a DOM.

import type { CLIENT_INTAKE_KINDS, CLIENT_INTAKE_OUTCOMES, CLIENT_INTAKE_REASONS, CLIENT_INTAKE_SURFACES } from "./intake-surfaces";

export const VISIT_ENDPOINT = "/api/visit";
const MAX_SECONDS_PER_PAGE = 1_800;
/** Until then the page may be a loading skeleton, which is short and would read as "scrolled to the end". */
export const SETTLE_MS = 1_500;

/** Fire-and-forget; survives the page being closed. Never throws. */
export function sendVisit(body: Record<string, unknown>): void {
  try {
    const auto = typeof navigator !== "undefined" && navigator.webdriver ? { w: 1 } : {};
    const json = JSON.stringify({ ...body, ...auto });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(VISIT_ENDPOINT, json)) return;
    if (typeof fetch === "function") void fetch(VISIT_ENDPOINT, { method: "POST", body: json, keepalive: true }).catch(() => {});
  } catch {
    /* counting a visit must never break a page */
  }
}

type OneOf<T extends readonly string[]> = T[number];

/** What only the page knows: the visitor pressed the button, or the page itself refused. Never the input. */
export function reportIntake(event: {
  surface: OneOf<typeof CLIENT_INTAKE_SURFACES>;
  kind: OneOf<typeof CLIENT_INTAKE_KINDS>;
  outcome: OneOf<typeof CLIENT_INTAKE_OUTCOMES>;
  reason?: OneOf<typeof CLIENT_INTAKE_REASONS>;
}): void {
  sendVisit({ k: "intake", ...event });
}

/** `deck` for a file, `website` for a lone address, else `text`. */
export function intakeKindOf(sub: { file?: unknown; url?: string | null; text?: string | null }): OneOf<typeof CLIENT_INTAKE_KINDS> {
  if (sub.file) return "deck";
  const t = sub.text?.trim() ?? "";
  if (sub.url && (!t || t === sub.url.trim())) return "website";
  if (!t) return "unknown";
  return /^(https?:\/\/)?[^\s/@]+\.[a-z]{2,}(\/\S*)?$/i.test(t) ? "website" : "text";
}

/** Host name of the page that linked here; the rest of that address is never sent. */
export function refHostOf(referrer: string): string | null {
  try {
    return referrer ? new URL(referrer).hostname : null;
  } catch {
    return null;
  }
}

export interface PageMetrics {
  now(): number;
  visible(): boolean;
  /** 0–100: how far down the page the bottom of the window is. */
  scrollPct(): number;
  send(body: Record<string, unknown>): void;
}

/**
 * Counts visible time and scroll depth of the current page. Each time the
 * page is hidden or left it sends the seconds since the last send, so rows of
 * one page ADD UP (sum `seconds`, take the maximum `scroll_pct`); a tab that
 * is killed in the background has already reported.
 */
export class VisitTracker {
  private path: string | null = null;
  private since: number | null = null;
  private pending = 0;
  private sent = 0;
  private depth = 0;
  private viewedAt = 0;

  constructor(private readonly env: PageMetrics) {}

  view(path: string, extra: Record<string, unknown> = {}): void {
    this.report(); // of the page just left, whose DOM is already gone
    this.path = path;
    this.viewedAt = this.env.now();
    this.pending = this.sent = this.depth = 0;
    this.since = this.env.visible() ? this.env.now() : null;
    this.env.send({ k: "view", p: path, ...extra });
  }

  scrolled(): void {
    if (this.env.now() - this.viewedAt < SETTLE_MS) return;
    this.depth = Math.max(this.depth, Math.min(100, Math.max(0, Math.round(this.env.scrollPct()))));
  }

  visibility(): void {
    if (this.env.visible()) this.since ??= this.env.now();
    else this.flush();
  }

  /** The page is being hidden or closed. */
  flush(): void {
    this.scrolled();
    this.report();
  }

  private report(): void {
    if (this.since !== null) {
      this.pending += Math.max(0, this.env.now() - this.since) / 1000;
      this.since = null;
    }
    const seconds = Math.min(Math.round(this.pending), MAX_SECONDS_PER_PAGE - this.sent);
    if (this.path === null || seconds < 1) return;
    this.sent += seconds;
    this.pending = 0;
    this.env.send({ k: "engaged", p: this.path, s: seconds, d: this.depth });
  }
}
