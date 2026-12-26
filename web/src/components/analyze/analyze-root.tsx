"use client";

import type { FinalReportUpdate } from "./full-report-panel";

// AnalyzeRoot — the /analyze route's client-side state machine.
//
// Phases:
//   1. INTAKE   — user drops a deck / pastes a URL / types an idea.
//   2. CONFIRM  — after /api/intake settles, load /api/svi/report-estimate
//                 (real per-context cost) then show AnalyzeCostModal.
//   3. LIVE     — mount the variant panel keyed to intake.inputKind.
//                 Each panel drives its own real progress (deck slides
//                 walked from intake.structured.slides; site EventSource
//                 to /api/site-crawl/stream; idea lab stage card from
//                 intake.context) then fires onDone(intake).
//   4. RESULTS  — <AnalyzeResults intake={intake} finalReport={findingReport?.analysisId === analysisId && findingReport?.intake === intake ? findingReport.report : null} /> derives StageBanner,
//                 SviScoreRing, radar, gaps, actions from the intake.
//
// This ships the "honesty" fix flagged by prior review: handleConfirm()
// now actually calls the backend instead of only flipping UI state and
// animating a fake sequence.

import * as React from "react";
import dynamic from "next/dynamic";
import { SmartIntake, smartIntakeSeed, type SmartIntakeSubmission } from "./smart-intake";
import { AnalyzeCostModal, type CostRow } from "./analyze-cost-modal";
import { SavedAnalysisPanel } from "./saved-analysis-panel";
import { FreeSummaryPanel } from "./free-summary-panel";
import { LEGACY_REPORT_CENTS, PAYG_OFF_VIEW, audFromCents, tierPriceLabel, type PaygView } from "@/lib/pricing/payg-copy";
import { FULL_REPORT_PRODUCT_NAME } from "@/lib/pricing/full-report-offer";
import { FreeReportEmailPanel, type FreeReportEmailError } from "./free-report-email-panel";
import { FreeReportPayPanel, type FreeReportCreditQuote, type FreeReportPayQuote } from "./free-report-pay-panel";
import { ArtefactGatePanel } from "./artefact-gate-panel";
import {
  GuestPaidCheckout,
  type GuestInputType,
} from "./guest-paid-checkout";
import { plannedAgentsFor } from "@/lib/analyze/agent-plan";
import {
  clearPendingIntake,
  clearSignupIntake,
  submissionFromQuery,
  takePendingIntake,
  takeSignupIntake,
} from "@/lib/analyze/pending-intake";
import { claimedMessage, savedAnalysisPath } from "@/lib/analyses/summary";
import {
  FREE_REPORT_ALLOWANCE_USED,
  FREE_REPORT_HONEYPOT_FIELD,
  FREE_REPORT_IP_LIMIT,
} from "@/lib/reports/free-grants-rules";
import type { FreeReportCopy } from "@/lib/reports/free-report-copy";
import type { IntakeResult } from "@/lib/intake/analyze-input";
import type { IntakeContext } from "@/lib/intake/detect-context";
import type { AgentRole } from "@/lib/report-pipeline/types";
import { sviStageToCanonical } from "@/lib/journey-vocabulary";
import { DataPurposeNote } from "@/components/legal/data-purpose-note";
// 26/09 — the live stage timeline: the upload card while the intake request
// is in flight, then the pipeline timeline at the top of the results.
import { IntakeProgressCard, LiveRunTimeline, mergeLiveView } from "./tbr-stage-timeline";
import type { LiveViewUpdate } from "./full-report-panel";
import type { IntakeUploadProgress } from "@/lib/analyses/first-analysis/stage-timeline";
import { AiReportNotice } from "@/components/legal/ai-report-notice";
import { intakeKindOf, reportIntake } from "@/lib/analytics/visit-beacon";

const DeckReaderPanel = dynamic(
  () => import("./deck-reader-panel").then((m) => m.DeckReaderPanel),
  { ssr: false },
);
const SiteVisitorPanel = dynamic(
  () => import("./site-visitor-panel").then((m) => m.SiteVisitorPanel),
  { ssr: false },
);
const IdeaLabPanel = dynamic(
  () => import("./idea-lab-panel").then((m) => m.IdeaLabPanel),
  { ssr: false },
);
const AnalyzeResults = dynamic(
  () => import("./analyze-results").then((m) => m.AnalyzeResults),
  { ssr: false },
);
// S32-B — the full first analysis: "What we read", the valuation working and
// the seven C-level sections, streamed in from the background job.
const FullReportPanel = dynamic(
  () => import("./full-report-panel").then((m) => m.FullReportPanel),
  { ssr: false },
);

// G25-C: `email` — a guest is asked where the report goes BEFORE the run;
// `pay` — the third run: the A$3 quote, nothing was run.
type Phase = "intake" | "email" | "pay" | "confirm" | "live" | "results";

/** localStorage key for the address a guest gave — the second run is one click. */
export const REPORT_EMAIL_STORAGE_KEY = "blockid_report_email";

function rememberedEmail(): string | null {
  try {
    const v = window.localStorage.getItem(REPORT_EMAIL_STORAGE_KEY);
    return v && v.includes("@") ? v : null;
  } catch {
    return null;
  }
}

function rememberEmail(email: string): void {
  try {
    window.localStorage.setItem(REPORT_EMAIL_STORAGE_KEY, email);
  } catch {
    /* private mode / blocked storage — the panel simply asks again next time */
  }
}

/** Fill `{n}` / `{count}` / `{email}` in a status line. Client-safe (no catalogue import). */
export function fillFreeReportLine(template: string, tokens: Record<string, string | number | null | undefined>): string {
  return template.replace(/\{([a-zA-Z0-9]+)\}/g, (whole, key: string) => {
    const v = tokens[key];
    return v === null || v === undefined ? whole : String(v);
  });
}

/**
 * Guest paid-report copy (G35 P5). Flag OFF → today's legacy one-off wording,
 * byte-identical; flag ON → the one public offer, the Full Business Report
 * at the view's display price (G37 D33: Snapshot is no longer sold, so a
 * stale `?payg=snapshot` link reads as Full). Pure; pinned by
 * analyze-root.test.tsx.
 */
