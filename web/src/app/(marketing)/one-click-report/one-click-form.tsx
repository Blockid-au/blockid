"use client";

/**
 * <OneClickForm /> — client island for the /one-click-report landing page.
 *
 * Two-step flow:
 *   1. If mode === "pitch": POST FormData to /api/guest-analysis/upload-pitch
 *      to obtain { inputValue, filename }.
 *   2. POST JSON to /api/guest-analysis/create-order with the collected
 *      { email, inputType, inputValue, inputFilename? } to receive a Stripe
 *      hosted checkout URL, then hard-navigate the visitor there.
 *
 * The component is mounted twice on the landing page (variant="hero" and
 * variant="final") — each instance owns its own state so both remain
 * interactive independently. Element IDs are namespaced via `variant`
 * to keep labels associated correctly when both mount at once.
 *
 * G37 (payg_enabled ON): the form sells one product, the Full Business
 * Report. Submitting opens the shared review-before-pay dialog
 * (<GuestPaidCheckout>, allow-listed in checkout-entry.guard) with the input
 * and e-mail carried over; only its explicit "Pay A$9.99" button creates the
 * Stripe session. Flag OFF keeps today's direct A$3 flow byte-for-byte.
 */

import { useEarlyInput } from "@/lib/use-early-input";
import { useHydrated } from "@/lib/use-hydrated";
import * as React from "react";
import { ArrowRight, Loader2, Upload, Link as LinkIcon, PenLine } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { LEGACY_REPORT_CENTS, audFromCents, type PaygView } from "@/lib/pricing/payg-copy";
import { GuestPaidCheckout, TERMS_REFUNDS_HREF } from "@/components/analyze/guest-paid-checkout";
import { GUEST_DESCRIPTION_MAX_CHARS, validateGuestDescription } from "@/lib/guest-analysis/description";
import { FULL_REPORT_PRODUCT_NAME, FULL_REPORT_WAIT_MINUTES } from "@/lib/pricing/full-report-offer";

/** G37 UI review: "describe" — the typed description create-order already sells (payg ON only). */
type Mode = "pitch" | "url" | "describe";

/** The input tabs this form offers: the typed description only while payg is on (pure; tested). */
export function oneClickModes(paygOn: boolean): Mode[] {
  return paygOn ? ["describe", "pitch", "url"] : ["pitch", "url"];
}

/** The guest tier this form sells (G37 D33: Full only; Snapshot is no longer sold). */
export type GuestPaygTier = "full";

/** The slice of the server-read PaygView the form needs (serialisable). */
export type OneClickPaygProps = Pick<PaygView, "enabled" | "snapshot" | "full" | "verified">;

interface OneClickFormProps {
  variant?: "hero" | "final";
  /**
   * Pricing v5 P5: `platform_config.payg_enabled` view from the page. OFF
   * (default) = today's single-price form, request body unchanged. ON = the
   * Full Business Report through the review dialog.
   */
  payg?: OneClickPaygProps;
  /** Kept for callers; G37 no longer advertises Verified here. */
  verifiedHref?: string;
}

/**
 * The create-order body. Flag OFF is byte-for-byte the pre-v5 body; flag ON
 * only ADDS `tier` (the guest-analysis API owns what it does with it).
 */
export function guestOrderBody(input: {
  email: string;
  inputType: "pitch_file" | "website_url";
  inputValue: string;
  inputFilename?: string;
  tier?: GuestPaygTier | null;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    email: input.email,
    inputType: input.inputType,
    inputValue: input.inputValue,
    inputFilename: input.inputFilename,
  };
  if (input.tier) body.tier = input.tier;
  return body;
}

/** Submit label: "Review your order — Full Business Report A$9.99" (ON) or today's label (OFF). */
export function oneClickSubmitLabel(payg: OneClickPaygProps | undefined, _tier: GuestPaygTier = "full"): string | null {
  if (!payg?.enabled) return null;
  return `Review your order — ${FULL_REPORT_PRODUCT_NAME} ${payg.full}`;
}

interface UploadResponse {
  inputValue?: string;
  filename?: string;
  error?: string;
}

