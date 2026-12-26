import { creditReceiptsEnabled, creditPurchasesPaused, fulfillCreditCheckout, preflightLegacyCreditPurchase, type LegacyCreditPurchaseProof } from "@/lib/stripe/credit-fulfillment";
import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { getStripe, isStripeConfigured, STRIPE_PRICE_MAP } from "@/lib/stripe";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase";
import { getPlan } from "@/lib/plans";
import { getPlansCached } from "@/lib/plans-db";
import {
  sendPaymentConfirmation,
  sendPaymentFailed,
  sendPaymentReceipt,
  sendCreditPurchaseConfirmation,
  sendSubscriptionCancelled,
} from "@/lib/email";
import { grantCredits, PLAN_CREDITS } from "@/lib/credits";
import {
  verifyWebhookSignature,
  claimWebhookEvent,
  markWebhookEventProcessed,
  releaseWebhookEvent,
  RetryableWebhookError,
} from "@/lib/stripe/verify";
import { FOUNDING_PROMO_END } from "@/lib/founding-promo";
import { emitEvent, emitEventSafe } from "@/lib/analytics/server";
import { isQaEmail } from "@/lib/analytics/events";
import {
  reconcileSubscriptionAddon,
  revokeAddonForCustomer,
} from "@/lib/stripe/addon-entitlements";
import { extendTimedGrant, invalidateTimedGrants } from "@/lib/entitlements/timed-grants";
import { STARTUP_PACKAGE_RADAR_DAYS } from "@/lib/plans-v2";
import { onInvoicePaid } from "@/lib/analytics/fi-events";
import { decideSubscriptionDeleted } from "@/lib/stripe/subscription-deleted";
import { insertRevenueEvent, type RevenueEventInput } from "@/lib/stripe/revenue-events";
import { recordGuestSale } from "@/lib/guest-analysis/guest-revenue";

// POST /api/stripe/webhook
// Stripe sends webhook events here. Verifies the signature, then processes
// checkout, subscription, trial and invoice events into our DB.

/** fulfilPaygReportCheckout outcomes where the buyer paid but no PAID order exists yet. */
const RETRYABLE_PAYG_REASONS = new Set(["lookup_failed", "paid_flip_failed", "reconcile_insert_failed"]);

/** The id of a Stripe reference, expanded or not. */
function stripeId(ref: string | { id: string } | null | undefined): string | null {
  return (typeof ref === "string" ? ref : ref?.id) ?? null;
}

