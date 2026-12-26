"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useEarlyInput } from "@/lib/use-early-input";
import { useHydrated } from "@/lib/use-hydrated";
import { CheckCircle2, Send } from "lucide-react";
import {
  FOLLOW_UP_CONSENT_LABEL,
  FOLLOW_UP_INTERESTS,
  FOLLOW_UP_INTEREST_LABELS,
  type FollowUpInterest,
} from "@/lib/email/marketing-consent-copy";
import { interestFromTopic, topicForInterest } from "@/lib/leads/model";

// Mirrors CONTACT_TOPICS in app/api/lead/route.ts — the API normalises
// anything else to "general".
const TOPICS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "general", label: "General question" },
  { value: "demo", label: "Book a demo" },
  { value: "sales", label: "Sales / plans" },
  { value: "support", label: "Support" },
  { value: "legal", label: "Legal / privacy" },
  { value: "partnership", label: "Partnership" },
  { value: "press", label: "Press" },
];

export function topicFromSearch(raw: string | null | undefined): string {
  const v = (raw ?? "").trim().toLowerCase();
  return TOPICS.some((t) => t.value === v) ? v : "general";
}

/** `?feature=` → a `[a-z0-9_-]{1,64}` slug or null (G20-F1 hidden-feature cards). */
export function featureFromSearch(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  return /^[a-z0-9_-]{1,64}$/.test(v) ? v : null;
}