interface CreateOrderResponse {
  checkoutUrl?: string;
  guestAnalysisId?: string;
  error?: string;
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB — mirror the API.
const ACCEPTED_MIME = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const ACCEPTED_EXT = /\.(pdf|docx)$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const MODE_LABEL: Readonly<Record<Mode, string>> = {
  describe: "Describe your business",
  pitch: "Upload pitch",
  url: "Paste website URL",
};

function focusField(id: string): void {
  if (typeof document === "undefined") return;
  // After the dialog unmounts (its focus return runs first).
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

export function OneClickForm({ variant = "hero", payg }: OneClickFormProps) {
  const ns = variant; // id namespace
  const paygOn = payg?.enabled === true;
  const modes = oneClickModes(paygOn);
  const tier: GuestPaygTier = "full";
  const [reviewOpen, setReviewOpen] = React.useState(false);
  const [mode, setMode] = React.useState<Mode>("pitch");
  const [email, setEmail] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [url, setUrl] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const hydrated = useHydrated();
  const emailRef = useEarlyInput<HTMLInputElement>(email, setEmail);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  // A deck picked before hydration had no listener: replay it through onFilePick.
  React.useEffect(() => {
    const el = fileInputRef.current;
    if (el?.files?.length) el.dispatchEvent(new Event("change", { bubbles: true }));
  }, []);

  const onFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0] ?? null;
    if (!picked) {
      setFile(null);
      return;
    }
    // Client-side guardrails so we fail fast without a wasted upload round-trip.
    if (picked.size > MAX_UPLOAD_BYTES) {
      setErrorMsg("File too large. Max 10 MB.");
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    // Some browsers omit MIME for DOCX; fall back to extension check.
    if (!ACCEPTED_MIME.has(picked.type) && !ACCEPTED_EXT.test(picked.name)) {
      setErrorMsg("Unsupported file type. Upload a PDF or DOCX.");
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    setErrorMsg(null);
    setFile(picked);
  };

  const validate = (): string | null => {
    if (mode === "describe") {
      const checked = validateGuestDescription(description);
      if (!checked.ok) return checked.message;
    } else if (mode === "pitch") {
      if (!file) return "Choose a pitch deck (PDF or DOCX) to continue.";
    } else {
      if (!url.trim()) return "Paste your website URL to continue.";
      if (!isValidUrl(url.trim())) {
        return "That doesn't look like a valid URL. Include https://.";
      }
    }
    if (!email.trim() || !EMAIL_RE.test(email.trim())) {
      return "Enter a valid email so we can send your report.";
    }
    return null;
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const validationError = validate();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }
    setErrorMsg(null);
    if (paygOn) {
      // G37: review first — the dialog's explicit Pay button starts checkout.
      setReviewOpen(true);
      return;
    }
    setSubmitting(true);

    try {
      let inputValue: string;
      let inputFilename: string | undefined;

      if (mode === "pitch") {
        // Step 1 — upload the pitch file, get the server-side path back.
        const fd = new FormData();
        // File is guaranteed non-null here by validate() above.
        fd.append("file", file as File);
        const uploadRes = await fetch("/api/guest-analysis/upload-pitch", {
          method: "POST",
          body: fd,
        });
        const uploadData = (await uploadRes.json()) as UploadResponse;
        if (!uploadRes.ok || !uploadData.inputValue) {
          throw new Error(
            uploadData.error ||
              "Couldn't upload your pitch. Please try again.",
          );
        }
        inputValue = uploadData.inputValue;
        inputFilename = uploadData.filename;
      } else {
        inputValue = url.trim();
      }

      // Step 2 — create the Stripe checkout session.
      const orderRes = await fetch("/api/guest-analysis/create-order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          guestOrderBody({
            email: email.trim().toLowerCase(),
            inputType: mode === "pitch" ? "pitch_file" : "website_url",
            inputValue,
            inputFilename,
            tier: paygOn ? tier : null,
          }),
        ),
      });
      const orderData = (await orderRes.json()) as CreateOrderResponse;
      if (!orderRes.ok || !orderData.checkoutUrl) {
        throw new Error(
          orderData.error ||
            "Couldn't create your order. Please try again in a moment.",
        );
      }

      // Hard navigation to Stripe hosted checkout.
      window.location.href = orderData.checkoutUrl;
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Something went wrong. Please try again.",
      );
      setSubmitting(false);
    }
  };

  return (
    <>
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      {/* Segmented mode toggle */}
      <div
        role="tablist"
        aria-label="Choose input type"
        className={
          "grid gap-1 rounded-xl border border-surface-200 bg-surface-100 p-1 " +
          (modes.length === 3 ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-2")
        }
      >
        {modes.map((m) => {
          const Icon = m === "describe" ? PenLine : m === "pitch" ? Upload : LinkIcon;
          return (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              disabled={!hydrated}
              data-testid={`one-click-mode-${m}-${ns}`}
              onClick={() => {
                setMode(m);
                setErrorMsg(null);
              }}
              className={
                "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 " +
                (mode === m
                  ? "bg-white text-ink-900 shadow-sm"
                  : "text-ink-600 hover:text-ink-800")
              }
            >
              <Icon strokeWidth={1.75} className="h-4 w-4" aria-hidden />
              {MODE_LABEL[m]}
            </button>
          );
        })}
      </div>

      {mode === "describe" ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ns}-description`}>Describe the business</Label>
          <textarea
            id={`${ns}-description`}
            rows={5}
            maxLength={GUEST_DESCRIPTION_MAX_CHARS}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What it does, who it is for, where it is up to — a few sentences is enough."
            aria-describedby={`${ns}-description-hint`}
            data-testid={`one-click-description-${ns}`}
            className="w-full resize-y rounded-xl border border-surface-300 bg-white px-3 py-2.5 text-base text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 sm:text-sm"
          />
          <p id={`${ns}-description-hint`} className="text-xs text-ink-500">
            At least a sentence or two. Add a website or deck later for a deeper report.
          </p>
        </div>
      ) : null}

      {mode === "pitch" ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ns}-pitch-file`}>
            Pitch deck (PDF or DOCX, max 10 MB)
          </Label>
          <label
            htmlFor={`${ns}-pitch-file`}
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-surface-300 bg-surface-50 px-4 py-6 text-center text-sm text-ink-600 transition-colors hover:border-brand-500/50 hover:bg-brand-50/40"
          >
            <Upload strokeWidth={1.75} className="h-5 w-5 text-brand-600" />
            {file ? (
              <>
                <span className="font-medium text-ink-800">{file.name}</span>
                <span className="text-xs text-ink-500">
                  {(file.size / 1024 / 1024).toFixed(2)} MB — click to change
                </span>
              </>
            ) : (
              <>
                <span className="font-medium text-ink-800">
                  Click to choose a file
                </span>
                <span className="text-xs text-ink-500">
                  PDF or DOCX · up to 10 MB
                </span>
              </>
            )}
          </label>
          <input
            ref={fileInputRef}
            id={`${ns}-pitch-file`}
            type="file"
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="sr-only"
            onChange={onFilePick}
          />
        </div>
      ) : mode === "url" ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ns}-url`}>Website URL</Label>
          <Input
            id={`${ns}-url`}
            type="url"
            inputMode="url"
            autoComplete="url"
            placeholder="https://yourstartup.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
      ) : null}

      {paygOn && payg ? (
        <p data-testid={`one-click-tier-${ns}`} className="rounded-xl border border-surface-300 bg-surface-50 px-3 py-2.5 text-sm">
          <span className="font-medium text-ink-800">
            {FULL_REPORT_PRODUCT_NAME} · {payg.full} <span className="font-normal text-ink-500">inc. GST, one-off</span>
          </span>
          <span className="block text-xs text-ink-500">All 16 sections · usually ready in about 5 minutes · e-mailed as a PDF</span>
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${ns}-email`}>Your email (report is sent here)</Label>
        <Input
          id={`${ns}-email`}
          type="email"
          autoComplete="email"
          placeholder="founder@yourstartup.com.au"
          ref={emailRef}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>

      {/* G37 UI review: no "I agree to receive my report" box — delivery is
          part of the purchase, and paying is the agreement to the Terms. */}
      <p className="text-xs text-ink-600" data-testid={`one-click-terms-${ns}`}>
        The report is e-mailed to this address as part of your purchase. By paying you agree to the{" "}
        <a href={TERMS_REFUNDS_HREF} target="_blank" rel="noopener" className="font-medium text-action underline underline-offset-2">
          Terms
        </a>{" "}
        (refunds: clause 3A).
      </p>

      <Button
        type="submit"
        variant="primary"
        size="lg"
        disabled={!hydrated || submitting}
        // Navy palette (G37 UI review): the site's action colour, not the legacy brand blue.
        className="w-full bg-action text-on-action hover:bg-action-hover"
      >
        {submitting ? (
          <>
            <Loader2 strokeWidth={2} className="h-5 w-5 animate-spin" />
            {mode === "pitch" ? "Uploading & starting checkout…" : "Starting checkout…"}
          </>
        ) : (
          <>
            {oneClickSubmitLabel(payg, tier) ?? `Pay ${audFromCents(LEGACY_REPORT_CENTS)} & get my report`}
            <ArrowRight strokeWidth={1.75} className="h-5 w-5" />
          </>
        )}
      </Button>



      <p className="text-center text-xs text-ink-500 leading-relaxed">
        {paygOn && payg
          ? `Not financial advice. GST tax invoice included. Usually ready in about ${FULL_REPORT_WAIT_MINUTES.typical} minutes (at most ${FULL_REPORT_WAIT_MINUTES.max}) after payment, then e-mailed as a PDF.`
          : "Not financial advice. GST tax invoice included. Report emailed in ~2 min after payment."}
      </p>

      {/* aria-live region — errors announced without stealing focus. */}
      <div role="alert" aria-live="polite" className="min-h-[1.25rem]">
        {errorMsg ? (
          <p className="text-sm text-red-600">{errorMsg}</p>
        ) : null}
      </div>
    </form>
    {/* The review dialog is its own <form> — rendered outside this one (no nested forms). */}
    {paygOn ? (
      <GuestPaidCheckout
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        inputType={mode === "describe" ? "description" : mode === "pitch" ? "pitch_file" : "website_url"}
        file={mode === "pitch" ? file : null}
        url={mode === "url" ? url.trim() : undefined}
        description={mode === "describe" ? description.trim() : undefined}
        initialEmail={email.trim().toLowerCase()}
        locale="en"
        onEdit={() => {
          // Back to the form with everything kept; the active field takes focus.
          setReviewOpen(false);
          focusField(`${ns}-${mode === "describe" ? "description" : mode === "pitch" ? "pitch-file" : "url"}`);
        }}
      />
    ) : null}
    </>
  );
}
