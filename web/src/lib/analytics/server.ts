// Server-side event emitter (W4).
//
// Two sinks per event:
//   1. Supabase `analytics_events` — source of truth, hash-idempotent on
//      event_id (unique index), later swept to BigQuery by the nightly cron.
//   2. GA4 Measurement Protocol — best-effort mirror to keep the GA4 UI
//      populated in real time.
//
// Batching: callers just `emitEvent()` and return. We accumulate up to
// FLUSH_MAX events or wait FLUSH_INTERVAL_MS (5s), whichever comes first,
// then flush both sinks. Failures are logged, not thrown — analytics must
// never break a user flow.

import "server-only";
import { randomUUID } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { normaliseEventId, normaliseUserId } from "./event-id";

const GA4_ENDPOINT = "https://www.google-analytics.com/mp/collect";
const FLUSH_INTERVAL_MS = 5_000;
const FLUSH_MAX = 20;

/**
 * `source` of the first-party visit rows (page_view / page_engaged /
 * intake_attempt — ./web-events.ts). They stay in our own database: gtag
 * already sends page_view to GA4 for visitors who consented, so mirroring
 * them would double count and bypass the consent choice (G42-A).
 */
export const WEB_SOURCE = "web";

export interface EmitEventInput {
  name: string;
  params: Record<string, unknown>;
  userId?: string | null;
  sessionId?: string | null;
  eventId?: string;
  consentGranted?: boolean;
  source?: string; // 'server' | 'client' | 'webhook:stripe' | ...
}

interface QueuedEvent {
  event_id: string;
  /** When it happened: a batch is one INSERT, so the column default would give every row the flush time. */
  ts: string;
  event_name: string;
  user_id: string | null;
  session_id: string | null;
  params: Record<string, unknown>;
  consent_granted: boolean;
  source: string;
}

// ── Module-scoped queue + flush timer ──────────────────────────────────

const queue: QueuedEvent[] = [];
let flushTimer: NodeJS.Timeout | null = null;
let flushInFlight: Promise<void> | null = null;

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush();
  }, FLUSH_INTERVAL_MS);
  // Node timers keep the event loop alive; unref so scripts can exit cleanly.
  if (typeof flushTimer.unref === "function") flushTimer.unref();
}

/**
 * Queue an event. Flushes eagerly when the batch fills; otherwise a 5s
 * timer sweeps the buffer. Never throws.
 */
export async function emitEvent(input: EmitEventInput): Promise<void> {
  const event: QueuedEvent = {
    event_id: input.eventId ?? randomUUID(),
    ts: new Date().toISOString(),
    event_name: input.name,
    user_id: input.userId ?? null,
    session_id: input.sessionId ?? null,
    params: input.params ?? {},
    consent_granted: input.consentGranted ?? false,
    source: input.source ?? "server",
  };
  queue.push(event);
  if (queue.length >= FLUSH_MAX) {
    await flush();
  } else {
    scheduleFlush();
  }
}

/**
 * Fire-and-forget wrapper for request handlers (G14-S33 money events).
 * `emitEvent` itself never rejects, but a full batch flushes eagerly and a
 * synchronous throw inside the queue path (or a caller mistake in `params`)
 * must never fail a Stripe webhook, a share mint or a dossier read. This
 * swallows everything and returns immediately; the sinks still log.
 */
export function emitEventSafe(input: EmitEventInput): void {
  try {
    void emitEvent(input).catch((err: unknown) => {
      console.warn("[analytics.server] emit failed:", err instanceof Error ? err.message : String(err));
    });
  } catch (err) {
    console.warn("[analytics.server] emit threw:", err instanceof Error ? err.message : String(err));
  }
}

/** Force-drain the queue. Callers who need synchronous delivery (tests,
 * shutdown hooks, single-shot cron jobs) can await this. */
export async function flush(): Promise<void> {
  if (flushInFlight) return flushInFlight;
  if (queue.length === 0) return;
  const batch = queue.splice(0, queue.length);
  flushInFlight = doFlush(batch).finally(() => {
    flushInFlight = null;
  });
  return flushInFlight;
}

