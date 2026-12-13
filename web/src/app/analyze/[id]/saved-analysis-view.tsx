"use client";

import type { FinalReportUpdate, LiveViewUpdate } from "@/components/analyze/full-report-panel";
import { LiveRunTimeline, mergeLiveView } from "@/components/analyze/tbr-stage-timeline";

// SavedAnalysisView — renders one saved run at /analyze/[id].
//
// The fetch is client-side and same-origin on purpose. Entitlement lives in an
// httpOnly `blockid_anon` cookie (or the session), and a same-origin `fetch`
// carries both automatically — a server-side call to our own API would have to
// re-forward those headers by hand, which is exactly the kind of plumbing that
// quietly starts leaking or quietly starts 404ing.
//
// 404 handling is deliberate and load-bearing. `GET /api/analyses/[id]`
// answers 404 for a bad id, a real id belonging to somebody else, and a real
// id the caller has no cookie for — indistinguishably. This view must keep
// them indistinguishable: one "not found" panel, never "you don't have
// access", which would confirm the id exists.

import * as React from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { AlertCircle, ArrowLeft, Calendar, FileText } from "lucide-react";

import type { IntakeResult } from "@/lib/intake/analyze-input";
import type { CompactSvi } from "@/lib/analyses/payload";
import { AiReportNotice } from "@/components/legal/ai-report-notice";
import {
  claimedMessage,
  describeInput,
  formatRunDateTime,
  inputKindLabel,
} from "@/lib/analyses/summary";

const PublishPanel = dynamic(
  () => import("@/components/publish/publish-panel").then((m) => m.PublishPanel),
  { ssr: false },
);

const AnalyzeResults = dynamic(
  () =>
    import("@/components/analyze/analyze-results").then((m) => m.AnalyzeResults),
  { ssr: false },
);

// S32-B — the full first analysis (echo, valuation working, C-level voices,
// Download PDF / Email again) for a saved run.
const FullReportPanel = dynamic(
  () =>
    import("@/components/analyze/full-report-panel").then((m) => m.FullReportPanel),
  { ssr: false },
);

export interface SavedAnalysisPayload {
  id: string;
  createdAt: string;
  owned: boolean;
  input: {
    kind: string | null;
    url: string | null;
    filename: string | null;
    chars: number | null;
    truncated: boolean;
  };
  intake: IntakeResult;
  /**
   * The compact score summary the API already returns alongside `intake`.
   * The publish panel needs it to run the thinness gate and to build the
   * preview locally, so the founder sees the finished page before anything
   * is sent anywhere.
   */
  svi?: CompactSvi | null;
}

type LoadState =
  | { status: "loading" }
  | { status: "found"; analysis: SavedAnalysisPayload }
  | { status: "not-found" }
  /** AF14: the server or network failed — not proof the analysis is missing. */
  | { status: "unavailable" };

/**
 * Map one API response onto a view state.
 *
 * Extracted and exported so the 404 contract is unit-testable: a bad id, an
 * id belonging to somebody else, an id with no cookie, and a malformed body
 * must all collapse to the identical `not-found` state. Anything that
 * branched differently here would leak the existence of the row.
 */
export function resolveLoadState(res: {
  ok: boolean;
  body?: unknown;
  /** HTTP status; a 5xx / 429 is "try again", never "not found" (AF14). */
  status?: number;
}): LoadState {
  if (!res.ok) {
    const code = res.status ?? 404;
    return code >= 500 || code === 429 || code === 408 ? { status: "unavailable" } : { status: "not-found" };
  }
  const body = res.body as
    | { ok?: boolean; analysis?: SavedAnalysisPayload }
    | null
    | undefined;
  if (!body || body.ok !== true || !body.analysis) {
    return { status: "not-found" };
  }
  return { status: "found", analysis: body.analysis };
}

export interface SavedAnalysisViewProps {
  id: string;
  /** Real count from the claim that just ran, via `?claimed=`. 0 = nothing. */
  claimed?: number;
  /** G28-C: the signed link token from the report e-mail (`?t=`) — sent to the API routes, never rendered. */
  token?: string | null;
}

