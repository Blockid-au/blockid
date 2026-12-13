"use client";

// G37 review F1-3 — keep the success page's capability out of the URL.
//
// `/one-click-report/success?order=<id>&session_id=<cs_…>` is, together, the
// key that unlocks the signed report link (GET /api/guest-analysis/status).
// The GA4 bootstrap already strips both from page_location
// (lib/security/inline-scripts.ts); this island additionally takes them OUT
// of the address bar once read — so they are not in later GA hits, the
// browser history entry, a copied link or a screenshot — and keeps them in
// sessionStorage (this tab only) so a reload still shows the live progress.

import { useEffect, useState } from "react";
import { GuestOrderProgress } from "./guest-order-progress";

export const GUEST_ORDER_STASH_KEY = "blockid:guest-order:v1";
/** The two params this page consumes (the GA redaction list covers them too). */
export const GUEST_ORDER_URL_PARAMS = ["order", "session_id"] as const;

// Mirrors the server page's checks (session-binding.ts is server-only).
const ORDER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

export interface GuestOrderRef {
  order: string;
  session: string;
}

export function isGuestOrderRef(v: unknown): v is GuestOrderRef {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return typeof r.order === "string" && ORDER_RE.test(r.order) && typeof r.session === "string" && SESSION_RE.test(r.session);
}

/** The order the tab stashed earlier (reload), or null. Never throws. */
export function readGuestOrderStash(storage: Pick<Storage, "getItem"> | null | undefined): GuestOrderRef | null {
  try {
    const raw = storage?.getItem(GUEST_ORDER_STASH_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isGuestOrderRef(parsed) ? { order: parsed.order, session: parsed.session } : null;
  } catch {
    return null;
  }
}

/** `href` without the consumed params (everything else — utm_*, hash — kept). */
export function cleanSuccessUrl(href: string): string {
  const u = new URL(href);
  for (const k of GUEST_ORDER_URL_PARAMS) u.searchParams.delete(k);
  return `${u.pathname}${u.search}${u.hash}`;
}

/** The browser surface the island touches (a stub in the colocated suite). */
export interface GuestOrderWindow {
  location: { href: string };
  history: { replaceState(data: unknown, unused: string, url?: string | null): void };
  sessionStorage?: Pick<Storage, "getItem" | "setItem"> | null;
}

function storageOf(w: GuestOrderWindow): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return w.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * After mount: a fresh redirect (`initial` from the URL) is stashed and the
 * params are removed from the address bar; a reload (no params) is resumed
 * from the stash. Returns the order to show, or null. Never throws.
 */
export function adoptGuestOrder(initial: GuestOrderRef | null, w: GuestOrderWindow): GuestOrderRef | null {
  const store = storageOf(w);
  if (initial) {
    try {
      store?.setItem(GUEST_ORDER_STASH_KEY, JSON.stringify(initial));
    } catch {
      /* private mode: the live view still works until the tab reloads */
    }
    try {
      const u = new URL(w.location.href);
      const clean = cleanSuccessUrl(u.href);
      if (clean !== `${u.pathname}${u.search}${u.hash}`) w.history.replaceState(null, "", clean);
    } catch {
      /* never block the live view on the URL tidy-up */
    }
    return initial;
  }
  return readGuestOrderStash(store);
}

export function GuestOrderLive({ initial }: { initial: GuestOrderRef | null }) {
  const [live, setLive] = useState<GuestOrderRef | null>(initial);

  useEffect(() => {
    const adopted = adoptGuestOrder(initial, window);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- post-hydration read of sessionStorage (reload path); a lazy initialiser would mismatch the server render
    if (!initial && adopted) setLive(adopted);
  }, [initial]);

  return live ? <GuestOrderProgress orderId={live.order} sessionId={live.session} /> : null;
}