async function doFlush(batch: QueuedEvent[]): Promise<void> {
  await Promise.allSettled([writeSupabase(batch), writeGa4(batch)]);
}

// ── Sink 1: Supabase analytics_events ──────────────────────────────────

interface WriteError {
  message: string;
  code?: string;
}

type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

/** Postgres SQLSTATE class 22 (bad data) / 23 (constraint): this row is at fault, not the database. */
function isRowFault(error: WriteError): boolean {
  return typeof error.code === "string" && /^2[23]/.test(error.code);
}

async function upsertRows(admin: AdminClient, rows: QueuedEvent[]): Promise<WriteError | null> {
  // Upsert on event_id so a retried batch is idempotent — matches the
  // analytics_events_event_id_uq index from migration 0077.
  const { error } = await admin
    .from("analytics_events")
    .upsert(
      rows.map((e) => ({
        event_id: normaliseEventId(e.event_id),
        ts: e.ts,
        event_name: e.event_name,
        user_id: normaliseUserId(e.user_id),
        session_id: e.session_id,
        params: e.params,
        consent_granted: e.consent_granted,
        source: e.source,
      })),
      { onConflict: "event_id", ignoreDuplicates: true },
    );
  return error ?? null;
}

/**
 * One statement for the batch; if it fails, one statement per row so a bad
 * row cannot take the other 19 with it (G42-A). A row whose user was deleted
 * meanwhile (FK 23503) is kept with `user_id` null. An error that is not the
 * row's fault (connection, permission) stops the retry — every later row
 * would fail the same way.
 */
async function writeSupabase(batch: QueuedEvent[]): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) return; // dev fallback: no supabase, silently skip
  try {
    const batchError = await upsertRows(admin, batch);
    if (!batchError) return;
    console.warn("[analytics.server] supabase insert failed:", batchError.message);
    let dropped = 0;
    for (const [i, row] of batch.entries()) {
      // A one-event batch already is its own row-by-row attempt.
      let error = batch.length === 1 ? batchError : await upsertRows(admin, [row]);
      if (error?.code === "23503" && row.user_id) error = await upsertRows(admin, [{ ...row, user_id: null }]);
      if (!error) continue;
      dropped += 1;
      console.warn(`[analytics.server] row dropped (${row.event_name}):`, error.message);
      if (!isRowFault(error)) {
        dropped += batch.length - i - 1;
        break;
      }
    }
    if (dropped > 0) console.warn(`[analytics.server] ${dropped} of ${batch.length} events lost`);
  } catch (err) {
    console.warn("[analytics.server] supabase threw:", (err as Error).message);
  }
}

// ── Sink 2: GA4 Measurement Protocol ───────────────────────────────────

async function writeGa4(batch: QueuedEvent[]): Promise<void> {
  const measurementId = process.env.GA4_MEASUREMENT_ID;
  const apiSecret = process.env.GA4_API_SECRET;
  if (!measurementId || !apiSecret) return; // GA4 disabled

  // GA4 groups events under a single client_id, so group by session_id.
  const grouped = new Map<string, QueuedEvent[]>();
  for (const e of batch) {
    if (e.source === WEB_SOURCE) continue; // first-party only, never GA4
    // Only forward consented events to GA4; server-generated system events
    // without a user still count as consented (server-source telemetry).
    if (!e.consent_granted && e.source === "client") continue;
    const key = e.session_id || e.user_id || `sys-${e.event_id}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(e);
  }

  await Promise.allSettled(
    Array.from(grouped.entries()).map(async ([clientId, events]) => {
      const url = `${GA4_ENDPOINT}?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
      const body = {
        client_id: clientId,
        user_id: events[0].user_id ?? undefined,
        // MP hard-caps 25 events per payload; batches ≤20 always fit.
        events: events.map((e) => ({
          name: e.event_name,
          params: {
            ...e.params,
            engagement_time_msec: 1,
            session_id: e.session_id ?? undefined,
          },
        })),
      };
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          console.warn(`[analytics.server] GA4 MP ${res.status} ${res.statusText}`);
        }
      } catch (err) {
        console.warn("[analytics.server] GA4 MP fetch failed:", (err as Error).message);
      }
    }),
  );
}