export function guestPaidCopy(view: PaygView, _tier: "snapshot" | "full" = "full") {
  if (!view.enabled) {
    const price = audFromCents(LEGACY_REPORT_CENTS);
    return {
      banner: `Paid report · ${price} inc. GST · emailed as a PDF`,
      cta: `Continue — ${price} report`,
      title: `Your ${price} report`,
      oneOff: `One-off ${price} inc. GST`,
      checkoutPrice: price,
      tierName: undefined as string | undefined,
      tier: undefined as "snapshot" | "full" | undefined,
      quoteLabel: null as string | null,
    };
  }
  const tierName = FULL_REPORT_PRODUCT_NAME;
  const price = tierPriceLabel(view, "full");
  return {
    banner: `${tierName} · ${price} inc. GST · e-mailed as a PDF`,
    cta: `Continue — ${tierName} ${price}`,
    title: `Your ${tierName} — ${price}`,
    oneOff: `One-off ${tierName} ${price} inc. GST`,
    checkoutPrice: price,
    tierName: tierName as string | undefined,
    tier: "full" as "snapshot" | "full" | undefined,
    quoteLabel: `${tierName} ${price} inc. GST` as string | null,
  };
}

interface AnalyzeRootProps {
  /** ?tier=free|paid — controls whether a paid tier is pre-selected. */
  tier?: "free" | "paid";
  /** G35 P5 — server-read Pricing v5 view. Omitted → flag OFF (today's copy). */
  payg?: PaygView;
  /** G35 P5 (D26) — `?payg=snapshot|full` from a /pricing link; Full by default. Flag ON only. */
  paygTier?: "snapshot" | "full";
  /** G25-C: the free-allowance copy, resolved server-side (EN / VI). */
  freeReportCopy: FreeReportCopy;
  /**
   * Server-resolved session state. When false and `tier === "paid"` the
   * confirm step sells the A$3 guest report instead of spending credits the
   * visitor does not have. Undefined means "unknown" — we then fall back to
   * the 401 signal from /api/svi/report-estimate.
   */
  authenticated?: boolean;
  /** G37: the signed-in account's address — the card checkout sends the report and receipt there. */
  accountEmail?: string;
  /** G37: review-dialog language. */
  locale?: "en" | "vi";
  /**
   * `?q=` from the homepage hero — the text or URL the visitor already typed.
   * When present the analysis runs against it on mount so nobody is asked to
   * type the same thing twice.
   */
  initialQuery?: string;
  /** `?kind=` — which variant the hero classified before navigating. */
  initialKind?: string;
  /**
   * `?resume=signup` — this visitor was shown the account wall, made an
   * account, and has come straight back. The run they were promised is free,
   * so it starts immediately rather than routing through a credit
   * confirmation nobody warned them about.
   */
  resumedFromSignup?: boolean;
  /**
   * `?claimed=` — how many earlier runs the signup actually attached to the
   * new account. A real number from the auth endpoint; 0 means say nothing.
   */
  claimed?: number;
}

/**
 * Should the run start without the confirm modal?
 *
 * The free path costs nothing, so an extra "yes I meant it" click after the
 * visitor already pressed the hero button is pure friction — that is the
 * double-entry this exists to kill. Anything that can spend credits or take
 * money (a signed-in run, or `?tier=paid`) still goes through the confirm
 * step, because price must always be shown before it is charged.
 */
export function shouldAutoRun(opts: {
  tier?: "free" | "paid";
  authenticated?: boolean;
  /**
   * Returning from the signup gate. This exact run was promised free before
   * the account existed, so showing a credit confirmation now would be a
   * bait and switch — and a brand-new account has no credits to satisfy it
   * with, so the CTA would be disabled and the promise simply broken.
   */
  resumedFromSignup?: boolean;
}): boolean {
  if (opts.tier === "paid") return false;
  if (opts.resumedFromSignup) return true;
  return opts.authenticated === false;
}

// Placeholder per-agent credit cost used before the live estimate arrives
// so the modal has something to render immediately.
const PLACEHOLDER_AGENT_COST: Record<AgentRole, number> = {
  ceo: 1.5,
  cfo: 1.5,
  cto: 1.0,
  cpo: 1.0,
  cmo: 1.0,
  cro: 1.0,
  clo: 1.0,
  chro: 0.5,
  ciso: 0.5,
  cdo: 0.5,
  coo: 0.5,
};

interface EstimateResult {
  rows: CostRow[];
  total: number;
  fullTeardown?: number;
  balance?: number;
  canAfford?: boolean;
  signInRequired?: boolean;
}

/** Build a placeholder estimate off just the intake context. */
function placeholderEstimate(context?: IntakeContext): EstimateResult {
  const stage = context ? sviStageToCanonical(context.stage) : "idea";
  const planned = plannedAgentsFor(stage);
  const rows: CostRow[] = planned.map((p) => ({
    planned: p,
    credits: PLACEHOLDER_AGENT_COST[p.agent] ?? 0.75,
  }));
  const total = rows.reduce((sum, r) => sum + r.credits, 0);
  const fullTeardown = Object.values(PLACEHOLDER_AGENT_COST).reduce(
    (a, b) => a + b,
    0,
  );
  return { rows, total, fullTeardown };
}

/** POST /api/intake with the SmartIntake submission. */
/** Mirrors DECK_MAX_BYTES on the server (25 MB) — client copy only. */
const FILE_MAX_MB = 25;

export interface GuestIdentity {
  /** The address the report goes to (required for a guest — G25-C). */
  email: string;
  /** The hidden field's value — empty for a person. */
  honeypot: string;
  /** G34-BT2 EM05 — the separate, unticked marketing opt-in. */
  marketingConsent?: boolean;
}

