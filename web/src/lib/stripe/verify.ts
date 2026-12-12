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
    console.error("[blockid:stripe:verify] signature verification failed", err);
    return null;
  }
}

/**
 * Record a Stripe webhook event in stripe_webhook_events. Returns:
 *  - { duplicate: true }  – event.id already exists (caller should ack + return).
 *  - { duplicate: false } – row inserted; caller should process the event.
 *
 * Uses INSERT … ON CONFLICT DO NOTHING so two concurrent deliveries can't both
 * claim the event.
 */
export async function claimWebhookEvent(
  event: Pick<Stripe.Event, "id" | "type">,
): Promise<{ duplicate: boolean }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { duplicate: false };

  const { data, error } = await supabase
    .from("stripe_webhook_events")
    .insert({ id: event.id, type: event.type })
    .select("id");

  if (error) {
    // 23505 = unique_violation → duplicate delivery.
    if (error.code === "23505") return { duplicate: true };
    console.error("[blockid:stripe:verify] claimWebhookEvent failed", error);
    // Fail open so we don't drop a real event on a transient DB error.
    return { duplicate: false };
  }

  return { duplicate: !data || data.length === 0 };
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
