"use client";

// G37 Lane A item 5 — the success page's live hand-off.
//
// Stripe redirects the buyer to
// `/one-click-report/success?order=<guest order id>&session_id=<cs_…>`.
// This island polls GET /api/guest-analysis/status/<order>?session_id=…; the
// route checks the session id against the order row server-side and, once
// the runner has handed the order to the report job, returns the signed
// `/analyze/<id>?t=…` link. We then move the buyer onto that page — the live
// stage timeline with its ETA. A refunded / failed order gets a plain
// message instead; after POLL_GIVE_UP_MS we stop polling and point at the
// e-mail (the receipt carries the same progress link).

import { useEffect, useState } from "react";
import { FULL_REPORT_WAIT_MINUTES } from "@/lib/pricing/full-report-offer";

export const POLL_INTERVAL_MS = 4_000;
export const POLL_GIVE_UP_MS = 12 * 60_000;

export interface GuestOrderStatus {
  status?: string;
  verified?: boolean;
  handedOff?: boolean;
  reportUrl?: string | null;
  refunded?: boolean;
}

export type GuestOrderPhase =
  | "confirming" // waiting for the Stripe webhook
  | "starting" // paid, runner preparing the hand-off
  | "redirect" // handed off → go to the live timeline
  | "refunded"
  | "failed"
  | "email"; // stopped polling (unverified, gave up, or delivered without a link)

/** Pure: what the island shows for the latest poll answer. */
export function guestOrderPhase(s: GuestOrderStatus | null, elapsedMs: number): GuestOrderPhase {
  if (s?.refunded || s?.status === "refunded") return "refunded";
  if (s?.status === "failed") return "failed";
  if (s?.verified && typeof s.reportUrl === "string" && s.reportUrl.startsWith("/analyze/")) return "redirect";
  if (s && s.verified === false) return "email";
  if (s?.status === "delivered") return "email";
  if (elapsedMs >= POLL_GIVE_UP_MS) return "email";
  if (s && (s.status === "paid" || s.status === "analyzing")) return "starting";
  return "confirming";
}

const COPY: Record<GuestOrderPhase, { title: string; body: string }> = {
  confirming: {
    title: "Confirming your payment…",
    body: "Stripe is confirming the payment. This usually takes a few seconds.",
  },
  starting: {
    title: "Starting your Full Business Report…",
    body: "We are handing your input to the report writer. You will move to the live progress page in a moment.",
  },
  redirect: {
    title: "Opening the live progress page…",
    body: "Your report is being written. The progress page shows each stage as it finishes.",
  },
  refunded: {
    title: "We could not write this report — you have been refunded",
    body: "Something went wrong while generating your report, so we refunded the payment in full. The refund e-mail has the details; it can take 5–10 business days to reach your card.",
  },
  failed: {
    title: "Your report hit a problem",
    body: "We have been alerted and will either finish the report or refund you. You do not need to pay again.",
  },
  email: {
    title: "Your report is on its way by e-mail",
    body: "Your receipt e-mail links to the live progress page, and the finished report arrives as a PDF. You can safely close this page.",
  },
};

export function GuestOrderProgressView({ phase }: { phase: GuestOrderPhase }) {
  const copy = COPY[phase];
  const busy = phase === "confirming" || phase === "starting" || phase === "redirect";
  const tone =
    phase === "refunded" || phase === "failed"
      ? "border-amber-300 bg-amber-50"
      : "border-line bg-surface-raised";
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="guest-order-progress"
      data-phase={phase}
      className={`mx-auto w-full max-w-xl rounded-xl border p-5 text-left shadow-sm ${tone}`}
    >
      <div className="flex items-start gap-3">
        {busy ? (
          <span
            aria-hidden
            className="mt-1 inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary/30 border-t-primary motion-reduce:animate-none"
          />
        ) : null}
        <div className="min-w-0">
          <p className="font-semibold text-primary">{copy.title}</p>
          <p className="mt-1 text-sm text-muted">{copy.body}</p>
          {phase !== "refunded" && phase !== "failed" ? (
            <p className="mt-2 text-sm text-primary" data-testid="guest-order-eta">
              Estimated wait: about {FULL_REPORT_WAIT_MINUTES.typical} minutes, at most {FULL_REPORT_WAIT_MINUTES.max}.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function GuestOrderProgress({ orderId, sessionId }: { orderId: string; sessionId: string }) {
  const [phase, setPhase] = useState<GuestOrderPhase>("confirming");

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const started = Date.now();
    const url = `/api/guest-analysis/status/${encodeURIComponent(orderId)}?session_id=${encodeURIComponent(sessionId)}`;

    async function tick() {
      let s: GuestOrderStatus | null = null;
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (res.ok) s = (await res.json()) as GuestOrderStatus;
      } catch {
        s = null; // transient — keep polling
      }
      if (stopped) return;
      const next = guestOrderPhase(s, Date.now() - started);
      setPhase(next);
      if (next === "redirect" && s?.reportUrl) {
        window.location.assign(s.reportUrl);
        return;
      }
      if (next === "confirming" || next === "starting") {
        timer = setTimeout(tick, POLL_INTERVAL_MS);
      }
    }
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [orderId, sessionId]);

  return <GuestOrderProgressView phase={phase} />;
}