async function postIntake(
  sub: SmartIntakeSubmission,
  tier: "free" | "paid" = "free",
  guest?: GuestIdentity | null,
  payWith?: "credits",
  onUpload?: (loaded: number, total: number, uploaded: boolean) => void,
): Promise<Response> {
  // `tier` rides along so the server-side gate can let a guest heading for
  // the A$3 guest checkout straight through. It only ever widens the gate —
  // it never charges anything and never grants credits.
  if (sub.file) {
    const form = new FormData();
    form.set("file", sub.file);
    if (sub.text) form.set("text", sub.text);
    if (sub.url) form.set("url", sub.url);
    form.set("tier", tier);
    if (payWith) form.set("payWith", payWith);
    if (guest) {
      form.set("email", guest.email);
      form.set(FREE_REPORT_HONEYPOT_FIELD, guest.honeypot);
      if (guest.marketingConsent) form.set("marketing_consent", "1");
    }
    // 26/09: a file goes up through XHR so the page can show real upload
    // bytes (fetch has no upload progress); same request, same cookies.
    if (onUpload && typeof XMLHttpRequest !== "undefined") return xhrPost("/api/intake", form, onUpload);
    return fetch("/api/intake", { method: "POST", body: form });
  }
  const body: Record<string, string> = { tier };
  if (payWith) body.payWith = payWith;
  if (sub.text) body.text = sub.text;
  if (sub.url) body.url = sub.url;
  if (guest) {
    body.email = guest.email;
    body[FREE_REPORT_HONEYPOT_FIELD] = guest.honeypot;
    if (guest.marketingConsent) body.marketing_consent = "1";
  }
  return fetch("/api/intake", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * The upload card's first snapshot, taken when the visitor presses Analyse
 * (26/09). `variant` names what was sent so a website or typed text is not
 * titled "Uploading…" (27/09 review). Exported for the test.
 */
export function initialIntakeProgress(file: File | null | undefined, now: number = Date.now(), variant?: SmartIntakeSubmission["variant"]): IntakeUploadProgress {
  return {
    hasFile: Boolean(file),
    source: file ? "file" : variant === "url" ? "website" : "text",
    filename: file?.name ?? null,
    loaded: 0,
    total: file?.size ?? 0,
    uploaded: false,
    startedAt: now,
    uploadedAt: null,
    at: now,
  };
}

/**
 * POST a form through XMLHttpRequest, reporting upload progress, and hand
 * the answer back as a fetch Response so every caller reads it the same way.
 */
function xhrPost(url: string, body: FormData, onUpload: (loaded: number, total: number, uploaded: boolean) => void): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (e) => onUpload(e.loaded, e.lengthComputable ? e.total : 0, false);
    xhr.upload.onload = (e) => onUpload(e.loaded, e.lengthComputable ? e.total : e.loaded, true);
    xhr.onload = () => {
      const code = xhr.status;
      const noBody = code === 204 || code === 205 || code === 304;
      resolve(new Response(noBody ? null : xhr.responseText, { status: code, headers: { "content-type": xhr.getResponseHeader("content-type") ?? "application/json" } }));
    };
    xhr.onerror = () => reject(new Error("Network error — please retry."));
    xhr.onabort = () => reject(new Error("The upload was interrupted — please retry."));
    xhr.send(body);
  });
}

/**
 * Which guest SKU (if any) this submission can be sold as. The guest API
 * (`/api/guest-analysis/create-order`) accepts `pitch_file` and
 * `website_url`; G37 adds `description` (a typed idea, sold as the Full
 * Business Report) when payg_enabled is on — with the flag OFF a typed idea
 * has no A$3 SKU and stays on the free / credits path.
 */
export function guestInputTypeFor(
  intake: IntakeResult | null,
  sub: SmartIntakeSubmission | null,
  opts: { payg?: boolean } = {},
): GuestInputType | null {
  if (!intake) return null;
  if (intake.inputKind === "pitch_deck" && sub?.file) return "pitch_file";
  if (intake.inputKind === "website" && guestUrlFor(intake, sub)) {
    return "website_url";
  }
  if (opts.payg && guestDescriptionFor(intake, sub)) return "description";
  return null;
}

/**
 * G25-C: the guest SKU from the SUBMISSION alone — when the gate answers
 * "pay" the server never classified the input (it runs nothing), so the pay
 * panel decides from what the visitor handed over. G37: typed text is
 * sellable as `description` when payg_enabled is on.
 */
export function guestInputTypeForSubmission(
  sub: SmartIntakeSubmission | null,
  opts: { payg?: boolean } = {},
): GuestInputType | null {
  if (!sub) return null;
  if (sub.file) return "pitch_file";
  if (guestUrlFor(null, sub)) return "website_url";
  return opts.payg && guestDescriptionFor(null, sub) ? "description" : null;
}

/** G37: the typed description to sell (never a bare URL; the server validates length). */
export function guestDescriptionFor(intake: IntakeResult | null, sub: SmartIntakeSubmission | null): string {
  const text = (sub?.text ?? intake?.rawText ?? "").trim();
  if (!text || guestUrlFor(null, { variant: "idea", text } as SmartIntakeSubmission)) return "";
  return text;
}

/** Best-effort recovery of the site URL the visitor supplied. */
export function guestUrlFor(
  intake: IntakeResult | null,
  sub: SmartIntakeSubmission | null,
): string {
  const candidate = sub?.url ?? sub?.text ?? intake?.rawText ?? "";
  const trimmed = candidate.trim();
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:" ? trimmed : "";
  } catch {
    return "";
  }
}

