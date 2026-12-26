// `intake_attempt` — every try at handing us a startup, including the ones
// that were refused or broke (G42-A). Before this only successful runs left a
// trace, so a form that rejected everybody looked like a form nobody used.
//
//   export const POST = apiRoute(meta, withIntakeAttempt({ surface: "analyze" }, POST_handler));
//
// The wrapper reads the outcome off the response, so no exit of a handler can
// be forgotten. A handler adds what only it knows with `noteIntake(request, …)`.
//
//   thrown / 5xx → failed · 4xx, or 2xx with `ok: false` → rejected ·
//   otherwise `success` (default `submitted`)
//
// `reason` is an error CODE: a snake_case code from the response, else a name
// for the status. Prose is never copied — some messages quote the input.
// Both rows are written after the response and can never affect it: the event
// (no content, ever) and, once its table exists, `intake_records` with what
// was submitted (./intake-records.ts).

import "server-only";
import { isStreamingResponse, statusFromNextDigest } from "@/lib/audit/api-route";
import { SESSION_COOKIE } from "@/lib/auth-cookie";
import { linkIdentity, visitorIdFromHeaders } from "./identity";
import { writeIntakeRecord } from "./intake-records";
import type { IntakeKind, IntakeSurface } from "./intake-surfaces";
import { classifyTraffic, cookieValue, type Actor } from "./traffic-class";
import { visitSessionId } from "./visit-session";
import { emitWebEvent, type IntakeAttemptParams, type IntakeOutcome } from "./web-events";

export interface IntakeMeta {
  surface: IntakeSurface;
  kind?: IntakeKind;
  /** Outcome of a success. `completed` when the visitor has the result in hand. */
  success?: Extract<IntakeOutcome, "started" | "submitted" | "completed">;
}

/** What the row says about the submitter and the submission. Goes to `intake_records`, never to the event or a log. */
export interface IntakeDetail {
  /** The address the visitor submitted, or that of the account just signed in. */
  email?: string | null;
  /** The account, when the handler created or resolved it. */
  userId?: string | null;
  /** The fields the visitor submitted. Never a password, sign-in code, token or card field. */
  content?: Record<string, unknown> | null;
  analysisId?: string | null;
  guestAnalysisId?: string | null;
}

interface IntakeNote extends IntakeDetail {
  surface?: IntakeSurface;
  kind?: IntakeKind;
  outcome?: IntakeOutcome;
  reason?: string;
  /** The form's hidden field was filled. */
  honeypot?: boolean;
  /** Not an intake after all (e.g. a plain sign-in). */
  skip?: boolean;
}

const notes = new WeakMap<Request, IntakeNote>();

/** Attach what the response cannot say. Callable any number of times (`content` merges); no-op outside the wrapper. */
export function noteIntake(request: Request, patch: IntakeNote): void {
  const before = notes.get(request);
  const content = patch.content ? { ...before?.content, ...patch.content } : before?.content;
  notes.set(request, { ...before, ...patch, content });
}

const CODE_RE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

function asCode(v: unknown): string | null {
  return typeof v === "string" && v.length <= 48 && CODE_RE.test(v) ? v : null;
}

const STATUS_REASON: Readonly<Record<number, string>> = {
  400: "invalid_input",
  401: "unauthorized",
  402: "payment_required",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "too_large",
  415: "unsupported_type",
  422: "unprocessable",
  429: "rate_limited",
  503: "unavailable",
};

/** Exported for the test. */
export function reasonFor(status: number, body: Record<string, unknown> | null): string {
  const code = asCode(body?.reason) ?? asCode(body?.code) ?? asCode(body?.error);
  if (code) return code;
  const field = asCode(body?.field);
  if (field) return `invalid_${field}`;
  return STATUS_REASON[status] ?? `http_${status}`;
}

