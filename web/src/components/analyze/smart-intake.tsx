"use client";

// SmartIntake — a single omni-box on /analyze that accepts a URL paste,
// a file drop (PDF / DOCX / PPTX) or free-text idea copy. The client
// classifier runs debounced 150 ms — URL regex, file MIME sniff, or
// deterministic /api/svi/stage-classify once the text says what the
// business is (a sentence or two). The CTA
// morphs to match the detected variant so the founder always knows
// what action the button will fire.

import * as React from "react";
import { cn } from "@/lib/utils";
import { useEarlyInput } from "@/lib/use-early-input";
import { useHydrated } from "@/lib/use-hydrated";
import { AnimatedSearchFrame } from "@/components/ui/animated-search-frame";
import {
  FileText,
  Globe,
  Loader2,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";

export type IntakeVariant = "url" | "deck" | "idea" | "empty";

const URL_REGEX = /\b(https?:\/\/[^\s]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?)\b/i;
const DECK_MIME_ALLOWLIST = [
  "image/png", "image/jpeg", "image/webp",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword",
  "application/vnd.ms-powerpoint",
];
const DECK_EXT_REGEX = /\.(pdf|docx?|pptx?|png|jpe?g|webp)$/i;
// A description only has to be enough to say what the business is — a sentence
// or two does that. The old 40-word floor turned the hero into a writing task
// and left the CTA reading "Keep typing…" for most real attempts, which is a
// wall in front of the one action the whole page exists to invite. Anything
// shorter than this is genuinely too thin to classify (a bare product name).
const MIN_TOKENS_FOR_TEXT_CLASSIFY = 8;
const DEBOUNCE_MS = 150;

/** Classifier decision the omnibox produces synchronously (no network). */
export interface FastClassifierResult {
  variant: IntakeVariant;
  reason: string;
  chipLabel: string;
  ctaLabel: string;
  fileSizeBytes?: number;
}

/** Deferred stage guess returned by /api/svi/stage-classify. */
export interface StageGuess {
  stageLabel: string;
  confidence: number;
  reasons: string[];
}

/** Payload emitted to the parent when the user commits. */
export interface SmartIntakeSubmission {
  variant: IntakeVariant;
  text?: string;
  url?: string;
  file?: File;
  stageGuess?: StageGuess;
}

/** Optional homepage presentation. Detection and the submitted payload are unchanged. */
export interface SmartIntakeCopy {
  label: string;
  submit: string;
  upload: string;
  uploadTitle: string;
  helper: string;
  tooShort: string;
  ready: Record<"url" | "idea" | "deck", string>;
  change: string;
}

export interface SmartIntakeProps {
  onSubmit?: (payload: SmartIntakeSubmission) => void;
  /** Called every time the fast classifier settles — useful for telemetry. */
  onClassify?: (result: FastClassifierResult) => void;
  className?: string;
  /** Placeholder rotation is disabled if a fixed placeholder is provided. */
  placeholder?: string;
  copy?: SmartIntakeCopy;
  /** A submission is in flight — the CTA is disabled so it cannot fire twice (AF10). */
  busy?: boolean;
  /**
   * G37 UI review — what the visitor entered before ("Add more detail" /
   * "Change what I entered" hand it back; see `smartIntakeSeed`).
   */
  initialValue?: { text: string; file: File | null };
  /** Focus the description field on mount (back-to-edit). */
  autoFocus?: boolean;
}

/** The box's starting value for a previous submission (pure; exported for tests). */
export function smartIntakeSeed(sub: SmartIntakeSubmission | null | undefined): { text: string; file: File | null } {
  if (!sub) return { text: "", file: null };
  if (sub.file) return { text: "", file: sub.file };
  return { text: sub.text ?? sub.url ?? "", file: null };
}

/** Lines the description box grows to before it scrolls. */
export const SMART_INTAKE_MAX_ROWS = 8;
const LINE_HEIGHT_PX = 24;

/**
 * Pure: the textarea height for its content height — one line (44 px pill)
 * up to SMART_INTAKE_MAX_ROWS lines, then it scrolls. Exported for tests.
 */
export function autoGrowHeight(scrollHeight: number, maxRows: number = SMART_INTAKE_MAX_ROWS): number {
  const min = 44;
  const max = maxRows * LINE_HEIGHT_PX + 20;
  return Math.max(min, Math.min(max, scrollHeight));
}

function tokenize(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/** Pure decision function — exported so tests can pin the truth table. */
export function classifyInput(input: {
  text?: string;
  file?: { name?: string; size?: number; type?: string } | null;
}): FastClassifierResult {
  const file = input.file ?? null;
  const text = (input.text ?? "").trim();

  if (file) {
    const nameHit = file.name ? DECK_EXT_REGEX.test(file.name) : false;
    const mimeHit = file.type ? DECK_MIME_ALLOWLIST.includes(file.type) : false;
    if (nameHit || mimeHit) {
      const mb = ((file.size ?? 0) / (1024 * 1024)).toFixed(1);
      return {
        variant: "deck",
        reason: "Detected pitch deck upload",
        chipLabel: `${/\.(png|jpe?g|webp)$/i.test(file.name ?? "") || file.type?.startsWith("image/") ? "Image · OCR" : "Document"} · ${mb} MB`,
        ctaLabel: "Read my deck",
        fileSizeBytes: file.size,
      };
    }
  }

  if (!text) {
    return {
      variant: "empty",
      reason: "Nothing typed yet",
      chipLabel: "",
      ctaLabel: "Paste a link, drop a deck, or type an idea",
    };
  }

  if (URL_REGEX.test(text) && !text.includes(" ")) {
    return {
      variant: "url",
      reason: "Detected URL",
      chipLabel: "Looks like a URL",
      ctaLabel: "Visit my site",
    };
  }

  const tokens = tokenize(text);
  if (tokens >= MIN_TOKENS_FOR_TEXT_CLASSIFY) {
    return {
      variant: "idea",
      reason: `Detected idea text (${tokens} words)`,
      chipLabel: tokens < 25 ? `Idea · ${tokens} words — more detail sharpens it` : `Idea · ${tokens} words`,
      ctaLabel: "Classify my idea",
    };
  }

  return {
    variant: "empty",
    reason: `Tell us a little more — what it does and who it is for (${tokens} words so far)`,
    chipLabel: tokens === 0 ? "Paste, drop, or type" : `${tokens} words`,
    ctaLabel: "Keep typing…",
  };
}

const PLACEHOLDERS = [
  "Paste your startup URL — https://…",
  "Drop your pitch deck (.pdf, .docx, .pptx)",
  "Or type your idea — 50+ words for best classification",
];

export function SmartIntake({
  onSubmit,
  onClassify,
  className,
  placeholder,
  copy,
  busy = false,
  initialValue,
  autoFocus = false,
}: SmartIntakeProps) {
  const [text, setText] = React.useState(initialValue?.text ?? "");
  const [file, setFile] = React.useState<File | null>(initialValue?.file ?? null);
  const [dragging, setDragging] = React.useState(false);
  const [placeholderIdx, setPlaceholderIdx] = React.useState(0);
  const [classified, setClassified] = React.useState<FastClassifierResult>(() =>
    classifyInput({
      text: initialValue?.text ?? "",
      file: initialValue?.file ? { name: initialValue.file.name, size: initialValue.file.size, type: initialValue.file.type } : null,
    }),
  );
  const [stageGuess, setStageGuess] = React.useState<StageGuess | null>(null);
  const [stageLoading, setStageLoading] = React.useState(false);
  const [overrideVariant, setOverrideVariant] =
    React.useState<IntakeVariant | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydrated = useHydrated();
  const inputRef = useEarlyInput<HTMLTextAreaElement>(text, setText);
  const fileRef = React.useRef<HTMLInputElement>(null);
  // A file picked before hydration: its change event had no listener yet.
  React.useLayoutEffect(() => {
    const picked = fileRef.current?.files?.[0];
    if (picked) setFile(picked);
  }, []);
  // The button was pressed with nothing usable in the box (G42-E).
  const [nudged, setNudged] = React.useState(false);
  // Multi-line once the description wraps — the pill becomes a rounded box.
  const [multiline, setMultiline] = React.useState(false);

  // Auto-grow: one line for a URL, up to SMART_INTAKE_MAX_ROWS for a description.
  React.useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const next = autoGrowHeight(el.scrollHeight);
    el.style.height = `${next}px`;
    // DOM measurement: the pill shape follows the measured height.
    setMultiline(next > 48);
  }, [text, inputRef]);

  // Back-to-edit: the description field takes focus, caret at the end.
  React.useEffect(() => {
    if (!autoFocus) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: false });
    const end = el.value.length;
    try {
      el.setSelectionRange(end, end);
    } catch {
      /* not a text control */
    }
    // Mount-only by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (placeholder) return;
    const id = setInterval(
      () => setPlaceholderIdx((i) => (i + 1) % PLACEHOLDERS.length),
      3500,
    );
    return () => clearInterval(id);
  }, [placeholder]);

  React.useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const result = classifyInput({
        text,
        file: file
          ? { name: file.name, size: file.size, type: file.type }
          : null,
      });
      setClassified(result);
      onClassify?.(result);

      // For idea variant, defer to the server for a real stage guess.
      if (result.variant === "idea" && !file) {
        if (abortRef.current) abortRef.current.abort();
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setStageLoading(true);
        fetch("/api/svi/stage-classify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: ctrl.signal,
        })
          .then((r) => r.json())
          .then((data) => {
            if (ctrl.signal.aborted) return;
            if (data && data.ok) {
              setStageGuess({
                stageLabel: data.stageLabel ?? "Unknown",
                confidence: typeof data.confidence === "number" ? data.confidence : 0.5,
                reasons: Array.isArray(data.reasons) ? data.reasons.slice(0, 5) : [],
              });
            }
          })
          .catch(() => {
            /* transient — the user can still submit and get a full run */
          })
          .finally(() => {
            if (!ctrl.signal.aborted) setStageLoading(false);
          });
      } else if (result.variant !== "idea") {
        setStageGuess(null);
        setStageLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [text, file, onClassify]);

  function handleFile(picked: File | null) {
    if (!picked) return;
    setFile(picked);
    // Clear the text so the classifier locks onto the deck.
    setText("");
  }

  function handleDrop(e: React.DragEvent<HTMLElement>) {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer?.files?.[0] ?? null;
    handleFile(dropped);
  }

  function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (busy) return;
    // Classify what is in the box now: `classified` trails typing by the debounce.
    const now = classifyInput({ text, file: file ? { name: file.name, size: file.size, type: file.type } : null });
    if (now.variant === "empty") {
      setNudged(true);
      inputRef.current?.focus();
      return;
    }
    onSubmit?.({
      variant: overrideVariant ?? now.variant,
      text: text || undefined,
      url:
        now.variant === "url" || overrideVariant === "url"
          ? text
          : undefined,
      file: file ?? undefined,
      stageGuess: stageGuess ?? undefined,
    });
  }

  const effectiveVariant = overrideVariant ?? classified.variant;
  const placeholderText = placeholder ?? PLACEHOLDERS[placeholderIdx];
  const empty = classified.variant === "empty";
  // `classifyInput`'s empty-state ctaLabel is the long invitation ("Paste a
  // link, drop a deck, or type an idea"). That is the right *copy* and the
  // wrong *button* — inside a pill it pushed the input down to a third of the
  // bar at 1440 and truncated the placeholder. The invitation now lives in
  // the helper line under the pill (and in the placeholder); the disabled
  // button just names the action. The classifier contract is untouched.
  const ctaText = copy?.submit ?? (empty || busy ? "Analyse" : classified.ctaLabel);

  return (
    <div className={cn("w-full max-w-3xl", className)}>
      {file && /\.(png|jpe?g|webp)$/i.test(file.name) && <p className="mb-2 text-sm text-muted" role="status">Images are read with OCR and, within the report budget, visual analysis. Findings are unverified; check numbers against your original.</p>}
      {copy && <label htmlFor="smart-intake-input" className="mb-3 block text-left text-sm font-semibold text-primary">{copy.label}</label>}
      {/* The pill. One row on sm+, two on a phone — see the stacking note
          on the submit button below. `rounded-[inherit]` is load-bearing:
          the ring is AnimatedSearchFrame's padding band, so any radius the
          child does not match shows as a square shoulder. */}
      <AnimatedSearchFrame
        radius={multiline ? "rounded-[1.75rem]" : "rounded-[1.75rem] sm:rounded-full"}
        thickness={3}
      >
        <form
          className={cn(
            "w-full rounded-[inherit] border bg-surface-raised shadow-md transition-colors",
            dragging
              ? "border-action bg-action/5"
              : "border-line-subtle",
          )}
          onSubmit={handleSubmit}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          data-testid="smart-intake"
        >
          <div className={cn("flex flex-col gap-2 p-2 sm:flex-row sm:gap-2 sm:py-2 sm:pl-5 sm:pr-2", multiline ? "sm:items-end" : "sm:items-center")}>
            <div className={cn("flex min-w-0 flex-1 gap-2 pl-2 sm:gap-3 sm:pl-0", multiline ? "items-start" : "items-center")}>
              <Search
                className={cn("h-5 w-5 shrink-0 text-tertiary", multiline && "mt-3")}
                aria-hidden
              />
              {!copy && <label htmlFor="smart-intake-input" className="sr-only">
                Paste a URL, drop a deck, or type your startup idea
              </label>}
              {/* G37 UI review — a multi-line, auto-growing box: a typed
                  description is several sentences, not a one-line field.
                  Enter submits (as before); Shift+Enter adds a new line. */}
              <textarea
                id="smart-intake-input"
                ref={inputRef}
                rows={1}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                onPaste={(e) => {
                  const pasted = Array.from(e.clipboardData.files).find(f => ["image/png", "image/jpeg", "image/webp"].includes(f.type));
                  if (pasted) { e.preventDefault(); handleFile(pasted); }
                }}
                placeholder={placeholderText}
                className="block min-h-11 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-2.5 text-base leading-6 text-primary placeholder:text-tertiary focus:outline-none"
                autoComplete="off"
                data-testid="smart-intake-text"
              />
              <input
                id="smart-intake-file"
                ref={fileRef}
                type="file"
                accept=".pdf,.docx,.pptx,.png,.jpg,.jpeg,.webp"
                className="sr-only"
                onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
                data-testid="smart-intake-file"
              />
              {/* 44x44 minimum tap target. The word "Upload" is visually
                  hidden on a phone (the pill has no room) but always read
                  by a screen reader, and the helper line under the pill
                  spells the affordance out for sighted phone users. */}
              <label
                htmlFor="smart-intake-file"
                title="Upload PDF, DOCX, PPTX or an image (PNG, JPEG, WebP)"
                className="inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-sm font-medium text-muted transition-colors hover:bg-surface-hover hover:text-primary focus-within:ring-2 focus-within:ring-action sm:border sm:border-line-subtle"
              >
                <Upload className="h-4 w-4" aria-hidden />
                <span className="sr-only sm:not-sr-only">{copy?.upload ?? "Upload"}</span>
              </label>
            </div>

            {/* 390px decision: the CTA drops below the field rather than
                shrinking inside it. The label morphs up to "Paste a link,
                drop a deck, or type an idea" — inside a phone-width pill
                that either truncates or squeezes the input to nothing.
                Full-width underneath keeps both at a 44px tap target and
                keeps the label readable. */}
            <button
              type="submit"
              // Empty is aria-disabled, not disabled: a grey, dead button was the
              // first thing a visitor met. A tap now focuses the box and points
              // at the line that says what to enter (G42-E).
              disabled={!hydrated || busy}
              aria-disabled={empty || busy || undefined}
              className={cn(
                "inline-flex h-11 w-full shrink-0 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors sm:w-auto sm:max-w-[15rem]",
                "disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-navy focus-visible:ring-offset-2",
                busy
                  ? "cursor-not-allowed bg-surface-sunken text-tertiary"
                  : "bg-action text-on-action hover:bg-action-hover",
              )}
              data-testid="smart-intake-cta"
            >
              {classified.variant === "deck" && (
                <FileText className="h-4 w-4" aria-hidden />
              )}
              {classified.variant === "url" && (
                <Globe className="h-4 w-4" aria-hidden />
              )}
              {classified.variant === "idea" && (
                <Sparkles className="h-4 w-4" aria-hidden />
              )}
              <span className="truncate">{ctaText}</span>
            </button>
          </div>
        </form>
      </AnimatedSearchFrame>

      {/* Classifier read-out lives under the pill, not inside it — the same
          place Google puts its suggestions, and the only way the pill stays
          a pill while the mode chip keeps reporting live. */}
      <div
        className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 px-2 text-xs"
        aria-live="polite"
      >
        {classified.chipLabel && (!copy || classified.variant !== "empty") && <ClassifierChip result={copy ? { ...classified, chipLabel: classified.variant === "empty" ? "" : copy.ready[classified.variant] } : classified} />}
        {!copy && effectiveVariant === "idea" && stageLoading && (
          <span className="inline-flex items-center gap-1 text-muted">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            Classifying stage…
          </span>
        )}
        {!copy && effectiveVariant === "idea" && stageGuess && !stageLoading && (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-svi-500/10 px-2 py-0.5 text-on-brand"
            data-testid="stage-guess-chip"
          >
            <Sparkles className="h-3 w-3 text-warn" aria-hidden />
            Stage guess: {stageGuess.stageLabel} ·{" "}
            {Math.round(stageGuess.confidence * 100)}%
          </span>
        )}
        <p className={nudged && empty ? "text-sm font-semibold text-primary" : "text-muted"} data-testid="smart-intake-hint">
          {copy
            ? (classified.variant === "empty" && text.trim() ? copy.tooShort : copy.helper)
            : classified.variant === "empty" && !file
              ? "Drop a PDF, DOCX or PPTX here, paste a link, or just describe the idea."
              : classified.reason}
          {file ? ` · ${file.name}${copy ? ` · ${(file.size / (1024 * 1024)).toFixed(1)} MB` : ""}` : ""}
        </p>
        {classified.variant !== "empty" && (
          <button
            type="button"
            onClick={() => {
              const next: IntakeVariant =
                classified.variant === "url"
                  ? "idea"
                  : classified.variant === "deck"
                    ? "url"
                    : "url";
              setOverrideVariant(next);
            }}
            className="font-medium text-action hover:underline"
          >
            {copy?.change ?? "Not right?"}
          </button>
        )}
      </div>
    </div>
  );
}

function ClassifierChip({ result }: { result: FastClassifierResult }) {
  const icon =
    result.variant === "deck" ? (
      <FileText className="h-3 w-3" aria-hidden />
    ) : result.variant === "url" ? (
      <Globe className="h-3 w-3" aria-hidden />
    ) : result.variant === "idea" ? (
      <Sparkles className="h-3 w-3" aria-hidden />
    ) : (
      <Search className="h-3 w-3" aria-hidden />
    );
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        result.variant === "deck" && "bg-action/10 text-action",
        result.variant === "url" && "bg-bull/10 text-bull",
        // svi-500 (#FF9F0A) is 2.33:1 on white — graphic-only per
        // docs/design-system.md. The chip ground stays brand orange at
        // 10%; the label uses text.on-brand ink so the pair passes AA.
        result.variant === "idea" && "bg-svi-500/15 text-on-brand",
        result.variant === "empty" && "bg-surface-hover text-muted",
      )}
      data-testid="classifier-chip"
    >
      {icon}
      {result.chipLabel}
    </span>
  );
}

export default SmartIntake;
