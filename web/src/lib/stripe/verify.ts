// Stripe webhook signature verification + idempotency helpers.
//
// Extracted so both /api/stripe/webhook and any future webhook endpoint can
// share signature-checking + duplicate-event protection via stripe_webhook_events.

import "server-only";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { getSupabaseAdmin } from "@/lib/supabase";

/** 5 minutes — matches Stripe's own default replay-window recommendation. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Verify a Stripe webhook signature and return the parsed event. Returns null
 * when the signature is invalid, the secret is missing, or the payload is
 * outside the 5-minute replay window.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string,
): Stripe.Event | null {
  const stripe = getStripe();
  if (!stripe) return null;

  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return null;

  try {
    return stripe.webhooks.constructEvent(
      rawBody,
      signature,
      secret,
      WEBHOOK_TOLERANCE_SECONDS,
    );
  } catch (err) {
    // Message only: the Stripe error object carries the full payload and
    // signature header, i.e. buyer details, into the log.
    console.error("[blockid:stripe:verify] signature verification failed", err instanceof Error ? err.message.split("\n")[0] : String(err));
    return null;
  }
}

/**
 * Record a Stripe webhook event in stripe_webhook_events. Returns:
 *  - { duplicate: true }  – event.id already exists (caller should ack + return).
 *  - { duplicate: false } – row inserted; caller should process the event.
 *
 *  - { duplicate: false, inProgress: true } – claimed by another delivery that
 *    has not finished; the caller answers 5xx so Stripe tries again.
 *
 * The primary key stops two concurrent deliveries both claiming the event. A
 * claim left unprocessed for STALE_CLAIM_MINUTES belongs to a process that died
 * mid-handler, and the next delivery takes it over (G42) — before that, its
 * retry was acked as a duplicate and the paid event was lost.
 */
export const STALE_CLAIM_MINUTES = 10;

export async function claimWebhookEvent(
  event: Pick<Stripe.Event, "id" | "type">,
): Promise<{ duplicate: boolean; inProgress?: boolean }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { duplicate: false };

  const { data, error } = await supabase
    .from("stripe_webhook_events")
    .insert({ id: event.id, type: event.type })
    .select("id");

  if (error) {
    // 23505 = unique_violation → this event was claimed before.
    if (error.code === "23505") return resolveExistingClaim(supabase, event.id);
    console.error("[blockid:stripe:verify] claimWebhookEvent failed", error);
    // Fail open so we don't drop a real event on a transient DB error.
    return { duplicate: false };
  }

  return { duplicate: !data || data.length === 0 };
}

async function resolveExistingClaim(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  eventId: string,
): Promise<{ duplicate: boolean; inProgress?: boolean }> {
  const { data: row, error } = await supabase.from("stripe_webhook_events").select("processed_at").eq("id", eventId).maybeSingle();
  if (error) {
    console.error("[blockid:stripe:verify] claim look-up failed", { eventId, message: error.message });
    return { duplicate: false, inProgress: true };
  }
  if (row?.processed_at) return { duplicate: true };
  const now = Date.now();
  const { data: taken, error: takeErr } = await supabase
    .from("stripe_webhook_events")
    .update({ received_at: new Date(now).toISOString() })
    .eq("id", eventId)
    .is("processed_at", null)
    .lt("received_at", new Date(now - STALE_CLAIM_MINUTES * 60_000).toISOString())
    .select("id");
  if (!takeErr && Array.isArray(taken) && taken.length > 0) {
    console.warn("[blockid:stripe:verify] re-running an event whose first handler never finished", { eventId });
    return { duplicate: false };
  }
  return { duplicate: false, inProgress: true };
}

/** Mark a webhook event as fully processed (or failed with an error). */
export async function markWebhookEventProcessed(
  eventId: string,
  error?: string,
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  await supabase
    .from("stripe_webhook_events")
    .update({
      processed_at: new Date().toISOString(),
      error: error ?? null,
    })
    .eq("id", eventId);
}

/**
 * G37 F1-1. A handler throws this when it must be RE-RUN on Stripe's retry
 * (nothing durable happened yet — e.g. the guest order's pending→paid update
 * failed). The route then releases the claim instead of marking the event
 * processed: otherwise the retry hits the stripe_webhook_events row in
 * claimWebhookEvent (23505 → duplicate → 200) and is silently swallowed.
 */
export class RetryableWebhookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableWebhookError";
  }
}

/**
 * Drop an unprocessed claim so Stripe's next delivery of the same event is
 * processed again. Only a row that was never marked processed is removed.
 * Returns false when the release failed (the caller still answers 5xx; the
 * guest paid-order sweep is the backstop).
 */
export async function releaseWebhookEvent(eventId: string): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;
  const { error } = await supabase
    .from("stripe_webhook_events")
    .delete()
    .eq("id", eventId)
    .is("processed_at", null);
  if (error) {
    console.error("[blockid:stripe:verify] releaseWebhookEvent failed", { eventId, message: error.message });
    return false;
  }
  return true;
}
