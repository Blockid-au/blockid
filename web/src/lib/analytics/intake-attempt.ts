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
// The row is written after the response and can never affect it.

import "server-only";
import { isStreamingResponse, statusFromNextDigest } from "@/lib/audit/api-route";
import { SESSION_COOKIE } from "@/lib/auth-cookie";
import type { IntakeKind, IntakeSurface } from "./intake-surfaces";
import { classifyTraffic, cookieValue, type Actor } from "./traffic-class";
import { emitWebEvent, type IntakeAttemptParams, type IntakeOutcome } from "./web-events";

export interface IntakeMeta {
  surface: IntakeSurface;
  kind?: IntakeKind;
  /** Outcome of a success. `completed` when the visitor has the result in hand. */
  success?: Extract<IntakeOutcome, "started" | "submitted" | "completed">;
}

interface IntakeNote {
  surface?: IntakeSurface;
  kind?: IntakeKind;
  outcome?: IntakeOutcome;
  reason?: string;
  /** Used to recognise a staff account, then thrown away. Never stored. */
  email?: string | null;
  /** The form's hidden field was filled. */
  honeypot?: boolean;
  /** Not an intake after all (e.g. a plain sign-in). */
  skip?: boolean;
}

const notes = new WeakMap<Request, IntakeNote>();

/** Attach what the response cannot say. Callable any number of times; no-op outside the wrapper. */
export function noteIntake(request: Request, patch: IntakeNote): void {
  notes.set(request, { ...notes.get(request), ...patch });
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

/** The signed-in account, only to tell staff from visitors. */
async function sessionActor(headers: Headers): Promise<Actor | null> {
  if (!cookieValue(headers, SESSION_COOKIE)) return null;
  try {
    const { getCurrentUser } = await import("@/lib/auth");
    return await getCurrentUser();
  } catch {
    return null;
  }
}

type Sink = (params: IntakeAttemptParams, headers: Headers) => void;
let testSink: Sink | null = null;

/** Tests only. Without a sink nothing is recorded under vitest — the route suites must not gain a hidden insert. */
export function setIntakeSink(fn: Sink | null): void {
  testSink = fn;
}

function enabled(): boolean {
  return testSink !== null || !(process.env.VITEST || process.env.NODE_ENV === "test");
}

/** Record one attempt from a place that has no response to read (e.g. an auth callback). */
export function recordIntake(params: Omit<IntakeAttemptParams, "traffic">, headers: Headers, actor: Actor | null = null): void {
  if (!enabled()) return;
  const row = { ...params, traffic: classifyTraffic(headers, { actor }).traffic };
  if (testSink) testSink(row, headers);
  else emitWebEvent({ name: "intake_attempt", params: row }, headers);
}

async function finish(meta: IntakeMeta, request: Request, status: number, copy: Response | null, actorPromise: Promise<Actor | null>): Promise<void> {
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
  const actor = (await actorPromise) ?? (note.email ? { email: note.email } : null);
  row.traffic = classifyTraffic(request.headers, { actor }).traffic;
  if (note.honeypot && row.traffic === "human") row.traffic = "bot";
  if (testSink) testSink(row, request.headers);
  else emitWebEvent({ name: "intake_attempt", params: row }, request.headers);
}

const inflight = new Set<Promise<void>>();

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
    const record = (status: number, copy: Response | null) => {
      const p = finish(meta, request, status, copy, actor).catch((err: unknown) => {
        console.warn("[intake-attempt] not recorded:", err instanceof Error ? err.message : String(err));
      });
      inflight.add(p);
      void p.then(() => inflight.delete(p));
    };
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
