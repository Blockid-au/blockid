// G37 D36 — the optional "Keep me posted" box in the Full report
// review-before-pay dialog.
//
// The box is UNTICKED by default and never touches price, button state or
// checkout. When ticked, create-order stamps `follow_up_consent=<wording
// version>` on the Checkout Session metadata (server-set, so a client cannot
// forge it on someone else's session). The Stripe webhook calls this ONLY
// after its guarded pending→paid update actually transitioned the order —
// i.e. payment is confirmed — and records the consent for the BUYER's e-mail
// (the address on the order row) with method `report_checkout`. Never before
// payment; an abandoned checkout records nothing.

import { recordMarketingConsent } from "@/lib/consent";
import { REPORT_CHECKOUT_CONSENT_VERSION, isKnownConsentVersion } from "@/lib/email/marketing-consent-copy";

export interface CheckoutConsentInput {
  /** Checkout Session metadata (server-written by create-order). */
  metadata: Record<string, string> | null | undefined;
  /** The paid order row (email = buyer's address). */
  order: { id: string; email: string | null; user_id?: string | null };
}

export interface CheckoutConsentDeps {
  record?: typeof recordMarketingConsent;
}

/** Records the follow-up consent when the paid session carries it. Never throws. */
export async function recordCheckoutFollowUpConsent(
  input: CheckoutConsentInput,
  deps: CheckoutConsentDeps = {},
): Promise<"recorded" | "not_requested" | "failed"> {
  const version = input.metadata?.follow_up_consent;
  if (!version) return "not_requested";
  const email = typeof input.order.email === "string" ? input.order.email.trim().toLowerCase() : "";
  if (!email.includes("@")) return "failed";
  try {
    const ok = await (deps.record ?? recordMarketingConsent)({
      email,
      userId: input.order.user_id ?? null,
      granted: true,
      method: "report_checkout",
      version: isKnownConsentVersion(version) ? version : REPORT_CHECKOUT_CONSENT_VERSION,
      detail: { interest: "report", guest_order_id: input.order.id },
    });
    return ok ? "recorded" : "failed";
  } catch (err) {
    console.error("[guest-analysis:consent] follow-up consent write failed", err instanceof Error ? err.message : String(err));
    return "failed";
  }
}