type FieldErrors = Partial<Record<"email" | "message", string>>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function ContactForm() {
  // QA-3 P1-9: `/contact?topic=demo|legal|…` pre-selects the request; the
  // topic rides on the lead so the support alert subject and /admin/leads
  // carry it. G37 D36: the visible choice is the INTEREST (demo / reports /
  // partnership / guides / other), defaulted from `?topic=`; the routing
  // topic follows it (topicForInterest) and keeps URL-only topics (legal…).
  const searchParams = useSearchParams();
  const urlTopic = topicFromSearch(searchParams?.get("topic"));
  const [interest, setInterest] = React.useState<FollowUpInterest>(() => interestFromTopic(urlTopic));
  const topic = topicForInterest(interest, urlTopic);
  // G20-F1: `/contact?topic=sales&feature=<key>` from a hidden feature's
  // "Talk to us" card — the key rides on the lead payload so the founder
  // sees which not-offered surface was asked for. Anything but a slug is dropped.
  const feature = featureFromSearch(searchParams?.get("feature"));
  // Honeypot — hidden from humans (and screen readers); bots that fill every
  // field trip it and the API drops the submission silently.
  const [companyWebsite, setCompanyWebsite] = React.useState("");
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [message, setMessage] = React.useState("");
  // G37 D36 — express follow-up consent. UNTICKED by default (Spam Act 2003).
  const [consent, setConsent] = React.useState(false);
  const [status, setStatus] = React.useState<
    "idle" | "submitting" | "success" | "error"
  >("idle");
  const [errorMsg, setErrorMsg] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [sentInterest, setSentInterest] = React.useState<FollowUpInterest>("other");
  // G37 F2-1 — the box was ticked: the confirmation e-mail carries the opt-in button.
  const [sentConsent, setSentConsent] = React.useState(false);
  const hydrated = useHydrated();
  const interestRef = useEarlyInput<HTMLSelectElement>(interest, (v) => setInterest(v as FollowUpInterest));
  const nameRef = useEarlyInput<HTMLInputElement>(name, setName);
  const emailRef = useEarlyInput<HTMLInputElement>(email, setEmail);
  const messageRef = useEarlyInput<HTMLTextAreaElement>(message, setMessage);
  const consentRef = useEarlyInput<HTMLInputElement, boolean>(consent, setConsent);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: FieldErrors = {};
    if (!EMAIL_RE.test(email.trim())) errs.email = "Enter a valid e-mail address, like you@example.com.";
    if (!message.trim()) errs.message = "Tell us a little about what you need.";
    setFieldErrors(errs);
    if (errs.email || errs.message) {
      setErrorMsg("Please fix the highlighted fields.");
      // Move focus to the first invalid field so keyboard / screen-reader users land on it.
      (errs.email ? emailRef.current : messageRef.current)?.focus();
      return;
    }

    setStatus("submitting");
    setErrorMsg("");

    try {
      const res = await fetch("/api/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "contact",
          email: email.trim(),
          company_website: companyWebsite,
          payload: {
            name: name.trim(),
            message: message.trim(),
            topic,
            interest,
            consent,
            ...(feature ? { feature } : {}),
          },
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setSentInterest(interest);
        setSentConsent(consent);
        setStatus("success");
        setName("");
        setEmail("");
        setMessage("");
        setConsent(false);
      } else {
        setStatus("error");
        setErrorMsg(data.error || "Something went wrong. Please try again.");
      }
    } catch {
      setStatus("error");
      setErrorMsg("Network error. Please try again.");
    }
  };

  if (status === "success") {
    return (
      <div className="rounded-xl border border-line-subtle bg-accent-soft p-8 text-center shadow-1">
        <CheckCircle2
          strokeWidth={1.75}
          className="mx-auto h-10 w-10 text-action mb-4"
        />
        <h3 className="font-display text-lg font-bold text-primary mb-2">
          Message sent!
        </h3>
        <p className="text-sm text-secondary" role="status">
          Thanks for reaching out. A person will reply within one business day
          (Sydney time). We have e-mailed you a confirmation
          {sentInterest === "demo" ? " with what to expect and a link to the sample report" : ""}.
          {sentConsent ? " To get updates, press \u201cYes, keep me posted\u201d in that e-mail \u2014 nothing is sent until you do." : ""}
        </p>
        <button
          type="button"
          onClick={() => setStatus("idle")}
          className="mt-4 inline-flex min-h-11 items-center rounded-md text-sm text-action hover:underline cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          Send another message
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      {/* Honeypot: off-screen, tabindex -1, autocomplete off. Real users never see it. */}
      <div aria-hidden="true" className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden">
        <label htmlFor="contact-company-website">Company website</label>
        <input
          id="contact-company-website"
          name="company_website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={companyWebsite}
          onChange={(e) => setCompanyWebsite(e.target.value)}
        />
      </div>
      <div>
        <label
          htmlFor="contact-interest"
          className="block text-sm font-medium text-primary mb-1.5"
        >
          I&rsquo;m interested in
        </label>
        <select
          id="contact-interest"
          ref={interestRef}
          name="interest"
          value={interest}
          onChange={(e) => setInterest(e.target.value as FollowUpInterest)}
          className="w-full h-11 rounded-lg border border-line bg-surface px-4 text-sm text-primary placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface transition-colors duration-(--dur-base)"
        >
          {FOLLOW_UP_INTERESTS.map((v) => (
            <option key={v} value={v}>
              {FOLLOW_UP_INTEREST_LABELS[v]}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label
          htmlFor="contact-name"
          className="block text-sm font-medium text-primary mb-1.5"
        >
          Name
        </label>
        <input
          id="contact-name"
          ref={nameRef}
          type="text"
          name="name"
          autoComplete="name"
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name"
          className="w-full h-11 rounded-lg border border-line bg-surface px-4 text-sm text-primary placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface transition-colors duration-(--dur-base)"
        />
      </div>
      <div>
        <label
          htmlFor="contact-email"
          className="block text-sm font-medium text-primary mb-1.5"
        >
          Email <span className="text-bear" aria-hidden="true">*</span>
        </label>
        <input
          id="contact-email"
          ref={emailRef}
          type="email"
          name="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          required
          aria-required="true"
          aria-invalid={fieldErrors.email ? true : undefined}
          aria-describedby={fieldErrors.email ? "contact-email-error" : undefined}
          className="w-full h-11 rounded-lg border border-line bg-surface px-4 text-sm text-primary placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface transition-colors duration-(--dur-base)"
        />
        {fieldErrors.email && (
          <p id="contact-email-error" className="mt-1 text-xs text-bear">
            {fieldErrors.email}
          </p>
        )}
      </div>
      <div>
        <label
          htmlFor="contact-message"
          className="block text-sm font-medium text-primary mb-1.5"
        >
          Message <span className="text-bear" aria-hidden="true">*</span>
        </label>
        <textarea
          id="contact-message"
          ref={messageRef}
          name="message"
          aria-required="true"
          aria-invalid={fieldErrors.message ? true : undefined}
          aria-describedby={fieldErrors.message ? "contact-message-error" : undefined}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="How can we help?"
          required
          rows={5}
          className="w-full rounded-lg border border-line bg-surface px-4 text-sm text-primary placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface transition-colors duration-(--dur-base) py-3 resize-none"
        />
        {fieldErrors.message && (
          <p id="contact-message-error" className="mt-1 text-xs text-bear">
            {fieldErrors.message}
          </p>
        )}
      </div>
      <div className="flex items-start gap-2.5">
        <input
          id="contact-consent"
          ref={consentRef}
          name="consent"
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-line focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2"
          data-testid="contact-consent"
        />
        <label htmlFor="contact-consent" className="text-xs leading-relaxed text-secondary">
          {FOLLOW_UP_CONSENT_LABEL}
        </label>
      </div>
      <p className="text-xs text-muted">
        We reply to your request either way — the box only covers follow-up after that, and only once you confirm it from the e-mail we send.
      </p>
      {errorMsg && (
        <p className="text-sm text-bear" role="alert">{errorMsg}</p>
      )}
      <button
        type="submit"
        disabled={!hydrated || status === "submitting"}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-action px-5 text-sm font-semibold text-on-action hover:bg-action-hover transition-colors duration-(--dur-base) cursor-pointer disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      >
        {status === "submitting" ? (
          <span className="flex items-center gap-2">
            <span className="h-3.5 w-3.5 rounded-full border-2 border-on-action/30 border-t-on-action animate-spin" />
            Sending...
          </span>
        ) : (
          <>
            Send Message <Send strokeWidth={1.75} className="h-4 w-4" />
          </>
        )}
      </button>
    </form>
  );
}