export async function POST(request: Request) {
  if (!isStripeConfigured() || !isSupabaseConfigured()) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  const supabase = getSupabaseAdmin()!;
  const sig = request.headers.get("stripe-signature");

  if (!sig) {
    return NextResponse.json(
      { error: "Missing stripe-signature header" },
      { status: 400 },
    );
  }

  const rawBody = await request.text();
  const event = verifyWebhookSignature(rawBody, sig);
  if (!event) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (creditPurchasesPaused() &&
      (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
      (event.data.object as Stripe.Checkout.Session).metadata?.type === "credit_purchase") {
    return NextResponse.json({ error: "credit_purchase_paused" }, { status: 503 });
  }

  // Purchase receipt is the transaction boundary; failed/ambiguous events
  // retry the same purchase key before legacy insert-only event dedupe.
  if ((creditReceiptsEnabled() || (event.data.object as Stripe.Checkout.Session).metadata?.credit_receipt_version === "1") &&
      (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
      (event.data.object as Stripe.Checkout.Session).metadata?.type === "credit_purchase") {
    if (event.account) return NextResponse.json({ error: "unsupported_connect_purchase" }, { status: 503 });
    try {
      const result = await fulfillCreditCheckout((event.data.object as Stripe.Checkout.Session).id);
      return NextResponse.json({ received: true, fulfillment: result.outcome });
    } catch (err) {
      console.error("[blockid:stripe] credit fulfilment failed — asking Stripe to retry", { event_id: event.id, err: err instanceof Error ? err.message : String(err) });
      return NextResponse.json({ error: "credit_fulfillment_retry_required" }, { status: 503 });
    }
  }

  // The old event claim is insert-only, including failed attempts. Verify the
  // new legacy Stripe dependency BEFORE claiming, then carry a single-use proof
  // into the actual grant so no second lookup can consume an unfulfilled event.
  let legacyPurchaseProof: LegacyCreditPurchaseProof | undefined;
  if (event.type === "checkout.session.completed" &&
      (event.data.object as Stripe.Checkout.Session).metadata?.type === "credit_purchase") {
    const session = event.data.object as Stripe.Checkout.Session;
    const userId = session.metadata?.blockid_user_id;
    const credits = Number(session.metadata?.blockid_credits);
    if (event.account || !userId || !Number.isSafeInteger(credits) || credits <= 0) return NextResponse.json({ error: "credit_purchase_identity_invalid" }, { status: 503 });
    try {
      const preflight = await preflightLegacyCreditPurchase(userId, credits, session.id);
      if (preflight.kind === "receipt") {
        const receipt = await fulfillCreditCheckout(preflight.sessionId);
        return NextResponse.json({ received: true, fulfillment: receipt.outcome });
      }
      legacyPurchaseProof = preflight.proof;
    } catch (err) {
      console.error("[blockid:stripe] credit purchase preflight failed — asking Stripe to retry", { event_id: event.id, err: err instanceof Error ? err.message : String(err) });
      return NextResponse.json({ error: "credit_purchase_verification_retry_required" }, { status: 503 });
    }
  }

  // Idempotency: insert into stripe_webhook_events. Duplicate delivery → 200.
  const claim = await claimWebhookEvent(event);
  if (claim.inProgress) {
    // Claimed but never marked processed: still running, or its process died.
    // A 200 would end Stripe's retries, so ask for another one (G42).
    return NextResponse.json({ error: "event_in_progress", retry: true }, { status: 503 });
  }
  if (claim.duplicate) {
    console.info(`[blockid:stripe] Skipping duplicate event ${event.id}`);
    return NextResponse.json({ received: true, duplicate: true });
  }

  // Always acknowledge receipt to Stripe (200) after signature verification.
  // Process events best-effort — if the DB write fails, log and let Stripe
  // retry via its automatic retry mechanism.

  let handlerError: string | undefined;
  // G37 F1-1: nothing durable happened — release the claim so the retry runs.
  let retryable = false;

  try {
    switch (event.type) {
      case "checkout.session.completed":
        await handleCheckoutSessionCompleted(event);
        break;

      case "customer.subscription.created":
        await handleSubscriptionCreated(event);
        break;

      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(event);
        break;

      case "customer.subscription.updated":
        await handleSubscriptionUpdated(event);
        break;

      case "customer.subscription.trial_will_end":
        await handleTrialWillEnd(event);
        break;

      case "setup_intent.succeeded":
        await handleSetupIntentSucceeded(event);
        break;

      case "invoice.payment_failed":
        await handleInvoicePaymentFailed(event);
        break;

      case "invoice.paid":
        await handleInvoicePaid(event);
        break;

      // ── Reseller commission event integration (P3.2b) ────────────────
      // Handlers are safe to run pre-migration: they no-op if the reseller
      // tables don't yet exist. See docs/plans/reseller-module-plan.md § D.4.
      case "charge.refunded": {
        const { handleChargeRefunded } = await import("@/lib/reseller/webhook-refund-integration");
        await handleChargeRefunded(event);
        // G35 gap G5: a fully refunded report order → REFUNDED (report stays
        // readable at its tier; a refunded Verified loses its badge). Never
        // throws — reseller commission handling above is unchanged.
        try {
          const { refundReportOrderForCharge } = await import("@/lib/pricing/payg-fulfilment");
          const refund = await refundReportOrderForCharge(supabase, event.data.object as Stripe.Charge, event, {
            audit: async (input) => {
              const { logUserAction } = await import("@/lib/audit/log");
              return logUserAction(input);
            },
          });
          if (refund.handled) console.info("[blockid:stripe] report_order refunded", refund);
        } catch (err) {
          console.warn("[blockid:stripe] report_order refund bookkeeping failed", err instanceof Error ? err.message : String(err));
        }
        await closeRefundedGuestOrder(event.data.object as Stripe.Charge);
        await bookRefundRevenue(event.data.object as Stripe.Charge);
        break;
      }
      case "charge.dispute.created": {
        const { handleChargeDisputeCreated } = await import("@/lib/reseller/webhook-refund-integration");
        await handleChargeDisputeCreated(event);
        break;
      }
      case "charge.dispute.closed": {
        const { handleChargeDisputeClosed } = await import("@/lib/reseller/webhook-refund-integration");
        await handleChargeDisputeClosed(event);
        await bookDisputeRevenue(event.data.object as Stripe.Dispute);
        break;
      }
      case "credit_note.created": {
        const { handleCreditNoteCreated } = await import("@/lib/reseller/webhook-refund-integration");
        await handleCreditNoteCreated(event);
        break;
      }
      case "invoice.voided": {
        const { handleInvoiceVoided } = await import("@/lib/reseller/webhook-refund-integration");
        await handleInvoiceVoided(event);
        break;
      }

      default:
        // Unhandled event type — acknowledge receipt.
        break;
    }
  } catch (err) {
    handlerError = err instanceof Error ? err.message : String(err);
    retryable = err instanceof RetryableWebhookError;
    console.error(`[blockid:stripe] handler error for ${event.type}`, err);
  }

  if (retryable) {
    // G37 F1-1: do NOT mark the event processed — a marked (or still
    // claimed) row makes Stripe's retry a "duplicate" that is acked 200 and
    // dropped. Release the claim so the retry is processed from scratch.
    const released = await releaseWebhookEvent(event.id);
    if (!released) await markWebhookEventProcessed(event.id, `retry_release_failed: ${handlerError}`);
    return NextResponse.json({ error: handlerError, retry: true }, { status: 503 });
  }

  await markWebhookEventProcessed(event.id, handlerError);

  if (handlerError) {
    // Ask Stripe to retry. NOTE: the event row is marked processed, so the
    // retry is deduped by claimWebhookEvent — only RetryableWebhookError
    // (above) is genuinely re-run.
    return NextResponse.json({ error: handlerError }, { status: 500 });
  }

  return NextResponse.json({ received: true });

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  /**
   * G42: grantCredits has no idempotency key, and an event can now run again
   * after its first process died. The ledger row says whether it got this far.
   */
  async function creditsAlreadyGranted(userId: string, key: "session_id" | "stripe_event_id", value: string): Promise<boolean> {
    const { data, error } = await supabase.from("credit_transactions").select("id").eq("user_id", userId).eq(`metadata->>${key}`, value).limit(1);
    if (error) throw new RetryableWebhookError(`credit ledger look-up failed: ${error.message}`);
    return Array.isArray(data) && data.length > 0;
  }

  /**
   * G42: a guest payment refunded by hand in Stripe. Close an order that has
   * no report yet, so the sweeps neither re-run nor refund it again. A
   * delivered order keeps its status: the report stays readable. Best-effort.
   */
  async function closeRefundedGuestOrder(charge: Stripe.Charge): Promise<void> {
    const intent = stripeId(charge.payment_intent);
    if (!charge.refunded || !intent) return;
    const { error } = await supabase
      .from("guest_analyses")
      .update({ status: "refunded" })
      .eq("stripe_payment_intent", intent)
      .in("status", ["paid", "analyzing", "failed"]);
    if (error) console.warn("[blockid:stripe] guest order refund bookkeeping failed", error.message);
  }

  /** Credit packs and subscriptions: only Stripe knows which session or invoice a payment settled. */
  async function saleRefLookup(paymentIntentId: string) {
    const stripe = getStripe();
    if (!stripe) return { sessionIds: [], invoiceIds: [] };
    const { saleRefsFromStripe } = await import("@/lib/stripe/refund-revenue");
    return saleRefsFromStripe(stripe, paymentIntentId);
  }

  /**
   * G42: the negative revenue row for a refund, full or partial. Everything
   * before it is idempotent, so a database failure asks Stripe to retry.
   */
  async function bookRefundRevenue(charge: Stripe.Charge): Promise<void> {
    try {
      const { bookChargeRefund } = await import("@/lib/stripe/refund-revenue");
      const outcome = await bookChargeRefund(supabase, {
        paymentIntentId: stripeId(charge.payment_intent),
        chargeId: charge.id,
        refundedCents: charge.amount_refunded ?? 0,
        currency: charge.currency,
      }, saleRefLookup);
      console.info("[blockid:stripe] refund revenue", { charge: charge.id, ...outcome });
    } catch (err) {
      throw new RetryableWebhookError(`refund not booked: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function bookDisputeRevenue(dispute: Stripe.Dispute): Promise<void> {
    if (dispute.status !== "lost") return;
    try {
      const { bookLostDispute } = await import("@/lib/stripe/refund-revenue");
      await bookLostDispute(supabase, {
        disputeId: dispute.id,
        paymentIntentId: stripeId(dispute.payment_intent),
        chargeId: stripeId(dispute.charge),
        cents: dispute.amount ?? 0,
        currency: dispute.currency,
      }, saleRefLookup);
    } catch (err) {
      throw new RetryableWebhookError(`chargeback not booked: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * QA-3 P1-13 (2026-09-12). `change-plan` stamps `cancel_subscription_id`
   * on a one-off Checkout session instead of cancelling the live
   * subscription up front (an abandoned checkout used to leave the founder
   * with nothing). Cancel it here, after payment. Idempotent: an already
   * cancelled / missing subscription is logged and ignored; the
   * subscription must belong to the paying customer (metadata is ours, but
   * never trust a cross-customer id). Never fails the webhook.
   */
  async function cancelSupersededSubscription(
    session: Stripe.Checkout.Session,
    customerId: string | null,
  ): Promise<void> {
    const subId = session.metadata?.cancel_subscription_id;
    if (!subId || session.mode === "subscription") return;
    const stripe = getStripe();
    if (!stripe) return;
    try {
      const sub = await stripe.subscriptions.retrieve(subId);
      const subCustomer = typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null;
      if (customerId && subCustomer && subCustomer !== customerId) {
        console.error("[blockid:stripe] refusing to cancel subscription for a different customer", {
          sessionId: session.id,
          subId,
        });
        return;
      }
      if (sub.status === "canceled") {
        console.info(`[blockid:stripe] superseded subscription ${subId} already cancelled`);
        return;
      }
      await stripe.subscriptions.cancel(subId);
      console.info(
        `[blockid:stripe] cancelled subscription ${subId} — superseded by paid one-off session ${session.id}`,
      );
    } catch (err) {
      console.error("[blockid:stripe] superseded-subscription cancel failed (manual follow-up)", {
        sessionId: session.id,
        subId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function handleCheckoutSessionCompleted(
    e: Stripe.Event,
  ): Promise<void> {
    const session = e.data.object as Stripe.Checkout.Session;

    // ── Trust Business Report paywall (Path A, §8.4) ────────────────
    // The report_order scope is checked FIRST so its short-circuit path
    // (no plan grant, no credit pack) never accidentally hits the
    // subscription branches below. See Stage 3 Batch A sub-task A1.
    if (session.metadata?.bid_scope === "report_order") {
      await handleReportOrderCompleted(session, e);
      return;
    }

    // ── A$3 One-Click Guest Analysis (Phase 2) ──────────────────────
    // Guest paywall: no auth, no plan grant, no credit pack. Flips the
    // pending guest_analyses row to 'paid' and (Phase 4) triggers the
    // analysis runner. Short-circuits so the subscription branches below
    // never see the guest session.
    if (session.metadata?.scope === "guest_analysis") {
      await handleGuestAnalysisCompleted(session, e);
      return;
    }

    // ── A$3 Money Finder report (G11 T0242) ─────────────────────────────
    // Guest paywall on /funding: flips the pending funding_reports row to
    // paid, generates the ranked grant/program report and emails the
    // tokenised link. Idempotent on the row status (pending_payment only).
    if (session.metadata?.scope === "funding_report") {
      await handleFundingReportPaid(session, e);
      return;
    }

    // ── Per-analysis payment (no auth required) ─────────────────────
    if (session.metadata?.blockid_type === "svi_analysis") {
      const email = session.metadata.blockid_email?.toLowerCase().trim();
      if (email) {
        const { data: existingAccount } = await supabase
          .from("svi_accounts")
          .select("id, svi_analysis_credits")
          .eq("email", email)
          .maybeSingle();

        if (existingAccount) {
          await supabase
            .from("svi_accounts")
            .update({
              svi_analysis_credits:
                (existingAccount.svi_analysis_credits ?? 0) + 1,
            })
            .eq("id", existingAccount.id);
        } else {
          await supabase.from("svi_accounts").insert({
            email,
            svi_analysis_credits: 1,
            last_active_at: new Date().toISOString(),
          });
        }

        const { data: existingUsage } = await supabase
          .from("svi_analysis_usage")
          .select("credits_remaining")
          .eq("email", email)
          .maybeSingle();

        if (existingUsage) {
          await supabase
            .from("svi_analysis_usage")
            .update({
              credits_remaining: (existingUsage.credits_remaining ?? 0) + 1,
            })
            .eq("email", email);
        } else {
          await supabase.from("svi_analysis_usage").insert({
            email,
            free_used: true,
            credits_remaining: 1,
            total_analyses: 0,
          });
        }

        console.info(`[blockid:stripe] analysis credit added for ${email}`);

        const { sendAnalysisPurchaseConfirmation } = await import("@/lib/email");
        sendAnalysisPurchaseConfirmation({ to: email }).catch((err) => {
          console.error(
            "[blockid:stripe] analysis purchase confirmation email failed",
            err,
          );
        });
      }
      return;
    }

    // ── Startup Package (founder_package) one-off ───────────────────
    if (session.metadata?.plan === "founder_package") {
      await handleStartupPackagePurchase(session, e);
      return;
    }

    // ── Retired: paid Cohort Validation Pilot (G21 P0-C → G25) ──────
    // The SKU, its prices and the fulfilment are gone (founder decision
    // 2026-09-21). No such session can exist (the prices were never
    // minted), but a replayed or hand-made one must never fall through to
    // the generic plan write below and set app_users.plan to a plan id
    // that no longer exists. Acknowledge, log, do nothing.
    if (session.metadata?.kind === "cohort_pilot") {
      console.warn("[blockid:stripe] cohort_pilot session ignored — the paid pilot was retired 2026-09-21 (G25)", { session_id: session.id, sku: session.metadata?.sku ?? null });
      return;
    }

    // ── Credit pack purchase ────────────────────────────────────────
    if (session.metadata?.type === "credit_purchase") {
      const creditUserId = session.metadata.blockid_user_id;
      const creditAmount = parseInt(session.metadata.blockid_credits ?? "0", 10);
      if (creditUserId && creditAmount > 0 && !(await creditsAlreadyGranted(creditUserId, "session_id", session.id))) {
        const grantResult = await grantCredits(
          creditUserId,
          creditAmount,
          "credit_pack_purchase",
          {
            credits: creditAmount,
            session_id: session.id,
            stripe_event_id: e.id,
          },
          legacyPurchaseProof,
        );
        if (grantResult.ok) {
          console.info(
            `[blockid:stripe] granted ${creditAmount} credits to user ${creditUserId}`,
          );

          const creditEmail = session.customer_email?.toLowerCase().trim();
          if (creditEmail) {
            sendCreditPurchaseConfirmation({
              to: creditEmail,
              credits: creditAmount,
            }).catch((err) => {
              console.error(
                "[blockid:stripe] credit purchase confirmation email failed",
                err,
              );
            });
          }

          // Log revenue for CFO reporting.
          await recordRevenueEvent({
            userId: creditUserId,
            planId: null,
            stripeEventId: e.id,
            grossCents: session.amount_total ?? 0,
            currency: session.currency ?? "aud",
            kind: "credit_pack",
            detail: { credits: creditAmount, session_id: session.id },
          });
        } else {
          // Nothing was granted (the balance write is the first write) and the
          // buyer has paid: have Stripe deliver this event again (G42).
          throw new RetryableWebhookError("credit pack grant failed");
        }
      }
      return;
    }

    // NOTE (D3-CISO-07): checkout now also writes `blockid_user_hash` (SHA-256
    // via hashUserId) alongside the raw `blockid_user_id`. This handler still
    // reads the raw UUID during the phase-1 transition window; a follow-up
    // ticket migrates the resolution path to hash + customer_email/customer_id
    // lookup so the raw UUID can be dropped from Stripe metadata entirely.
    let userId = session.metadata?.blockid_user_id;
    const planId = session.metadata?.blockid_plan;

    if (!userId && planId) {
      const lookupEmail = (
        session.customer_email ?? session.metadata?.blockid_email
      )
        ?.toLowerCase()
        .trim();

      if (lookupEmail) {
        const { data: userByEmail } = await supabase
          .from("app_users")
          .select("id")
          .eq("email", lookupEmail)
          .maybeSingle();

        if (userByEmail) {
          userId = userByEmail.id;
          console.info(
            `[blockid:stripe] resolved user by email ${lookupEmail} → ${userId}`,
          );
        }
      }
    }

    if (!userId || !planId) {
      console.warn(
        "[blockid:stripe] checkout.session.completed missing metadata",
        { userId, planId, sessionId: session.id },
      );
      return;
    }

    // ── Founding 100 cutover safety (race hole guard) ──────────────────────
    // The A$5 promo ended 2026-08-31T23:59:59 UTC. A legitimate late-webhook
    // race (checkout at 23:59:58, webhook fires at 00:00:03) MUST still grant
    // — the founder paid. But if the session was CREATED after cutover, it
    // means the checkout guard was bypassed (Stripe-dashboard mistake, env
    // drift, guard regression). Refuse the grant and e-mail so ops
    // can force-refund. Uses `session.created` (Stripe's own timestamp of when
    // the session was minted) — not Date.now() — so the guard is stable across
    // any webhook delivery delay.
    if (planId === "founding50") {
      const promoCutoverSec = Math.floor(FOUNDING_PROMO_END.getTime() / 1000);
      const sessionCreatedSec =
        typeof session.created === "number" ? session.created : null;
      if (sessionCreatedSec !== null && sessionCreatedSec >= promoCutoverSec) {
        console.error(
          "[blockid:stripe] REFUSING founding50 grant — session created post-cutover",
          {
            sessionId: session.id,
            userId,
            createdIso: new Date(sessionCreatedSec * 1000).toISOString(),
            cutoverIso: FOUNDING_PROMO_END.toISOString(),
          },
        );
        try {
          const { sendOpsAlert } = await import("@/lib/ops-alert");
          await sendOpsAlert(
            `[cutover] REFUSED founding50 grant — post-cutover session\n` +
              `session=${session.id}\n` +
              `user=${userId}\n` +
              `created=${new Date(sessionCreatedSec * 1000).toISOString()}\n` +
              `cutover=${FOUNDING_PROMO_END.toISOString()}\n` +
              `Action: verify and force-refund via Stripe dashboard.`,
          );
        } catch {
          // Never fail the webhook on an alert I/O error.
        }
        // Return 200 to Stripe (event is "processed" from Stripe's POV — we
        // deliberately refused). No plan update, no credit grant, no revenue
        // event. Ops handles the refund out-of-band.
        return;
      }
    }

    const customerId =
      typeof session.customer === "string" ? session.customer : null;
    const subscriptionId =
      typeof session.subscription === "string" ? session.subscription : null;

    const { error: updateErr } = await supabase
      .from("app_users")
      .update({
        plan: planId,
        plan_started_at: new Date().toISOString(),
        stripe_customer_id: customerId,
      })
      .eq("id", userId);

    if (updateErr) {
      throw new RetryableWebhookError(`user plan update failed: ${updateErr.message}`);
    }

    console.info(
      `[blockid:stripe] activated plan "${planId}" for user ${userId}`,
    );

    // QA-3 P1-13: a one-off plan change (api/stripe/change-plan) supersedes
    // the founder's active subscription only once this session is PAID.
    await cancelSupersededSubscription(session, customerId);

    // CDO T-1009: checkout_completed → analytics_events → BQ pipeline.
    void emitEvent({
      name: "checkout_completed",
      params: {
        plan: planId,
        user_id: userId,
        session_id: session.id,
        gross_aud_cents: session.amount_total ?? 0,
      },
      userId,
      source: "webhook:stripe",
      consentGranted: true,
    });

    // Reseller founder-attribution linker — INSERTs a reseller_attribution
    // row keyed on stripe_session_id. Gated behind RESELLER_ATTRIBUTION_LINKER
    // for staged rollout (migration 0111 lands the UNIQUE constraint first).
    // Non-fatal on skip/error: Stripe retries must never storm because of a
    // bookkeeping side-effect.
    if (process.env.RESELLER_ATTRIBUTION_LINKER === "1") {
      try {
        const { linkFounderAttribution } = await import(
          "@/lib/reseller/founder-attribution-linker"
        );
        const projectId =
          (session.metadata?.project_id as string | undefined) ?? null;
        const outcome = await linkFounderAttribution(supabase, session, {
          projectId,
          founderId: userId,
          resellerRow: null,
        });
        if (!outcome.ok && outcome.reason === "skip") {
          if (
            outcome.skipReason &&
            outcome.skipReason !== "already_attributed" &&
            outcome.skipReason !== "no_reseller_metadata"
          ) {
            console.warn(
              `[reseller] attribution_linker skipped: ${outcome.skipReason}`,
              { session_id: session.id },
            );
          }
        } else if (!outcome.ok) {
          console.warn(
            `[reseller] attribution_linker failed: ${outcome.reason}`,
            { session_id: session.id },
          );
        }
      } catch (err) {
        console.warn("[reseller] attribution_linker threw", err);
      }
    }

    // M3 — Reseller commission recording (checkout_session_reseller_commissions).
    // Fires when session.metadata contains reseller_id + reseller_code, stamped
    // by the checkout route (reseller attribution block in /api/stripe/checkout).
    // Idempotent (UNIQUE stripe_session_id). Non-fatal — never throws.
    const sessionResellerId = session.metadata?.reseller_id as string | undefined;
    const sessionResellerCode = session.metadata?.reseller_code as string | undefined;
    if (sessionResellerId && sessionResellerCode && session.amount_total && session.amount_total > 0) {
      try {
        const { recordResellerCommission } = await import(
          "@/lib/reseller/checkout-commission"
        );
        await recordResellerCommission({
          resellerId: sessionResellerId,
          founderId: userId,
          promoCode: sessionResellerCode,
          stripeSessionId: session.id,
          grossAmountAudCents: session.amount_total,
        });
        console.info(
          `[reseller] commission recorded for session ${session.id} reseller ${sessionResellerId}`,
        );
      } catch (err) {
        // Never fail the webhook on a commission-recording side-effect.
        console.warn("[reseller] recordResellerCommission threw", err);
      }
    }

    // Grant credits (legacy PLAN_CREDITS map — v2 will migrate to plans.usage_limits).
    const planCredits = PLAN_CREDITS[planId];
    if (planCredits && userId && !(await creditsAlreadyGranted(userId, "stripe_event_id", e.id))) {
      const grantResult = await grantCredits(
        userId,
        planCredits.amount,
        "plan_grant",
        { plan: planId, stripe_event_id: e.id },
      );
      if (grantResult.ok) {
        console.info(
          `[blockid:stripe] granted ${planCredits.amount} credits to user ${userId} for plan "${planId}"`,
        );
      } else {
        // The plan is already live, so re-running the event is not the fix.
        console.error("[blockid:stripe] plan credit grant failed", { userId, planId, sessionId: session.id });
        const { sendOpsAlert } = await import("@/lib/ops-alert");
        await Promise.resolve(
          sendOpsAlert(`🚨 [P1] Paid plan without its credits\nPlan ${planId}, ${planCredits.amount} credits, user ${userId}, Stripe session ${session.id}.\nAction: grant the credits by hand.`),
        ).catch(() => undefined);
      }
    }

    // If this checkout created a trial subscription, seed subscription_trial_state.
    if (subscriptionId && customerId) {
      const stripe = getStripe()!;
      try {
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        await upsertTrialState(userId, planId, sub);
        // Mirror trial_start/end onto app_users for the dashboard banner
        // + pre-charge cron (see /api/cron/trial-charge-warning).
        if (sub.status === "trialing") {
          const trialStart = sub.trial_start ? new Date(sub.trial_start * 1000).toISOString() : new Date().toISOString();
          const trialEnd = sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null;
          await supabase
            .from("app_users")
            .update({
              trial_started_at: trialStart,
              trial_end_at: trialEnd,
              trial_warning_sent_at: null,
              trial_converted_at: null,
            })
            .eq("id", userId);
          // CDO T-1009: trial_activated → analytics_events → BQ pipeline.
          void emitEvent({
            name: "trial_activated",
            params: {
              plan: planId,
              user_id: userId,
              ...(trialEnd ? { trial_end_at: trialEnd } : {}),
            },
            userId,
            source: "webhook:stripe",
            consentGranted: true,
          });
        }
      } catch (err) {
        console.error(
          "[blockid:stripe] failed to seed trial state from checkout",
          err,
        );
      }
    }

    const email = session.customer_email ?? session.metadata?.blockid_email;
    if (email) {
      const { data: existingAccount } = await supabase
        .from("svi_accounts")
        .select("id")
        .eq("email", email)
        .maybeSingle();

      if (existingAccount) {
        await supabase
          .from("svi_accounts")
          .update({ plan: planId })
          .eq("id", existingAccount.id);
      } else {
        await supabase.from("svi_accounts").insert({
          email,
          plan: planId,
          last_active_at: new Date().toISOString(),
        });
      }

      const planDef = getPlan(planId);
      const planName = planDef?.name ?? planId;
      sendPaymentConfirmation({ to: email, planName }).catch((err) => {
        console.error("[blockid:stripe] payment confirmation email failed", err);
      });
    }
  }

  /**
   * G14-S33 — `customer.subscription.created` → `subscription_created`
   * analytics event (server truth for the weekly GA4 audit: MRR-relevant
   * subscriptions are created by register-with-card and by Checkout, and
   * neither path has a browser tag at the moment Stripe mints the
   * subscription). Read-only: no DB mutation — the trial state is mirrored
   * by the checkout / register-with-card paths and reconciled by
   * customer.subscription.updated. Never throws.
   */
  async function handleSubscriptionCreated(e: Stripe.Event): Promise<void> {
    const sub = e.data.object as Stripe.Subscription;
    const customerId = typeof sub.customer === "string" ? sub.customer : null;
    const item = sub.items?.data?.[0];
    const priceId = item?.price?.id ?? null;
    // W4 review P3-c: checkout + register-with-card stamp `plan_id` (and
    // `user_id`) on subscription_data.metadata; `blockid_plan` is the older
    // session-metadata key. Read both, then the price map, then the raw price.
    const meta = (sub.metadata ?? {}) as Record<string, string | undefined>;
    const planId =
      nonEmpty(meta.plan_id) ??
      nonEmpty(meta.blockid_plan) ??
      (priceId ? planIdFromPrice(priceId) : null) ??
      (priceId ? `price:${priceId}` : "unknown");
    const planLabel = await resolvePlanLabel(planId);
    const interval = item?.price?.recurring?.interval ?? "unknown";

    let userId: string | null = nonEmpty(meta.blockid_user_id) ?? nonEmpty(meta.user_id) ?? null;
    if (!userId && customerId) {
      try {
        const { data: userRow } = await supabase
          .from("app_users")
          .select("id")
          .eq("stripe_customer_id", customerId)
          .maybeSingle();
        userId = (userRow?.id as string | undefined) ?? null;
      } catch (err) {
        console.warn("[blockid:stripe] subscription.created user lookup failed", err instanceof Error ? err.message : String(err));
      }
    }

    emitEventSafe({
      name: "subscription_created",
      params: {
        plan: planId,
        plan_label: planLabel,
        status: sub.status,
        trialing: sub.status === "trialing",
        interval,
        ...(userId ? { user_id: userId } : {}),
      },
      userId,
      source: "webhook:stripe",
      consentGranted: true,
    });
  }

  function nonEmpty(v: string | undefined): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
  }

  /** Human label from the plans catalogue (DB → CSV fallback); the id when unknown. Never throws. */
  async function resolvePlanLabel(planId: string): Promise<string> {
    try {
      const plans = await getPlansCached();
      return plans.find((p) => p.id === planId)?.name ?? planId;
    } catch {
      return planId;
    }
  }

  async function handleSubscriptionDeleted(e: Stripe.Event): Promise<void> {
    const subscription = e.data.object as Stripe.Subscription;
    const customerId =
      typeof subscription.customer === "string" ? subscription.customer : null;

    if (!customerId) return;

    const { data: userRow } = await supabase
      .from("app_users")
      .select("id, email, plan")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();

    // G36: only downgrade when the customer has no OTHER live plan
    // subscription. Downgrading by customer on any deletion set paying users
    // to free when a superseded subscription's deletion arrived late or out
    // of order after a plan change (see lib/stripe/subscription-deleted.ts).
    const customerSubscriptions = await listCustomerSubscriptions(customerId);
    const decision = decideSubscriptionDeleted({
      deletedId: subscription.id,
      recorded: await readRecordedSubscription(userRow?.id ?? null),
      customerSubscriptions,
    });
    if (!decision.downgrade) {
      console.info(
        `[blockid:stripe] subscription ${subscription.id} deleted for customer ${customerId} — kept plan (${decision.reason}: ${decision.survivorId})`,
      );
      // The add-on follows the surviving subscription, when Stripe handed it to us.
      const survivor = customerSubscriptions?.find((s) => s.id === decision.survivorId);
      if (survivor) {
        await reconcileSubscriptionAddon({ supabase, subscription: survivor, userId: userRow?.id ?? null, customerId });
      }
      return;
    }

    const { error } = await supabase
      .from("app_users")
      .update({ plan: "free", plan_started_at: null })
      .eq("stripe_customer_id", customerId);

    if (error) throw new RetryableWebhookError(`downgrade to free failed: ${error.message}`);

    // Snapshot final trial state.
    if (userRow?.id) {
      await supabase
        .from("subscription_trial_state")
        .upsert(
          {
            user_id: userRow.id,
            stripe_customer_id: customerId,
            stripe_subscription_id: subscription.id,
            status: "canceled",
            cancel_at_period_end: false,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id" },
        );
    }

    // The subscription is gone, so any add-on item on it is gone too. Revoke
    // before the emails so a failure to send never leaves someone entitled to
    // a capability they have stopped paying for.
    await revokeAddonForCustomer({
      supabase,
      customerId,
      userId: userRow?.id ?? null,
      reason: "subscription_deleted",
    });

    console.info(`[blockid:stripe] downgraded customer ${customerId} to free`);

    if (userRow?.email) {
      // Ended before the trial converted → the e-mail says "no charge".
      const endedAt = subscription.ended_at ?? subscription.canceled_at ?? null;
      const wasTrial = typeof subscription.trial_end === "number" && typeof endedAt === "number" && endedAt < subscription.trial_end;
      sendSubscriptionCancelled({ to: userRow.email, ...(wasTrial ? { wasTrial: true } : {}) }).catch((err) => {
        console.error(
          "[blockid:stripe] subscription cancelled email failed",
          err,
        );
      });
    }
  }

  async function handleSubscriptionUpdated(e: Stripe.Event): Promise<void> {
    const subscription = e.data.object as Stripe.Subscription;
    const previousAttributes = e.data.previous_attributes as
      | Partial<Stripe.Subscription>
      | undefined;
    const customerId =
      typeof subscription.customer === "string" ? subscription.customer : null;

    if (!customerId) return;

    const { data: userRow } = await supabase
      .from("app_users")
      .select("id")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();

    const userId = userRow?.id ?? null;

    // Detect trial-status transitions using previous_attributes.status.
    const prevStatus = previousAttributes?.status;
    const newStatus = subscription.status;

    if (userId && prevStatus === "trialing" && newStatus === "active") {
      // Trial converted → paid. Mirror onto app_users for dashboard banner
      // + reporting; subscription_trial_state stays the Stripe-mirrored
      // source of truth.
      await supabase
        .from("app_users")
        .update({ trial_converted_at: new Date().toISOString() })
        .eq("id", userId);
      await recordRevenueEvent({
        userId,
        planId: subscription.items?.data?.[0]?.price?.id
          ? planIdFromPrice(subscription.items.data[0]!.price!.id)
          : null,
        stripeEventId: e.id,
        grossCents: 0, // actual charge is captured in invoice.paid
        currency: subscription.currency ?? "aud",
        kind: "trial_convert",
        detail: { subscription_id: subscription.id },
      });
    } else if (
      userId &&
      prevStatus === "trialing" &&
      (newStatus === "canceled" || newStatus === "incomplete_expired")
    ) {
      await recordRevenueEvent({
        userId,
        planId: subscription.items?.data?.[0]?.price?.id
          ? planIdFromPrice(subscription.items.data[0]!.price!.id)
          : null,
        stripeEventId: e.id,
        grossCents: 0,
        currency: subscription.currency ?? "aud",
        kind: "trial_end_no_payment",
        detail: { subscription_id: subscription.id },
      });
    }

    // Detect a plan (price) change and update app_users.plan.
    const items = subscription.items?.data;
    const currentPriceId = items?.[0]?.price?.id ?? null;
    const hadItemsChange = previousAttributes?.items !== undefined;

    if (hadItemsChange && currentPriceId) {
      const newPlanId = planIdFromPrice(currentPriceId);

      if (newPlanId) {
        const { error: updateErr } = await supabase
          .from("app_users")
          .update({
            plan: newPlanId,
            plan_started_at: new Date().toISOString(),
          })
          .eq("stripe_customer_id", customerId);

        if (updateErr) {
          throw new RetryableWebhookError(`plan change update failed: ${updateErr.message}`);
        }

        console.info(
          `[blockid:stripe] plan changed to "${newPlanId}" for customer ${customerId}`,
        );
      }
    }

    // Always refresh trial state (status, trial_end, current_period_end,
    // cancel_at_period_end). G18-D (2026-09-19): the plan id used to come
    // from STRIPE_PRICE_MAP only, which does not know the v2 ladder rows
    // billed through `plans.stripe_price_id`, so every update event (the
    // cancel flag, the setup intent, the trial→active flip) rewrote
    // `plan_id` to NULL and the trial banner lost its plan name and price.
    // Fall back to the plan id checkout stamped on the subscription metadata;
    // when neither resolves, upsertTrialState leaves the column alone.
    if (userId) {
      const subMeta = (subscription.metadata ?? {}) as Record<string, string | undefined>;
      const planId =
        (currentPriceId ? planIdFromPrice(currentPriceId) : null) ??
        nonEmpty(subMeta.plan_id) ??
        nonEmpty(subMeta.blockid_plan) ??
        null;
      await upsertTrialState(userId, planId, subscription);
    }

    // Reconcile the add-on against the subscription we were just handed. This
    // one call covers the whole add-on lifecycle that flows through this
    // event: the item being attached (purchase), the scheduled removal taking
    // effect at period end (cancellation), and every status transition in
    // between — trialing -> active re-grants, active -> past_due/unpaid
    // revokes. It is a pure function of the subscription, so redelivery and
    // out-of-order delivery both converge on the right answer.
    await reconcileSubscriptionAddon({
      supabase,
      subscription,
      userId,
      customerId,
    });
  }

  async function handleTrialWillEnd(e: Stripe.Event): Promise<void> {
    const subscription = e.data.object as Stripe.Subscription;
    const customerId =
      typeof subscription.customer === "string" ? subscription.customer : null;
    if (!customerId) return;

    const { data: userRow } = await supabase
      .from("app_users")
      .select("id")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();
    if (!userRow?.id) return;

    // Mark on trial state.
    await supabase
      .from("subscription_trial_state")
      .upsert(
        {
          user_id: userRow.id,
          stripe_customer_id: customerId,
          stripe_subscription_id: subscription.id,
          trial_will_end_notified_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      );

    // Enqueue drip for the cron mailer: step 'trial_ending_t3', send now-ish.
    await supabase
      .from("lifecycle_state")
      .upsert(
        {
          user_id: userRow.id,
          current_step: "trial_ending_t3",
          next_send_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      );

    console.info(
      `[blockid:stripe] trial_will_end queued T-3d nudge for user ${userRow.id}`,
    );
  }

  async function handleSetupIntentSucceeded(e: Stripe.Event): Promise<void> {
    const setupIntent = e.data.object as Stripe.SetupIntent;
    const customerId =
      typeof setupIntent.customer === "string" ? setupIntent.customer : null;
    if (!customerId) return;

    const { data: userRow } = await supabase
      .from("app_users")
      .select("id")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();
    if (!userRow?.id) return;

    await supabase
      .from("subscription_trial_state")
      .upsert(
        {
          user_id: userRow.id,
          stripe_customer_id: customerId,
          payment_method_saved: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      );

    console.info(
      `[blockid:stripe] setup_intent.succeeded — PM saved for user ${userRow.id}`,
    );
  }

  async function handleInvoicePaymentFailed(e: Stripe.Event): Promise<void> {
    const invoice = e.data.object as Stripe.Invoice;
    const customerId =
      typeof invoice.customer === "string" ? invoice.customer : null;
    if (!customerId) return;

    const { data: failedUser } = await supabase
      .from("app_users")
      .select("email")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();

    if (failedUser?.email) {
      sendPaymentFailed({ to: failedUser.email }).catch((err) => {
        console.error(
          "[blockid:stripe] payment failed email send error",
          err,
        );
      });
    }

    // Soft-mark on app_users — dashboard shows a banner but the plan stays
    // active. Hard cancel is driven by dunning-retry after MAX_ATTEMPTS.
    await supabase
      .from("app_users")
      .update({ payment_failed_at: new Date().toISOString() })
      .eq("stripe_customer_id", customerId);

    // The base plan stays active on a first failure (banner only — hard
    // cancel is dunning-retry's job after MAX_ATTEMPTS), but the add-on does
    // not: it is a separate paid capability and we should not extend it on an
    // unpaid invoice. It comes back automatically when the retry succeeds —
    // invoice.paid reconciles from the subscription below.
    await revokeAddonForCustomer({
      supabase,
      customerId,
      reason: "invoice_payment_failed",
    });

    console.info(`[blockid:stripe] payment failed for customer ${customerId}`);
  }

  async function handleInvoicePaid(e: Stripe.Event): Promise<void> {
    const invoice = e.data.object as Stripe.Invoice;
    const customerId =
      typeof invoice.customer === "string" ? invoice.customer : null;
    const billingReason = invoice.billing_reason;
    const isSubscriptionInvoice =
      billingReason === "subscription_cycle" ||
      billingReason === "subscription_update" ||
      billingReason === "subscription_create";

    if (!customerId || !isSubscriptionInvoice) return;

    const { data: paidUser } = await supabase
      .from("app_users")
      .select("id, email, plan")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();

    const amountCents = invoice.amount_paid ?? 0;
    const currency = invoice.currency ?? "aud";

    // G21 P0-D — `subscription_renewed` in the FI analytics vocabulary
    // (renewal cycles only; the helper ignores first invoices).
    onInvoicePaid(invoice, paidUser ? { id: paidUser.id, email: paidUser.email, plan: paidUser.plan } : null);

    if (paidUser?.email) {
      sendPaymentReceipt({
        to: paidUser.email,
        amountCents,
        currency,
      }).catch((err) => {
        console.error("[blockid:stripe] payment receipt email send error", err);
      });
    }

    // Record revenue with GST-net split.
    await recordRevenueEvent({
      userId: paidUser?.id ?? null,
      planId: paidUser?.plan ?? null,
      stripeEventId: e.id,
      grossCents: amountCents,
      currency,
      kind: billingReason === "subscription_create" ? "subscribe" : "renewal",
      detail: {
        invoice_id: invoice.id,
        billing_reason: billingReason,
      },
    });

    // Re-grant after a successful dunning retry, and cover the first cycle of
    // a subscription created with the add-on already attached. Reconciling
    // from the live subscription (rather than trusting the invoice lines)
    // keeps the same single rule: pay for it and it is on, stop and it is off.
    const subscriptionRef = (invoice as unknown as { subscription?: unknown })
      .subscription;
    const subscriptionId =
      typeof subscriptionRef === "string"
        ? subscriptionRef
        : (subscriptionRef as { id?: string } | null | undefined)?.id ?? null;

    if (subscriptionId) {
      try {
        const stripe = getStripe();
        if (stripe) {
          const sub = await stripe.subscriptions.retrieve(subscriptionId);
          await reconcileSubscriptionAddon({
            supabase,
            subscription: sub,
            userId: paidUser?.id ?? null,
            customerId,
          });
        }
      } catch (err) {
        // Never fail the invoice handler over an add-on reconcile — the next
        // customer.subscription.updated will converge on the same answer.
        console.error("[blockid:stripe] addon reconcile on invoice.paid failed", err);
      }
    }

    console.info(
      `[blockid:stripe] invoice paid for customer ${customerId}, amount: ${amountCents}`,
    );
  }

  // -------------------------------------------------------------------------
  // Trust Business Report paywall (Path A) — checkout.session.completed handler.
  // -------------------------------------------------------------------------
  //
  // Stage 3 Batch A sub-task A1 · Master Upgrade Plan §8.4.
  //
  // Fires when /api/reports/checkout has minted a Stripe Checkout Session
  // for the A$3 inc. GST Trusted Business Report SKU (`sku_trust_report_5aud` — the
  // id is historical; re-priced A$5.50 → A$3 in place 2026-09-10, D3). Two
  // happy paths:
  //
  //   1. The row already exists (checkout route succeeded end-to-end) →
  //      guarded UPDATE flips CHECKOUT_INITIATED/PAYMENT_PENDING → PAID.
  //   2. The row is missing (checkout route hit `order_row_insert_failed`
  //      after Stripe returned) → INSERT from session metadata directly
  //      into PAID. Reconciliation fallback documented in the checkout
  //      route's warning branch.
  //
  // Idempotency:
  //   - Outer claimWebhookEvent() dedupes duplicate Stripe deliveries.
  //   - Guarded UPDATE (WHERE status IN in-flight) makes a second
  //     delivery a no-op even if the outer dedup missed.
  //   - UNIQUE(order_id) on report_generation_queue makes a duplicate
  //     enqueue a silent no-op.
  //
  // G42: a failed look-up / PAID write throws RetryableWebhookError. A webhook
  // retry only re-delivers the event, it never re-charges; swallowing the
  // failure left a charged buyer with no order. Steps after the PAID write
  // stay best-effort.
  async function handleReportOrderCompleted(
    session: Stripe.Checkout.Session,
    event: Stripe.Event,
  ): Promise<void> {
    const businessId = session.metadata?.bid_business_id;
    const userId = session.metadata?.bid_user_id;
    const sku = session.metadata?.bid_sku ?? "sku_trust_report_5aud";

    // G35 Pricing v5: a v5 SKU (report_snapshot / report_full /
    // report_verified / upgrade_*) is fulfilled by lib/pricing/payg-fulfilment;
    // the legacy A$3 / credits SKUs (and an absent bid_sku) keep the path below
    // byte for byte.
    const { resolveSkuId } = await import("@/lib/pricing/v5-payg");
    const resolved = resolveSkuId(session.metadata?.bid_sku);
    if (resolved && !resolved.legacy && resolved.sku !== "report_funding") {
      await handlePaygReportOrder(session, event, resolved.sku);
      return;
    }

    if (!businessId || !userId) {
      console.warn(
        "[blockid:stripe] report_order webhook missing bid_business_id/bid_user_id",
        { session_id: session.id },
      );
      return;
    }

    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : null;
    const nowIso = new Date().toISOString();

    // ── Locate the row ──────────────────────────────────────────────
    const { data: existing, error: lookupErr } = await supabase
      .from("report_orders")
      .select("id, status")
      .eq("stripe_session_id", session.id)
      .maybeSingle();
    if (lookupErr) throw new RetryableWebhookError(`report_orders lookup failed: ${lookupErr.message}`);

    let orderId: string | null = existing?.id ?? null;

    if (existing) {
      // Guarded UPDATE — only flip from an in-flight state. A row
      // that's already PAID/GENERATING/READY is a duplicate delivery.
      const { error: updErr } = await supabase
        .from("report_orders")
        .update({
          status: "PAID",
          paid_at: nowIso,
          stripe_payment_intent_id: paymentIntentId,
        })
        .eq("id", existing.id)
        .in("status", ["CHECKOUT_INITIATED", "PAYMENT_PENDING"]);

      if (updErr) {
        console.warn(
          "[blockid:stripe] report_orders update failed",
          { code: updErr.code, message: updErr.message },
        );
        throw new RetryableWebhookError(`report_orders paid update failed: ${updErr.message}`);
      }
    } else {
      // Reconciliation fallback: /api/reports/checkout INSERT failed
      // after Stripe returned. Insert now from session metadata so
      // the queue drain can still generate the report the user paid
      // for. product_sku is trusted from metadata (server-authored by
      // the checkout route) so we do not accept a client-supplied SKU.
      const amountCents = session.amount_total ?? 300;
      const insertMetadata: Record<string, unknown> = {
        sku,
        first_touch: session.metadata?.bid_first_touch ?? "",
        reconciled_from_webhook: true,
        stripe_event_id: event.id,
      };
      const { data: inserted, error: insErr } = await supabase
        .from("report_orders")
        .insert({
          business_id: businessId,
          user_id: userId,
          product_sku: sku,
          amount_aud: amountCents,
          credits_used: 0,
          stripe_session_id: session.id,
          stripe_payment_intent_id: paymentIntentId,
          status: "PAID",
          paid_at: nowIso,
          metadata: insertMetadata,
        })
        .select("id")
        .single();

      if (insErr || !inserted) {
        console.error(
          "[blockid:stripe] report_orders reconciliation insert failed",
          { code: insErr?.code, message: insErr?.message, session_id: session.id },
        );
        throw new RetryableWebhookError(`report_orders reconciliation insert failed: ${insErr?.message ?? "no row"}`);
      }
      orderId = inserted.id;
    }

    if (!orderId) return;

    // ── Audit log (best-effort) ─────────────────────────────────────
    try {
      const { logUserAction } = await import("@/lib/audit/log");
      await logUserAction({
        userId,
        action: "report_order.paid",
        subjectType: "report_order",
        subjectId: orderId,
        fields: {
          business_id: businessId,
          sku,
          amount_cents: session.amount_total ?? 0,
          stripe_session_id: session.id,
          stripe_event_id: event.id,
        },
        route: "/api/stripe/webhook",
      });
    } catch (err) {
      console.warn(
        "[blockid:stripe] audit log for report_order.paid failed",
        err instanceof Error ? err.message : String(err),
      );
    }

    // ── Enqueue for the drain worker ────────────────────────────────
    try {
      const { enqueueOrder } = await import(
        "@/lib/paywall/report-order-worker"
      );
      const outcome = await enqueueOrder(supabase, {
        orderId,
        businessId,
      });
      if (!outcome.ok) {
        console.warn(
          "[blockid:stripe] report_generation_queue enqueue failed",
          { reason: outcome.reason, order_id: orderId },
        );
      }
    } catch (err) {
      console.warn(
        "[blockid:stripe] enqueueOrder threw",
        err instanceof Error ? err.message : String(err),
      );
    }

    // Revenue analytics — same shape as founder_package so the CFO
    // dashboard aggregates the Path A SKU alongside other one-offs.
    await recordRevenueEvent({
      userId,
      planId: null,
      stripeEventId: event.id,
      grossCents: session.amount_total ?? 0,
      currency: session.currency ?? "aud",
      kind: "trust_report_5aud",
      detail: {
        session_id: session.id,
        order_id: orderId,
        business_id: businessId,
        sku,
      },
    });

    // G14-S33: trust_report_purchased → analytics_events + GA4 MP (server
    // truth for the weekly GA4 audit). `reconciled` = the report_orders row
    // was missing and re-created from session metadata.
    // G16-A: `qa: true` when the checkout route stamped bid_qa (qa-live-*
    // buyer) or the Stripe customer e-mail matches — the daily funnel and
    // the traction snapshot must never count a QA purchase as revenue.
    const buyerEmail = session.customer_details?.email ?? session.customer_email ?? null;
    const qa = session.metadata?.bid_qa === "1" || isQaEmail(buyerEmail);
    emitEventSafe({
      name: "trust_report_purchased",
      params: {
        sku,
        gross_aud_cents: session.amount_total ?? 0,
        reconciled: !existing,
        user_id: userId,
        session_id: session.id,
        ...(qa ? { qa: true } : {}),
      },
      userId,
      source: "webhook:stripe",
      consentGranted: true,
    });

    await reconcileReportResellerAttribution(session, event, userId, businessId);
  }

  // -------------------------------------------------------------------------
  // G35 Pricing v5 report_order (Snapshot / Full / Verified / upgrades)
  // -------------------------------------------------------------------------
  // Idempotent on the event id (outer claim) AND the session id (guarded
  // PAID flip inside fulfilPaygReportCheckout). Throws RetryableWebhookError
  // while the order could not be recorded as PAID (G42); a missed webhook is
  // recovered by lib/stripe/paid-session-recovery.ts.
  async function handlePaygReportOrder(
    session: Stripe.Checkout.Session,
    event: Stripe.Event,
    sku: import("@/lib/pricing/v5-payg").PaygSkuId,
  ): Promise<void> {
    try {
      const [{ fulfilPaygReportCheckout }, emails] = await Promise.all([
        import("@/lib/pricing/payg-fulfilment"),
        import("@/lib/email/report-order-emails"),
      ]);
      const outcome = await fulfilPaygReportCheckout(supabase, session, event, sku, {
        recordRevenue: recordRevenueEvent,
        audit: async (input) => {
          const { logUserAction } = await import("@/lib/audit/log");
          return logUserAction(input);
        },
        emit: (input) => emitEventSafe(input),
        email: {
          paid: emails.sendReportOrderPaid,
          ready: emails.sendReportOrderReady,
          inReview: emails.sendReportOrderInReview,
        },
      });
      console.info("[blockid:stripe] payg report_order", { session_id: session.id, sku, outcome });
      if (!outcome.ok && RETRYABLE_PAYG_REASONS.has(outcome.reason)) {
        throw new RetryableWebhookError(`report_order not recorded: ${outcome.reason}`);
      }
      const userId = session.metadata?.bid_user_id;
      const businessId = session.metadata?.bid_business_id;
      if (outcome.ok && !outcome.duplicate && userId && businessId) {
        await reconcileReportResellerAttribution(session, event, userId, businessId);
      }
    } catch (err) {
      console.error("[blockid:stripe] payg report_order fulfilment threw", {
        session_id: session.id,
        err: err instanceof Error ? err.message : String(err),
      });
      // Safe to re-run: the PAID flip is guarded and a repeat only re-enqueues.
      if (err instanceof RetryableWebhookError) throw err;
      throw new RetryableWebhookError(`report_order fulfilment threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── Task M3 · reseller_attributions reconciliation ─────────────────
  // /api/reports/checkout writes reseller_attributions synchronously when
  // resolvedPromo is truthy — but that write is best-effort (wrapped in
  // try/catch so a Supabase blip never blocks checkout). Verify the row
  // exists here and insert from session metadata if it doesn't, mirroring
  // the report_orders reconciliation path above. Shared by the A$3 and the
  // Pricing v5 report_order paths (v5 sessions carry bid_promo_tier_pct "0":
  // attribution only, never a discount).
  async function reconcileReportResellerAttribution(
    session: Stripe.Checkout.Session,
    event: Stripe.Event,
    userId: string,
    businessId: string,
  ): Promise<void> {
    const bidResellerId = session.metadata?.bid_reseller_id;
    const bidPromoTier = session.metadata?.bid_promo_tier_pct;
    if (bidResellerId && typeof bidResellerId === "string") {
      try {
        const { data: existingAttr } = await supabase
          .from("reseller_attributions")
          .select("id")
          .eq("subject_type", "user")
          .eq("subject_user_id", userId)
          .eq("reseller_id", bidResellerId)
          .eq("status", "active")
          .contains("metadata", { stripe_session_id: session.id })
          .limit(1);
        if (!existingAttr || existingAttr.length === 0) {
          await supabase.from("reseller_attributions").insert({
            reseller_id: bidResellerId,
            subject_type: "user",
            subject_user_id: userId,
            status: "active",
            source: "code",
            promotion_code_id: null,
            metadata: {
              scope: "report_order",
              business_id: businessId,
              stripe_session_id: session.id,
              reconciled_from_webhook: true,
              stripe_event_id: event.id,
              applied_discount_pct: bidPromoTier ? Number(bidPromoTier) : 0,
            },
          });
        }
      } catch (err) {
        console.warn(
          "[blockid:stripe] reseller_attributions reconciliation failed",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // A$3 One-Click Guest Analysis — checkout.session.completed handler.
  // -------------------------------------------------------------------------
  //
  // Phase 2. Fires when /api/guest-analysis/create-order has minted a
  // Stripe Checkout Session for the A$3 inc. GST One-Click SKU. The row was
  // inserted with status='pending' before Stripe was called; this handler
  // guards the transition to 'paid' and stamps the payment intent.
  //
  // Idempotency:
  //   - Outer claimWebhookEvent() dedupes duplicate Stripe deliveries.
  //   - Guarded UPDATE (WHERE status='pending') makes a second delivery a
  //     no-op even if the outer dedup missed.
  //
  // G37 F1-1: a failed pending→paid update THROWS RetryableWebhookError —
  // the route answers 5xx and releases the event claim so Stripe's retry
  // runs this again (a retry never re-charges; it only re-delivers). Before
  // this, the order stayed `pending` with the money taken and nothing ran.
  // Everything after the flip is best-effort and never throws.
  async function handleGuestAnalysisCompleted(
    session: Stripe.Checkout.Session,
    event: Stripe.Event,
  ): Promise<void> {
    const guestAnalysisId = session.metadata?.guest_analysis_id;
    if (!guestAnalysisId || typeof guestAnalysisId !== "string") {
      console.warn(
        "[blockid:stripe] guest_analysis webhook missing guest_analysis_id",
        { session_id: session.id },
      );
      return;
    }

    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : null;

    const { data: paidRows, error: updErr } = await supabase
      .from("guest_analyses")
      .update({
        status: "paid",
        stripe_payment_intent: paymentIntentId,
        // Legacy, misnamed: this column is stamped with the INTENDED 300 at
        // session creation, long before any money moves — see migration 0128.
        // Kept in sync here only so old readers stay consistent.
        amount_paid_aud_cents: session.amount_total ?? 300,
        // The honest one. NULL everywhere except where Stripe itself has
        // confirmed a payment, so `paid_amount_aud_cents IS NOT NULL` is the
        // only safe "did they actually pay us" predicate.
        paid_amount_aud_cents: session.amount_total ?? null,
      })
      .eq("id", guestAnalysisId)
      // G42: a reconcile pass may have closed the row (`abandoned`/`expired`)
      // before this late event — the buyer paid, so it still has to run.
      .in("status", ["pending", "abandoned", "expired"])
      // G37 D36: the returned row says THIS delivery made the →paid
      // transition (a replay returns none) — everything below keys off it.
      .select("id, email, user_id");

    if (updErr) {
      console.error(
        "[blockid:stripe] guest_analyses paid update failed — asking Stripe to retry",
        { code: updErr.code, message: updErr.message, id: guestAnalysisId },
      );
      throw new RetryableWebhookError(`guest_analyses paid update failed: ${updErr.message ?? updErr.code ?? "unknown"}`);
    }

    const paidRow = Array.isArray(paidRows) ? (paidRows[0] as { id: string; email: string | null; user_id?: string | null } | undefined) : undefined;
    let startRun = Boolean(paidRow);
    if (paidRow) {
      console.info(`[blockid:stripe] guest_analysis ${guestAnalysisId} → paid (session ${session.id})`);
    } else {
      // Nothing flipped: a second event for this session, or no such order.
      const { data: current, error: readErr } = await supabase.from("guest_analyses").select("status").eq("id", guestAnalysisId).maybeSingle();
      const status = (current as { status?: string } | null)?.status ?? null;
      // `paid` = an earlier delivery flipped it but may have died before the
      // runner started; the runner's own paid→analyzing claim keeps it single.
      startRun = status === "paid";
      console.info(`[blockid:stripe] guest_analysis ${guestAnalysisId} not flipped (status ${status ?? "none"}, session ${session.id})`);
      if (!current && !readErr) {
        const { sendOpsAlert } = await import("@/lib/ops-alert");
        await Promise.resolve(
          sendOpsAlert(`🚨 [P1] Paid guest checkout has no order row\nGuest order ${guestAnalysisId}, Stripe session ${session.id}.\nAction: check the payment in Stripe; refund or deliver by hand.`),
        ).catch(() => undefined);
      }
    }

    // G37 D36: the optional "Keep me posted" box from the review dialog —
    // recorded only now that Stripe confirmed payment, for the buyer's
    // address on the order row, and only on the delivery that flipped it.
    if (paidRow && session.metadata?.follow_up_consent) {
      await import("@/lib/guest-analysis/checkout-consent")
        .then(({ recordCheckoutFollowUpConsent }) =>
          recordCheckoutFollowUpConsent({ metadata: session.metadata as Record<string, string>, order: paidRow }),
        )
        .catch((err) => console.warn("[blockid:stripe] follow-up consent skipped", String(err)));
    }

    // Not awaited (Stripe wants a fast 2xx), but TRACKED (G37 F1-1): deploy
    // retirement waits for the run; a run that never starts or dies leaves
    // the row `paid`/`analyzing` for the paid-order sweep (report-order-drain).
    if (startRun) {
      void import("@/lib/guest-analysis/start-runner")
        .then(({ startGuestAnalysisRunner }) => startGuestAnalysisRunner(guestAnalysisId, "stripe_webhook"))
        .catch((err) => {
          console.error("[blockid:stripe] runner start import failed", String(err));
        });
    }

    // Once per Checkout session, not per event (G42): a second event for the
    // same session used to book the sale again.
    await recordGuestSale(supabase, { session, guestAnalysisId, eventKey: event.id, source: "webhook:stripe" });
  }

  // -------------------------------------------------------------------------
  // Money Finder A$3 report (funding_report scope) — T0242.
  // -------------------------------------------------------------------------
  //
  // The lifecycle lives in @/lib/funding/reports (handleFundingReportCompleted)
  // so it is unit-tested without the webhook's infra. Generation awaits here
  // on purpose: the emailed link must point at a finished report, and a
  // thrown error asks Stripe to retry (row stays pending_payment until the
  // paid update succeeds, so a retry is safe).
  async function handleFundingReportPaid(
    session: Stripe.Checkout.Session,
    event: Stripe.Event,
  ): Promise<void> {
    const { handleFundingReportCompleted } = await import("@/lib/funding/reports");
    const result = await handleFundingReportCompleted(session, event.id);
    console.info(
      `[blockid:stripe] funding_report ${result.reportId ?? "?"} → ${result.skipped ?? "generated"} (session ${session.id})`,
    );
    if (!result.ok && result.skipped !== "missing_report_id") {
      // The buyer paid and the row is still pending_payment (G42).
      throw new RetryableWebhookError(`funding_report not recorded: ${result.skipped ?? "unknown"}`);
    }
    if (result.skipped === "already_processed" || !result.ok) return;

    // G35 D25: a Pricing v5 Money Finder session books `report_funding`
    // (A$19); the A$3 SKU keeps `funding_report_3aud`.
    const fundingSku = session.metadata?.sku ?? "sku_funding_report_3aud";
    const fundingV5 = fundingSku === "report_funding";
    await recordRevenueEvent({
      userId: null,
      planId: null,
      stripeEventId: event.id,
      grossCents: session.amount_total ?? 0,
      currency: session.currency ?? "aud",
      kind: fundingV5 ? "report_funding" : "funding_report_3aud",
      detail: {
        session_id: session.id,
        funding_report_id: result.reportId,
        sku: fundingSku,
        email: session.metadata?.email ?? session.customer_email ?? null,
        ...(fundingV5 ? { pricing_version: "v5" } : {}),
      },
    });
    if (fundingV5) {
      emitEventSafe({
        name: "payg_paid",
        params: {
          tier: "funding",
          sku: "report_funding",
          paid_via: "card",
          gross_aud_cents: session.amount_total ?? 0,
          order_id: result.reportId ?? "",
          session_id: session.id,
        },
        source: "webhook:stripe",
        consentGranted: true,
      });
    }

    // G14-S33: the guest A$3 rail has no browser tag after Stripe returns
    // (the tracker on /funding/report/[id] only fires when the buyer opens
    // the link), so the paid event is emitted here as server truth. The
    // credits / plan rails emit from POST /api/funding/report.
    emitEventSafe({
      name: "funding_report_paid",
      params: {
        paid_via: "one_off",
        report_id: result.reportId ?? "",
        gross_aud_cents: session.amount_total ?? 0,
      },
      source: "webhook:stripe",
      consentGranted: true,
    });
  }

  // -------------------------------------------------------------------------
  // Startup Package (founder_package) — one-off purchase handler.
  // -------------------------------------------------------------------------
  //
  // Fires from checkout.session.completed when metadata.plan === "founder_package".
  // Idempotent by three natural keys:
  //   (a) the outer claimWebhookEvent() row on stripe_webhook_events.event_id;
  //   (b) startup_package_purchases.stripe_session_id UNIQUE;
  //   (c) grantCredits() tags each credit_transactions row with the session id
  //       so a repeat delivery within the retry window is deduped there too.
  async function handleStartupPackagePurchase(
    session: Stripe.Checkout.Session,
    event: Stripe.Event,
  ): Promise<void> {
    const userId = session.metadata?.blockid_user_id;
    const projectId = session.metadata?.project_id ?? null;
    if (!userId) {
      console.warn(
        "[blockid:stripe] founder_package session missing blockid_user_id",
        { session_id: session.id },
      );
      return;
    }

    // (a) Grant the 25 seed credits. Non-fatal: an already-granted transaction
    //     surfaces as ok:false and we still proceed to insert the purchase
    //     row so the founder's account state remains consistent.
    const seedCredits = 25;
    try {
      await grantCredits(userId, seedCredits, "package_seed", {
        plan: "founder_package",
        session_id: session.id,
        stripe_event_id: event.id,
      });
    } catch (err) {
      console.warn(
        "[blockid:stripe] founder_package grantCredits failed",
        err,
      );
    }

    // (a2) Three months of Founder Radar (G11 §4h, T0247): stamp
    //      app_users.money_radar_until (migration 0319). `can(user,
    //      "money_radar")` reads it through entitlements/timed-grants.
    //      ADDITIVE (review 2026-09-10 #12): a re-purchase extends the live
    //      window — `max(existing, now) + 90d` via extendTimedGrant — so a
    //      second package on day 30 ends on day 180, not day 120. Never
    //      shortens a window support already widened (the `or` keeps NULL
    //      and earlier stamps only). Non-fatal.
    try {
      const { data: radarRow } = await supabase
        .from("app_users")
        .select("money_radar_until")
        .eq("id", userId)
        .maybeSingle();
      const radarUntil = extendTimedGrant(
        (radarRow as { money_radar_until?: unknown } | null)?.money_radar_until ?? null,
        STARTUP_PACKAGE_RADAR_DAYS,
      );
      const { error: radarErr } = await supabase
        .from("app_users")
        .update({ money_radar_until: radarUntil })
        .eq("id", userId)
        .or(`money_radar_until.is.null,money_radar_until.lt.${radarUntil}`);
      if (radarErr) {
        console.warn(
          "[blockid:stripe] founder_package money_radar_until update failed",
          radarErr,
        );
      }
    } catch (err) {
      console.warn(
        "[blockid:stripe] founder_package money_radar_until threw",
        err,
      );
    } finally {
      invalidateTimedGrants(userId);
    }

    // (b) Insert purchase row. UNIQUE(stripe_session_id) makes this idempotent.
    if (projectId) {
      try {
        const { insertPurchase } = await import(
          "@/lib/startup-package/repo"
        );
        await insertPurchase({
          user_id: userId,
          project_id: projectId,
          stripe_session_id: session.id,
          stripe_price_id:
            session.line_items?.data?.[0]?.price?.id ?? null,
          seed_credits: seedCredits,
        });
      } catch (err) {
        console.warn(
          "[blockid:stripe] founder_package insertPurchase failed",
          err,
        );
      }

      // (c) Seed the Day-0 dataroom templates against the founder's project.
      try {
        const email = session.customer_email ?? session.metadata?.blockid_email;
        if (email) {
          const { seedDataroomTemplates } = await import(
            "@/lib/dataroom/seed-templates"
          );
          const result = await seedDataroomTemplates({
            projectId,
            userId,
            email: email.toLowerCase().trim(),
          });
          if (!result.ok || result.failed.length > 0) {
            console.warn(
              "[blockid:stripe] founder_package dataroom seed partial",
              { failed: result.failed, uploaded: result.uploaded },
            );
          }
        }
      } catch (err) {
        console.warn(
          "[blockid:stripe] founder_package seedDataroomTemplates failed",
          err,
        );
      }

      // (d) Stamp package_purchased_at on the project so downstream UIs
      //     (weekly digest, dashboard) can gate off a single boolean.
      const { error: projErr } = await supabase
        .from("projects")
        .update({ package_purchased_at: new Date().toISOString() })
        .eq("id", projectId)
        .eq("user_id", userId);
      if (projErr) {
        console.warn(
          "[blockid:stripe] founder_package projects.update failed",
          projErr,
        );
      }
    }

    // Revenue analytics — same shape as credit-pack path so the CFO reports
    // aggregate one-off SKUs together.
    await recordRevenueEvent({
      userId,
      planId: "founder_package",
      stripeEventId: event.id,
      grossCents: session.amount_total ?? 0,
      currency: session.currency ?? "aud",
      kind: "startup_package",
      detail: { session_id: session.id, project_id: projectId },
    });
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  function planIdFromPrice(priceId: string): string | null {
    return (
      Object.entries(STRIPE_PRICE_MAP).find(
        ([, id]) => id === priceId,
      )?.[0] ?? null
    );
  }

  /** The app's record of the user's current subscription (one row per user). Null on miss / error. */
  async function readRecordedSubscription(
    userId: string | null,
  ): Promise<{ stripe_subscription_id?: string | null; status?: string | null } | null> {
    if (!userId) return null;
    try {
      const { data } = await supabase
        .from("subscription_trial_state")
        .select("stripe_subscription_id, status")
        .eq("user_id", userId)
        .maybeSingle();
      return (data as { stripe_subscription_id?: string | null; status?: string | null } | null) ?? null;
    } catch {
      return null;
    }
  }

  /** The customer's subscriptions per Stripe (read-only list); null when Stripe cannot be asked. */
  async function listCustomerSubscriptions(customerId: string): Promise<Stripe.Subscription[] | null> {
    const stripe = getStripe();
    if (!stripe) return null;
    try {
      const page = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 });
      return Array.isArray(page?.data) ? page.data : null;
    } catch (err) {
      console.warn(
        "[blockid:stripe] subscription list failed — falling back to the recorded subscription",
        err instanceof Error ? err.message : String(err),
      );
      return null;
    }
  }

  async function upsertTrialState(
    userId: string,
    planId: string | null,
    sub: Stripe.Subscription,
  ): Promise<void> {
    const customerId = typeof sub.customer === "string" ? sub.customer : null;
    const toIso = (secs: number | null | undefined) =>
      secs ? new Date(secs * 1000).toISOString() : null;

    // Some Stripe SDK versions expose current_period_end at the item level.
    const item = sub.items?.data?.[0] as
      | (Stripe.SubscriptionItem & { current_period_end?: number })
      | undefined;
    type SubWithLegacyPeriod = Stripe.Subscription & {
      current_period_end?: number;
    };
    const legacyPeriodEnd = (sub as SubWithLegacyPeriod).current_period_end;
    const currentPeriodEnd = item?.current_period_end ?? legacyPeriodEnd ?? null;

    // G18-D: never clobber a known plan_id with NULL — omit the column when
    // the caller could not resolve one (the checkout handler seeded it).
    const row: Record<string, unknown> = {
      user_id: userId,
      stripe_customer_id: customerId,
      stripe_subscription_id: sub.id,
      trial_start: toIso(sub.trial_start),
      trial_end: toIso(sub.trial_end),
      status: sub.status,
      current_period_end: toIso(currentPeriodEnd),
      cancel_at_period_end: sub.cancel_at_period_end ?? false,
      updated_at: new Date().toISOString(),
    };
    if (planId) row.plan_id = planId;
    await supabase.from("subscription_trial_state").upsert(row, { onConflict: "user_id" });
  }

  async function recordRevenueEvent(args: RevenueEventInput): Promise<void> {
    await insertRevenueEvent(supabase, args);
  }
}

export const dynamic = "force-dynamic";