async function jsonBody(response: Response): Promise<Record<string, unknown> | null> {
  if (isStreamingResponse(response) || !/\bjson\b/i.test(response.headers.get("content-type") ?? "")) return null;
  try {
    const v: unknown = await response.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

interface SessionActor extends Actor {
  id?: string;
}

/** The signed-in account. */
async function sessionActor(headers: Headers): Promise<SessionActor | null> {
  if (!cookieValue(headers, SESSION_COOKIE)) return null;
  try {
    const { getCurrentUser } = await import("@/lib/auth");
    return await getCurrentUser();
  } catch {
    return null;
  }
}

type Sink = (params: IntakeAttemptParams, headers: Headers, detail: IntakeDetail) => void;
let testSink: Sink | null = null;

/** Tests only. Without a sink nothing is recorded under vitest — the route suites must not gain a hidden insert. */
export function setIntakeSink(fn: Sink | null): void {
  testSink = fn;
}

function enabled(): boolean {
  return testSink !== null || !(process.env.VITEST || process.env.NODE_ENV === "test");
}

async function store(row: IntakeAttemptParams, headers: Headers, actor: SessionActor | null, detail: IntakeDetail): Promise<void> {
  const userId = detail.userId ?? actor?.id ?? null;
  const email = detail.email ?? actor?.email ?? null;
  if (testSink) return testSink(row, headers, { ...detail, userId, email });
  const visitorId = visitorIdFromHeaders(headers);
  emitWebEvent({ name: "intake_attempt", params: row }, headers, { userId, visitorId });
  await Promise.all([
    writeIntakeRecord({ ...detail, row, visitorId, userId, email, sessionId: visitSessionId(headers) }),
    linkIdentity({ visitorId, userId, email }),
  ]);
}

/** Record one attempt from a place that has no response to read (e.g. an auth callback). */
export function recordIntake(
  params: Omit<IntakeAttemptParams, "traffic">,
  headers: Headers,
  detail: IntakeDetail = {},
): void {
  if (!enabled()) return;
  const row = { ...params, traffic: classifyTraffic(headers, { actor: detail.email ? { email: detail.email } : null }).traffic };
  track(store(row, headers, null, detail));
}

async function finish(meta: IntakeMeta, request: Request, status: number, copy: Response | null, actorPromise: Promise<SessionActor | null>): Promise<void> {
  const body = copy ? await jsonBody(copy) : null;
  const note = notes.get(request) ?? {};
  if (note.skip) return;
  const outcome: IntakeOutcome =
    note.outcome ??
    (status >= 500 ? "failed" : status >= 400 || body?.ok === false ? "rejected" : (meta.success ?? "submitted"));
  const bad = outcome === "rejected" || outcome === "failed";
  const row: IntakeAttemptParams = {
    surface: note.surface ?? meta.surface,
    input_kind: note.kind ?? meta.kind ?? "unknown",
    outcome,
    reason: bad ? (note.reason ?? reasonFor(status, body)) : null,
    traffic: "human",
  };
  const actor = await actorPromise;
  row.traffic = classifyTraffic(request.headers, { actor: actor ?? { email: note.email } }).traffic;
  if (note.honeypot && row.traffic === "human") row.traffic = "bot";
  const { email, userId, content, analysisId, guestAnalysisId } = note;
  await store(row, request.headers, actor, { email, userId, content, analysisId, guestAnalysisId });
}

const inflight = new Set<Promise<void>>();

function track(work: Promise<void>): void {
  const p = work.catch((err: unknown) => {
    // The error name only: a message could quote what was submitted.
    console.warn("[intake-attempt] not recorded:", err instanceof Error ? err.name : "unknown");
  });
  inflight.add(p);
  void p.then(() => inflight.delete(p));
}

/** Wait for rows still being classified (tests). */
export async function flushIntakeAttempts(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight]);
}

export function withIntakeAttempt<Req extends Request, A extends unknown[], R extends Response>(
  meta: IntakeMeta,
  handler: (request: Req, ...rest: A) => R | Promise<R>,
): (request: Req, ...rest: A) => Promise<R> {
  return async (request, ...rest) => {
    if (!enabled()) return handler(request, ...rest);
    // Started before the handler: cookies are only readable inside the request,
    // and a handler that signs the visitor in would change the answer.
    const actor = sessionActor(request.headers);
    const record = (status: number, copy: Response | null) => track(finish(meta, request, status, copy, actor));
    let response: R;
    try {
      response = await handler(request, ...rest);
    } catch (err) {
      record(statusFromNextDigest(err) ?? 500, null);
      throw err;
    }
    let copy: Response | null = null;
    try {
      copy = isStreamingResponse(response) ? null : response.clone();
    } catch {
      copy = null;
    }
    record(response.status, copy);
    return response;
  };
}