export function AnalyzeRoot({
  tier = "free",
  payg = PAYG_OFF_VIEW,
  paygTier = "full",
  freeReportCopy,
  authenticated,
  accountEmail,
  locale = "en",
  initialQuery,
  initialKind,
  resumedFromSignup = false,
  claimed = 0,
}: AnalyzeRootProps) {
  // G35 P5 — the paid-guest copy for this view / tier (OFF = today's words).
  const paidCopy = guestPaidCopy(payg, paygTier);
  const [phase, setPhase] = React.useState<Phase>("intake");
  const [submission, setSubmission] =
    React.useState<SmartIntakeSubmission | null>(null);
  const [intake, setIntake] = React.useState<IntakeResult | null>(null);
  // Row id from POST /api/intake. `null` means the save failed — the analysis
  // is still valid, we just have no permalink to offer and say nothing about
  // saving. See SavedAnalysisPanel.
  const [findingReport, setFindingReport] = React.useState<FinalReportUpdate | null>(null);
  const [analysisId, setAnalysisId] = React.useState<string | null>(null);
  const [intakeLoading, setIntakeLoading] = React.useState(false);
  const [estimate, setEstimate] = React.useState<EstimateResult | null>(null);
  const [estimateLoading, setEstimateLoading] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const inFlightRef = React.useRef(false);
  const [creditsCharged, setCreditsCharged] = React.useState<number | null>(null);
  const [ocrOffered, setOcrOffered] = React.useState(false);
  const [guestCheckoutOpen, setGuestCheckoutOpen] = React.useState(false);
  // G37 UI review — what the visitor entered, handed back to the input box
  // by "Add more detail" / "Change what I entered" (nonce remounts the box).
  const [editSeed, setEditSeed] = React.useState<{ submission: SmartIntakeSubmission; nonce: number } | null>(null);
  // Bumped when the free-summary card reports a send, so the full-report
  // panel re-polls at once and the guest's locked sections open without a
  // reload.
  const [unlockNonce, setUnlockNonce] = React.useState(0);
  // 26/09 — the upload in flight (real XHR bytes) and the latest poll of
  // the report job, for the stage timelines at the top of the page.
  const [intakeProgress, setIntakeProgress] = React.useState<IntakeUploadProgress | null>(null);
  const [liveView, setLiveView] = React.useState<LiveViewUpdate | null>(null);
  const onLiveView = React.useCallback((u: LiveViewUpdate) => {
    setLiveView((prev) => mergeLiveView(prev && prev.analysisId === u.analysisId ? prev : null, u));
  }, []);
  // G25-C — the address a guest gave for the report (remembered on this
  // browser so the second run is one click), the server's verdict on it,
  // the quote when the allowance is used, and the run's own free-report
  // facts (which of the two, where it goes, whether the cap queued it).
  const [reportEmail, setReportEmail] = React.useState<string | null>(null);
  const [emailError, setEmailError] = React.useState<FreeReportEmailError>(null);
  const [payInfo, setPayInfo] = React.useState<{
    quote: FreeReportPayQuote | null;
    payHref: string;
    /** Signed-in only: the credit price of running THIS input, and whether the balance covers it. */
    credits: FreeReportCreditQuote | null;
    /** Server refused the credit charge (balance moved) — shown on the panel. */
    creditsError?: boolean;
  } | null>(null);
  const [freeReportInfo, setFreeReportInfo] = React.useState<{
    sequenceNo: number | null;
    remaining: number;
    queued: boolean;
    emailTo: string | null;
  } | null>(null);
  // Whether the run parked behind the e-mail ask should auto-start.
  const pendingAutoRunRef = React.useRef<boolean | undefined>(undefined);
  React.useEffect(() => {
    // Post-hydration read of a per-browser convenience; the server render
    // has no address and the first client render must agree with it.
    const remembered = rememberedEmail();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only; read once after mount
    if (remembered) setReportEmail(remembered);
  }, []);

  /** POST /api/svi/report-estimate with the freshly-detected context. */
  const loadEstimate = React.useCallback(
    async (context: IntakeContext | undefined) => {
      setEstimateLoading(true);
      const placeholder = placeholderEstimate(context);
      setEstimate(placeholder);
      // The server already told the page the visitor is anonymous: the
      // estimate route would answer 401 (its guest signal) and the browser
      // would log a console error on every guest analysis (live QA
      // 2026-09-15). Take the guest branch without the round trip.
      if (authenticated === false) {
        setEstimate({ ...placeholder, signInRequired: true });
        setEstimateLoading(false);
        return;
      }
      try {
        const res = await fetch("/api/svi/report-estimate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ context }),
        });
        if (res.status === 401) {
          setEstimate({ ...placeholder, signInRequired: true });
          return;
        }
        if (!res.ok) {
          // Keep the placeholder rows so the user still sees something —
          // the surface just won't show live balance/canAfford.
          return;
        }
        const data = (await res.json()) as {
          ok: boolean;
          agentsPlanned?: AgentRole[];
          totalCredits?: number;
          fullTeardownCost?: number;
          balance?: number;
          canAfford?: boolean;
        };
        if (!data.ok || !Array.isArray(data.agentsPlanned)) return;
        const stageKey = context ? sviStageToCanonical(context.stage) : "idea";
        const planned = plannedAgentsFor(stageKey);
        // Match the estimator's returned agent list against the planned
        // lineup so the tier chips (opus/sonnet/haiku) stay in sync.
        const rows: CostRow[] = data.agentsPlanned.map((agent) => {
          const match = planned.find((p) => p.agent === agent);
          const perAgentCost =
            data.totalCredits && data.agentsPlanned!.length > 0
              ? Math.round(
                  (data.totalCredits / data.agentsPlanned!.length) * 100,
                ) / 100
              : PLACEHOLDER_AGENT_COST[agent] ?? 0.75;
          return {
            planned: match ?? { agent, tier: "sonnet" },
            credits: perAgentCost,
          };
        });
        setEstimate({
          rows,
          total: data.totalCredits ?? placeholder.total,
          fullTeardown: data.fullTeardownCost ?? placeholder.fullTeardown,
          balance: data.balance,
          canAfford: data.canAfford,
        });
      } catch {
        // Network hiccup — placeholder is already staged, keep it.
      } finally {
        setEstimateLoading(false);
      }
    },
    [authenticated],
  );

  /**
   * SmartIntake handed us a submission. Fire /api/intake, then move to
   * confirm and kick off the estimate load.
   */
  async function handleSubmit(
    sub: SmartIntakeSubmission,
    opts?: { autoRun?: boolean; guest?: GuestIdentity; payWith?: "credits" },
  ) {
    // AF10: one submission at a time — a double click or Enter-spam must not
    // start two runs (two jobs, two free reports).
    if (inFlightRef.current) return;
    setSubmission(sub);
    setErrorMsg(null);
    // G25-C — a guest is asked where the report goes BEFORE anything runs.
    // The panel is ALWAYS shown to a guest (pre-filled with the address
    // remembered on this browser, so the second run is one click) — never
    // sent silently: on a shared machine the previous visitor's inbox must
    // not receive this startup's report (review 2026-09-21). The run is
    // parked and resumes with the same auto-run decision it arrived with.
    const isGuest = authenticated !== true;
    const guest: GuestIdentity | null = isGuest ? (opts?.guest ?? null) : null;
    if (isGuest && !guest) {
      pendingAutoRunRef.current = opts?.autoRun;
      setAwaitingHandoff(false);
      setPhase("email");
      return;
    }
    // AF11: a file over the cap is refused here, before minutes of upload.
    if (sub.file && sub.file.size > FILE_MAX_MB * 1024 * 1024) {
      reportIntake({ surface: "analyze", kind: "deck", outcome: "rejected", reason: "file_too_large" });
      setErrorMsg(`That file is too large — the maximum is ${FILE_MAX_MB} MB. Try a compressed PDF or paste the deck text instead.`);
      setPhase("intake");
      return;
    }
    setIntakeLoading(true);
    inFlightRef.current = true;
    setIntakeProgress(initialIntakeProgress(sub.file, undefined, sub.variant));
    const onUpload = (loaded: number, total: number, uploaded: boolean) =>
      setIntakeProgress((prev) =>
        prev
          ? {
              ...prev,
              loaded,
              total: total || prev.total,
              uploaded: prev.uploaded || uploaded,
              uploadedAt: prev.uploadedAt ?? (uploaded ? Date.now() : null),
              at: Date.now(),
            }
          : prev,
      );
    // AF01: an error must be visible. A guest submits from the e-mail step,
    // which never renders `errorMsg` — so every failure goes back to the
    // intake box, where the error banner is.
    const fail = (message: string) => {
      setErrorMsg(message);
      setPhase("intake");
      setIntakeLoading(false);
    };
    try {
      const res = await postIntake(sub, tier, guest, opts?.payWith, onUpload);
      if (res.status === 402) {
        // The credit charge was refused (balance changed since the quote).
        // Stay on the quote with the fresh numbers — nothing ran, nothing
        // was charged, and the uploaded file is still in hand.
        const body = (await res.json().catch(() => null)) as { credits?: FreeReportCreditQuote | null } | null;
        setPayInfo((prev) => ({
          quote: prev?.quote ?? null,
          payHref: prev?.payHref ?? "/workspace/reports/business",
          credits: body?.credits ?? prev?.credits ?? null,
          creditsError: true,
        }));
        setPhase("pay");
        setIntakeLoading(false);
        return;
      }
      if (res.status === 400 && isGuest) {
        // Only an address verdict (required / invalid / disposable) goes back
        // to the ask; any other 400 (a malformed body) is the generic error.
        const body = (await res.json().catch(() => null)) as { reason?: string } | null;
        const reason = body?.reason ?? "";
        if (reason === "email_required" || reason === "email_invalid" || reason === "email_disposable") {
          setEmailError(reason === "email_disposable" ? "disposable" : reason === "email_required" ? "required" : "invalid");
          pendingAutoRunRef.current = opts?.autoRun;
          setPhase("email");
          setIntakeLoading(false);
          return;
        }
      }
      if (res.status === 429) {
        const body = (await res.json().catch(() => null)) as { reason?: string } | null;
        fail(
          body?.reason === FREE_REPORT_IP_LIMIT
            ? freeReportCopy.ipLimit
            : body?.reason === "ocr_busy"
              ? "Image reading is busy right now. Try again in a minute, or upload a PDF with selectable text."
              : "Slow down — rate limited. Try again in a minute.",
        );
        return;
      }
      if (res.status === 413) {
        // Either our typed cap or (before 2026-09-19) nginx's bare page —
        // both mean the same thing to the founder, except an image, whose
        // reading cap is smaller than the deck cap (AF11).
        const body413 = (await res.json().catch(() => null)) as { reason?: string } | null;
        if (body413?.reason === "image_too_large") {
          fail("This image is too large to read. Crop it to the relevant part or export a smaller PNG, JPEG or WebP.");
          return;
        }
        fail(
          `That file is too large — the maximum is ${FILE_MAX_MB} MB. Try a compressed PDF or paste the deck text instead.`,
        );
        return;
      }
      if (!res.ok) {
        const failure = await res.json().catch(() => ({})) as { reason?: string };
        const imageErrors: Record<string, string> = {
          needs_input: "Not enough readable text in this image. Upload a clearer image or paste the text.",
          invalid_image: "This image could not be decoded. Re-export it as PNG, JPEG or WebP.",
          unsupported_image: "Upload PNG, JPEG or WebP. Other image formats are not supported yet.",
          animated_image: "Animated images are not supported. Upload a still PNG, JPEG or WebP.",
          ocr_failed: "Image text could not be read. Upload a clearer image or paste the text.",
          ocr_timeout: "Reading this image took too long. Crop to the relevant text or paste it.",
        };
        const generic: Record<string, string> = {
          intake_failed: "We could not read this input just now — nothing was charged. Try again in a minute, or paste the text instead.",
          invalid_body: "The upload did not arrive complete. Please try again.",
        };
        fail(
          imageErrors[failure.reason ?? ""] ??
            generic[failure.reason ?? ""] ??
            (res.status >= 500
              ? "Our server hit a problem reading this input — nothing was charged. Try again in a minute."
              : "Something went wrong. Try again or contact support."),
        );
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        reason?: string;
        used?: number;
        price?: FreeReportPayQuote;
        credits?: FreeReportCreditQuote | null;
        creditsCharged?: number;
        payHref?: string;
        freeReport?: { sequenceNo: number | null; remaining: number; queued: boolean; emailTo: string | null } | null;
        analysisId?: string | null;
      } & IntakeResult;
      // The quote. A 200 with `ok: false` and this reason means the two
      // free reports are used and the server deliberately declined to run
      // — nothing was analysed and nothing was spent. It is NOT an error
      // and must never be rendered as one: the price is shown, then the
      // existing A$3 path takes over.
      if (data.ok === false && data.reason === FREE_REPORT_ALLOWANCE_USED) {
        // G37 UI review P1: the address given on the e-mail step goes on to
        // the review dialog — set it BEFORE this early return.
        if (guest) {
          setReportEmail(guest.email);
          setEmailError(null);
          rememberEmail(guest.email);
        }
        setPayInfo({
          quote: data.price ?? null,
          payHref: data.payHref ?? "/workspace/reports/business",
          credits: data.credits ?? null,
        });
        setPhase("pay");
        setIntakeLoading(false);
        return;
      }
      if (!data.ok) {
        fail("Something went wrong. Try again or contact support.");
        return;
      }
      if (guest) {
        setReportEmail(guest.email);
        setEmailError(null);
        rememberEmail(guest.email);
      }
      setFreeReportInfo(data.freeReport ?? null);
      setIntake(data);
      setAnalysisId(
        typeof data.analysisId === "string" ? data.analysisId : null,
      );
      setCreditsCharged(typeof data.creditsCharged === "number" ? data.creditsCharged : null);
      // AF09: the run now has a permalink — a reload reopens THIS run instead
      // of rebuilding it from `?q=` (a second job and a second free report).
      if (typeof data.analysisId === "string") {
        try {
          window.history.replaceState(window.history.state, "", savedAnalysisPath(data.analysisId));
        } catch {
          /* non-browser test env */
        }
      }
      setOcrOffered(
        data.inputKind === "pitch_deck" &&
          Boolean(
            data.warnings?.some((w) => /pdf.*(?:ocr|no extractable text)|image-only/i.test(w)),
          ),
      );
      // Default to the shared rule rather than to "show the modal". An
      // anonymous free run costs the visitor nothing, so the confirm step has
      // no price to disclose — and for an anonymous caller the modal renders
      // a SIGN IN link in place of the run button, which walled run 1 for
      // anyone who typed into the box on /analyze instead of arriving from
      // the hero. Run 1 is meant to be completely unwalled on every path.
      // AF02: when the server already started the report (a free grant, a
      // credit-paid run, or an entitled member), a confirm/credits modal
      // would only be a way to lose it — closing it dropped a running report.
      const serverStarted = Boolean(data.freeReport) || typeof data.creditsCharged === "number" || authenticated === true;
      const autoRun =
        opts?.autoRun ??
        (serverStarted ? true : shouldAutoRun({ tier, authenticated, resumedFromSignup }));
      if (autoRun) {
        setPhase("live");
        setRunning(true);
      } else {
        setPhase("confirm");
      }
      // Fire-and-forget — modal shows placeholder rows immediately, then
      // real estimate rewires them when it resolves.
      void loadEstimate(data.context);
    } catch (e) {
      fail(e instanceof Error ? e.message : "Network error — please retry.");
    } finally {
      inFlightRef.current = false;
      setAwaitingHandoff(false);
      setIntakeLoading(false);
      setIntakeProgress(null);
    }
  }

  // ── Hero handoff ───────────────────────────────────────────────────
  // The homepage hero parks its submission in the pending-intake store and
  // navigates here. Claim it on mount and run — the visitor typed once and
  // should never be asked to type again. If the store is empty (hard reload,
  // shared link) `?q=` rebuilds a text/URL submission. A deck that lost its
  // bytes falls through to the intake box with an explanation.
  const autoRanRef = React.useRef(false);
  const [deckHandoffLost, setDeckHandoffLost] = React.useState(false);
  // Whether a handoff is expected on this render. Derived from the URL only
  // (never from the module store), so the server HTML and the first client
  // render agree — otherwise the visitor sees an empty box flash before the
  // run starts, which is the exact "type it again" moment being removed.
  const [awaitingHandoff, setAwaitingHandoff] = React.useState(
    () => Boolean(initialQuery) || initialKind === "deck" || resumedFromSignup,
  );

  React.useEffect(() => {
    if (autoRanRef.current) return;
    autoRanRef.current = true;
    // Order matters: the in-memory handoff (a hero click, File handle intact)
    // beats the written-down one, which beats rebuilding from `?q=`.
    const parked = takePendingIntake() ?? takeSignupIntake();
    const sub = parked ?? submissionFromQuery({ q: initialQuery, kind: initialKind });
    if (!sub) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- post-hydration claim of the client-only pending-intake store; the initial state is URL-derived so server and first client render agree
      if (initialKind === "deck") setDeckHandoffLost(true);
      setAwaitingHandoff(false);
      return;
    }
    void handleSubmit(sub, {
      autoRun: shouldAutoRun({ tier, authenticated, resumedFromSignup }),
    });
    // Mount-only: the handoff is single-shot by construction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Guest A$3 path ─────────────────────────────────────────────────
  // `?tier=paid` on an anonymous visit means "I want the paid report" — the
  // credits flow is useless to someone with no account. Sell them the same
  // A$3 One-Click Report that /one-click-report sells, using the identical
  // upload-pitch → create-order → Stripe contract.
  const isAnonymous =
    authenticated === false ||
    (authenticated === undefined && estimate?.signInRequired === true);
  const guestInputType = guestInputTypeFor(intake, submission, { payg: payg.enabled });
  const guestSellable = tier === "paid" && isAnonymous && !!guestInputType;

  /** Confirm modal → guest checkout, or advance to the live variant panel. */
  function handleConfirm() {
    if (!intake) return;
    if (guestSellable) {
      setGuestCheckoutOpen(true);
      return;
    }
    setPhase("live");
    setRunning(true);
  }

  /** Variant panel finished → mount results view. */
  const handleVariantDone = React.useCallback(
    (_i?: IntakeResult) => {
      setRunning(false);
      setPhase("results");
    },
    [],
  );

  /**
   * "Add more detail" / "Change what I entered" (G37 UI review P1): back to
   * the input box with EVERYTHING kept — the typed description, URL, file
   * and the e-mail — and the description field focused. Unlike
   * handleReset ("Analyse another"), nothing typed is thrown away.
   */
  function handleBackToEdit() {
    const keep = submission;
    handleReset();
    if (keep) setEditSeed({ submission: keep, nonce: Date.now() });
  }

  function handleReset() {
    // The run's permalink (AF09) goes back to the empty intake URL.
    try {
      if (window.location.pathname !== "/analyze") window.history.replaceState(window.history.state, "", "/analyze");
    } catch {
      /* non-browser test env */
    }
    clearPendingIntake();
    clearSignupIntake();
    setPayInfo(null);
    setEmailError(null);
    setFreeReportInfo(null);
    pendingAutoRunRef.current = undefined;
    setDeckHandoffLost(false);
    setAwaitingHandoff(false);
    setPhase("intake");
    setSubmission(null);
    setIntake(null);
    setAnalysisId(null);
    setCreditsCharged(null);
    setLiveView(null);
    setEstimate(null);
    setErrorMsg(null);
    setOcrOffered(false);
    setGuestCheckoutOpen(false);
    setEditSeed(null);
  }

  // G37 UI review — the e-mail ask and the quote replace a taller (or
  // shorter) box; the page kept its scroll position and the new panel's
  // heading sat above the fold / under the sticky header. Bring the panel's
  // top into view when it appears (only when it is out of view).
  React.useEffect(() => {
    if (phase !== "email" && phase !== "pay") return;
    if (typeof document === "undefined") return;
    const el = document.querySelector<HTMLElement>("[data-analyze-step-panel]");
    if (!el || typeof el.scrollIntoView !== "function") return;
    const top = el.getBoundingClientRect().top;
    if (top >= 72 && top <= window.innerHeight * 0.5) return;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, [phase]);

  // ── Render ─────────────────────────────────────────────────────────
  // A real claim count from the signup that just ran. `claimedMessage`
  // returns null for 0, so nothing is said when nothing was claimed.
  const claimedNote = claimedMessage(claimed);

  if (phase === "email") {
    // G25-C — the address ask, before the run. Nothing has been sent to
    // the server yet (or it came back asking for a usable address).
    return (
      <div className="flex w-full flex-col items-center gap-3">
        <FreeReportEmailPanel
          className="scroll-mt-24"
          copy={freeReportCopy.email}
          initialEmail={reportEmail}
          // G37 UI review: ONE optional marketing box per flow. With payg on
          // the review dialog's "Keep me posted" is that box (recorded after
          // payment), so the e-mail step does not ask a second time.
          showMarketingConsent={!payg.enabled}
          serverError={emailError}
          busy={intakeLoading}
          onContinue={(email, honeypot, marketingConsent) => {
            if (!submission) return;
            setEmailError(null);
            void handleSubmit(submission, {
              autoRun: pendingAutoRunRef.current ?? shouldAutoRun({ tier, authenticated, resumedFromSignup }),
              guest: { email, honeypot, marketingConsent },
            });
          }}
          onEdit={(typedEmail) => {
            // Keep an address typed here but not yet sent.
            if (typedEmail.trim()) setReportEmail(typedEmail.trim());
            handleBackToEdit();
          }}
        />
        {/* 26/09 — the upload and reading, live, while the request is in flight. */}
        {intakeLoading && intakeProgress && <IntakeProgressCard progress={intakeProgress} className="w-full max-w-2xl text-left" />}
      </div>
    );
  }

  if (phase === "pay") {
    // G25-C — the third run: the quote. The server ran nothing and charged
    // nothing; the price is on screen before any checkout exists.
    const sellable = guestInputTypeForSubmission(submission, { payg: payg.enabled });
    // G37: a signed-in founder may pay by card too (account address, locked).
    const cardForAccount = authenticated === true && payg.enabled && Boolean(sellable);
    return (
      <div className="flex w-full flex-col items-center gap-3">
        <FreeReportPayPanel
          className="scroll-mt-24"
          copy={freeReportCopy.pay}
          quote={payInfo?.quote ?? null}
          paygQuoteLabel={paidCopy.quoteLabel}
          payHref={payInfo?.payHref ?? "/workspace/reports/business"}
          credits={authenticated === true ? (payInfo?.credits ?? null) : null}
          creditsError={payInfo?.creditsError === true}
          busy={intakeLoading}
          onRecheck={
            authenticated === true && submission
              ? () => {
                  void handleSubmit(submission);
                }
              : undefined
          }
          onPayWithCredits={
            authenticated === true && submission && payInfo?.credits?.canAfford
              ? () => {
                  // The price was on screen and the founder pressed pay:
                  // run straight away, no second confirmation.
                  void handleSubmit(submission, { autoRun: true, payWith: "credits" });
                }
              : undefined
          }
          authenticated={authenticated === true}
          guestSellable={Boolean(sellable)}
          onGuestCheckout={sellable ? () => setGuestCheckoutOpen(true) : undefined}
          onCardCheckout={cardForAccount ? () => setGuestCheckoutOpen(true) : undefined}
          onEdit={handleBackToEdit}
        />
        {sellable && (authenticated !== true || cardForAccount) && (
          <GuestPaidCheckout
            open={guestCheckoutOpen}
            onClose={() => setGuestCheckoutOpen(false)}
            inputType={sellable}
            file={submission?.file ?? null}
            url={guestUrlFor(null, submission)}
            description={sellable === "description" ? guestDescriptionFor(null, submission) : undefined}
            initialEmail={(authenticated === true ? accountEmail : reportEmail) ?? undefined}
            emailLocked={authenticated === true && Boolean(accountEmail)}
            priceLabel={paidCopy.checkoutPrice}
            initialTier={paidCopy.tier}
            locale={locale}
            onEdit={handleBackToEdit}
          />
        )}
      </div>
    );
  }

  if (phase === "intake") {
    // A handoff is in flight — show that the run is starting rather than an
    // empty box the visitor might start retyping into.
    if (awaitingHandoff && !errorMsg) {
      return (
        <div
          className="flex w-full flex-col items-center gap-3 rounded-2xl border border-line-subtle bg-surface-raised px-6 py-10"
          data-testid="analyze-handoff-starting"
          role="status"
          aria-live="polite"
        >
          <span
            aria-hidden
            className="h-6 w-6 animate-spin rounded-full border-2 border-line border-t-action motion-reduce:animate-none"
          />
          <p className="text-sm font-medium text-primary">
            Starting your analysis…
          </p>
          <p className="text-xs text-muted">
            Using what you already entered — no need to type it again.
          </p>
          {intakeProgress && <IntakeProgressCard progress={intakeProgress} className="mt-2 w-full max-w-2xl text-left" />}
          {claimedNote && (
            <p className="text-xs text-secondary" data-testid="analyze-claimed-note">
              {claimedNote}
            </p>
          )}
        </div>
      );
    }
    return (
      <div className="flex w-full flex-col items-center gap-3">
        {claimedNote && (
          <div
            role="status"
            className="w-full rounded-xl border border-line-subtle bg-surface-sunken px-4 py-3 text-sm text-secondary"
            data-testid="analyze-claimed-note"
          >
            {claimedNote}
          </div>
        )}
        {deckHandoffLost && (
          <div
            role="status"
            className="w-full rounded-xl border border-line-subtle bg-surface-sunken px-4 py-3 text-sm text-secondary"
            data-testid="analyze-deck-handoff-lost"
          >
            Your deck did not make it through the page refresh — files can’t
            travel in a link. Drop it here once and the analysis starts.
          </div>
        )}
        <SmartIntake
          key={editSeed?.nonce ?? "fresh"}
          onSubmit={(sub) => {
            reportIntake({ surface: "analyze", kind: intakeKindOf(sub), outcome: "started" });
            void handleSubmit(sub);
          }}
          busy={intakeLoading}
          initialValue={editSeed ? smartIntakeSeed(editSeed.submission) : undefined}
          autoFocus={Boolean(editSeed)}
        />
        {/* G34 DC10 — the purpose line at the intake box. */}
        <DataPurposeNote testId="analyze-data-purpose" />
        {intakeLoading && (intakeProgress ? (
          <IntakeProgressCard progress={intakeProgress} className="w-full text-left" />
        ) : (
          <p className="text-xs text-tertiary">
            Reading your input…
          </p>
        ))}
        {errorMsg && (
          <div
            role="alert"
            className="w-full rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-primary"
            data-testid="analyze-error"
          >
            {errorMsg}
          </div>
        )}
        <p className="text-[11px] uppercase tracking-wider text-tertiary">
          {tier === "paid" ? paidCopy.banner : freeReportCopy.intakeBanner}
        </p>
      </div>
    );
  }

  const stageLabel = intake?.context
    ? sviStageToCanonical(intake.context.stage).replace(/_/g, " ")
    : "unknown";
  const lineupCount = estimate?.rows.length ?? 0;

  return (
    <div className="w-full">
      {intake?.structured.imageSource && <p className="mb-4 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm" role="status">Image extraction is unverified. {intake.structured.imageSource.visualAnalysis === "not_performed" ? "Only OCR text was read; charts and diagrams were not interpreted." : "Visual observations may be incomplete or approximate."} Confirm financial figures against the original.</p>}
      {ocrOffered && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-primary"
          data-testid="analyze-ocr-banner"
        >
          <span>
            This PDF has no readable text. Upload a text-selectable PDF, paste the text, or upload individual PNG, JPEG or WebP pages. Image OCR reads text only.
          </span>

        </div>
      )}

      <AnalyzeCostModal
        open={phase === "confirm" && !!estimate && !guestCheckoutOpen}
        onClose={handleReset}
        onConfirm={handleConfirm}
        rows={estimate?.rows ?? []}
        totalCredits={estimate?.total}
        fullTeardownCredits={estimate?.fullTeardown}
        // A guest buying the A$3 report is not spending credits, so the
        // balance / affordability gate must not disable the CTA.
        creditBalance={guestSellable ? undefined : estimate?.balance}
        estimateLoading={estimateLoading}
        signInHref={
          !guestSellable && estimate?.signInRequired
            ? "/auth/login?next=/analyze"
            : undefined
        }
        ctaLabel={guestSellable ? paidCopy.cta : "Run analysis"}
        title={guestSellable ? paidCopy.title : "Confirm the analysis"}
        subtitle={
          guestSellable
            ? `Detected stage: ${stageLabel} · ${lineupCount} agents run on your input. ${paidCopy.oneOff} — emailed as a PDF, no account needed.`
            : `Detected stage: ${stageLabel} · ${lineupCount} agents will run.`
        }
      />

      {guestInputType && (
        <GuestPaidCheckout
          open={guestCheckoutOpen}
          onClose={() => setGuestCheckoutOpen(false)}
          inputType={guestInputType}
          file={submission?.file ?? null}
          url={guestUrlFor(intake, submission)}
          description={guestInputType === "description" ? guestDescriptionFor(intake, submission) : undefined}
          initialEmail={reportEmail ?? undefined}
          priceLabel={paidCopy.checkoutPrice}
          initialTier={paidCopy.tier}
          locale={locale}
          onEdit={handleBackToEdit}
        />
      )}

      {errorMsg && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-primary"
          data-testid="analyze-error"
        >
          {errorMsg}
        </div>
      )}

      {phase === "live" && intake && (
        <div className="w-full">
          {intake.inputKind === "pitch_deck" && (
            <DeckReaderPanel intake={intake} onDone={handleVariantDone} />
          )}
          {intake.inputKind === "website" && (
            <SiteVisitorPanel
              seedUrl={submission?.url ?? submission?.text ?? ""}
              pages={(intake.structured.pages ?? []).map((page) => ({
                url: page.url,
                title: page.title,
                status: page.status === "available" ? "fetched" : "error",
              }))}
              totalPages={intake.structured.pages?.length ?? 0}
              complete
              intake={intake}
              onDone={handleVariantDone}
            />
          )}
          {(intake.inputKind === "idea_text" ||
            intake.inputKind === "existing_company_text") && (
            <IdeaLabPanel intake={intake} onDone={handleVariantDone} />
          )}
          {running && (
            <p className="mt-3 text-center text-xs text-tertiary">
              Analysing your input…
            </p>
          )}
        </div>
      )}

      {phase === "results" && intake && (
        <>
          {/* 26/09 — the live stage timeline, first thing on the page: every
              pipeline stage with its status, elapsed time, usual time and
              result, plus a heartbeat, until the report lands below. */}
          {analysisId && (
            <div className="mx-auto mb-6 max-w-6xl px-4 text-left">
              <LiveRunTimeline live={liveView?.analysisId === analysisId ? liveView : null} authenticated={authenticated} />
            </div>
          )}
          <AnalyzeResults intake={intake} finalReport={findingReport?.analysisId === analysisId && findingReport?.intake === intake ? findingReport.report : null} />
          <div className="mx-auto mt-6 flex max-w-6xl flex-col gap-4 px-4 text-left">
            {/* G25-C — which free report this is and where it goes. Facts
                from the API (never invented): sequence, destination, and
                whether today's cap queued it for the cron. */}
            {freeReportInfo && (
              <div
                role="status"
                className="rounded-xl border border-line-subtle bg-surface-sunken px-4 py-3 text-sm text-secondary"
                data-testid="analyze-free-report-status"
                data-sequence={freeReportInfo.sequenceNo ?? undefined}
                data-queued={freeReportInfo.queued ? "1" : "0"}
              >
                <p>
                  {fillFreeReportLine(
                    freeReportInfo.queued ? freeReportCopy.status.queued : freeReportCopy.status.sending,
                    { n: freeReportInfo.sequenceNo, email: freeReportInfo.emailTo ?? "your inbox" },
                  )}
                </p>
                {freeReportInfo.sequenceNo !== null && (
                  <p className="mt-1 text-xs text-tertiary">
                    {freeReportInfo.remaining > 0 ? freeReportCopy.status.remainingOne : freeReportCopy.status.remainingNone}
                  </p>
                )}
              </div>
            )}
            {/* S32-B — the first analysis in full: what we read, the
                valuation working, the seven C-level voices as they land.
                Renders the echo instantly from the intake; everything else
                streams in from the job keyed on the saved row. */}
            {!analysisId && (
              <div
                role="status"
                className="rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-primary"
                data-testid="analyze-save-failed"
              >
                This analysis could not be saved, so the full report did not start. The score above is still yours —
                nothing was charged and no free report was used. Press “Analyse another” and submit it again in a minute.
              </div>
            )}
            <FullReportPanel
              onFinalReport={setFindingReport}
              onView={onLiveView}
              analysisId={analysisId}
              authenticated={authenticated}
              unlockNonce={unlockNonce}
              intake={intake}
              creditsCharged={creditsCharged}
            />
            {/* G38: AI-generated / general information / human review — the web report had no notice. */}
            <AiReportNotice />
            {claimedNote && (
              <div
                role="status"
                className="rounded-xl border border-line-subtle bg-surface-sunken px-4 py-3 text-sm text-secondary"
                data-testid="analyze-claimed-note"
              >
                {claimedNote}
              </div>
            )}
            {/* The ask, after the answer. Value has already been given —
                the score and the range are on screen above this line — so
                the email buys the portable written version, not the result
                itself. Never rendered before `phase === "results"`. */}
            <FreeSummaryPanel
              payg={payg}
              analysisId={analysisId}
              onSent={() => setUnlockNonce((n) => n + 1)}
            />
            <SavedAnalysisPanel
              analysisId={analysisId}
              authenticated={authenticated}
            />
            <ArtefactGatePanel
              authenticated={authenticated}
              analysisPath={analysisId ? savedAnalysisPath(analysisId) : null}
            />
            <div>
              <button
                type="button"
                onClick={handleReset}
                className="rounded-lg border border-line-subtle px-4 py-2 text-sm font-medium text-primary transition-colors hover:border-action"
              >
                Analyse another
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default AnalyzeRoot;