/** The fetch path, with the signed e-mail token when present. Exported for the test. */
export function savedAnalysisApiPath(id: string, token?: string | null): string {
  const base = `/api/analyses/${encodeURIComponent(id)}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

export function SavedAnalysisView({ id, claimed = 0, token = null }: SavedAnalysisViewProps) {
  const [findingReport, setFindingReport] = React.useState<FinalReportUpdate | null>(null);
  // 26/09 — the latest poll of the report job, for the stage timeline on top (resume view).
  const [liveView, setLiveView] = React.useState<LiveViewUpdate | null>(null);
  const onLiveView = React.useCallback((u: LiveViewUpdate) => {
    setLiveView((prev) => mergeLiveView(prev && prev.analysisId === u.analysisId ? prev : null, u));
  }, []);
  const [loaded, setLoaded] = React.useState<{ id: string; token: string | null; state: LoadState } | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const state: LoadState = loaded?.id === id && loaded?.token === token ? loaded.state : { status: "loading" };

  React.useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch(savedAnalysisApiPath(id, token), {
          credentials: "same-origin",
        });
        if (!live) return;
        const body = res.ok ? await res.json().catch(() => null) : null;
        if (!live) return;
        setLoaded({ id, token, state: resolveLoadState({ ok: res.ok, body, status: res.status }) });
      } catch {
        // AF14: a network failure is not a missing analysis.
        if (live) setLoaded({ id, token, state: { status: "unavailable" } });
      }
    })();
    return () => {
      live = false;
    };
  }, [id, token, attempt]);

  // AF14: one quiet automatic retry for a transient failure (a deploy, a restart).
  const unavailable = state.status === "unavailable";
  React.useEffect(() => {
    if (!unavailable || attempt >= 2) return;
    const t = window.setTimeout(() => setAttempt((n) => n + 1), 4000);
    return () => window.clearTimeout(t);
  }, [unavailable, attempt]);

  if (state.status === "loading") {
    return (
      <div
        className="mx-auto flex max-w-6xl flex-col items-center gap-3 px-4 py-16"
        role="status"
        aria-live="polite"
        data-testid="saved-analysis-loading"
      >
        <span
          aria-hidden
          className="h-6 w-6 animate-spin rounded-full border-2 border-line border-t-action motion-reduce:animate-none"
        />
        <p className="text-sm text-secondary">Loading your analysis…</p>
      </div>
    );
  }

  if (state.status === "unavailable") {
    return (
      <div className="mx-auto max-w-xl px-4 py-16" data-testid="saved-analysis-unavailable" role="status" aria-live="polite">
        <div className="rounded-2xl border border-line-subtle bg-surface-raised p-6 text-center">
          <AlertCircle aria-hidden strokeWidth={1.75} className="mx-auto h-6 w-6 text-warn" />
          <h1 className="mt-3 text-lg font-semibold text-primary">Could not load your analysis just now</h1>
          <p className="mt-2 text-sm text-secondary">
            Your analysis is saved — the server did not answer this time. {attempt < 2 ? "Trying again…" : "Try again in a moment."}
          </p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-action px-4 py-2 text-sm font-semibold text-on-action transition-opacity hover:opacity-90"
            data-testid="saved-analysis-retry"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (state.status === "not-found") {
    return (
      <div
        className="mx-auto max-w-xl px-4 py-16"
        data-testid="saved-analysis-not-found"
      >
        <div className="rounded-2xl border border-line-subtle bg-surface-raised p-6 text-center">
          <AlertCircle
            aria-hidden
            strokeWidth={1.75}
            className="mx-auto h-6 w-6 text-muted"
          />
          <h1 className="mt-3 text-lg font-semibold text-primary">
            Analysis not found
          </h1>
          <p className="mt-2 text-sm text-secondary">
            There is nothing saved at this link. Run a new analysis and you will
            get a fresh one you can come back to.
          </p>
          <Link
            href="/analyze"
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-action px-4 py-2 text-sm font-semibold text-on-action transition-opacity hover:opacity-90"
          >
            Start an analysis
          </Link>
        </div>
      </div>
    );
  }

  const { analysis } = state;
  const claimedLine = claimedMessage(claimed);

  return (
    <div className="w-full">
      <div className="mx-auto max-w-6xl px-4 pt-6">
        <Link
          href="/analyze"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-action hover:underline"
        >
          <ArrowLeft aria-hidden strokeWidth={2} className="h-3.5 w-3.5" />
          Analyse something else
        </Link>

        {claimedLine && (
          <p
            role="status"
            className="mt-4 rounded-xl border border-line-subtle bg-surface-sunken px-4 py-3 text-sm text-secondary"
            data-testid="saved-analysis-claimed"
          >
            {claimedLine}
          </p>
        )}

        <div className="mt-4 rounded-2xl border border-line-subtle bg-surface-raised p-4 sm:p-5">
          <p className="text-xs uppercase tracking-[0.18em] text-tertiary">
            {inputKindLabel(analysis.input.kind)}
          </p>
          <h1 className="mt-1 break-words text-xl font-semibold text-primary sm:text-2xl">
            {describeInput({
              input_kind: analysis.input.kind,
              input_url: analysis.input.url,
              input_filename: analysis.input.filename,
            })}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Calendar aria-hidden strokeWidth={1.75} className="h-3.5 w-3.5" />
              Analysed {formatRunDateTime(analysis.createdAt)}
            </span>
            {analysis.input.url && (
              <a
                href={analysis.input.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-action hover:underline"
              >
                Open the site analysed
              </a>
            )}
            {analysis.input.truncated && (
              <span className="inline-flex items-center gap-1.5">
                <FileText
                  aria-hidden
                  strokeWidth={1.75}
                  className="h-3.5 w-3.5"
                />
                Long input — the first 65,000 characters were scored
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Publishing sits ABOVE the results, not buried under them: it is a
          decision about this run, and a founder who scrolls past the whole
          analysis has already stopped reading. Default state is "private". */}
      <div className="mx-auto mt-6 max-w-6xl px-4">
        <PublishPanel
          analysisId={analysis.id}
          svi={analysis.svi ?? null}
          analysedAt={analysis.createdAt}
          owned={analysis.owned}
        />
      </div>

      {/* 26/09 — the live stage timeline (resume): where the report run is, stage by stage. */}
      <div className="mx-auto mt-6 max-w-6xl px-4">
        <LiveRunTimeline live={liveView?.analysisId === analysis.id ? liveView : null} authenticated={analysis.owned} />
      </div>

      <div className="mt-6">
        <AnalyzeResults intake={analysis.intake} finalReport={findingReport?.analysisId === id && findingReport?.intake === analysis.intake && findingReport?.token === token ? findingReport.report : null} />
      </div>

      <div className="mx-auto mt-6 max-w-6xl px-4">
        <FullReportPanel
          onFinalReport={setFindingReport}
          onView={onLiveView}
          analysisId={analysis.id}
          authenticated={analysis.owned}
          intake={analysis.intake}
          token={token}
          showChargeLine={false}
        />
      </div>

      {/* G38: AI-generated / general information / human review notice. */}
      <div className="mx-auto mt-6 max-w-6xl px-4">
        <AiReportNotice />
      </div>
    </div>
  );
}

export default SavedAnalysisView;
