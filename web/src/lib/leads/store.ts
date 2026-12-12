// G37 D36 — writing a `leads` row that may or may not have the 0480 columns
// yet. The migration can land after the deploy, so every writer tries the
// full row first and, on "column does not exist", retries the 0001 shape
// (email, source, payload) — the payload always carries every field.

import "server-only";

/** PostgREST / Postgres "column does not exist" — the 0480 columns are not there yet. */
export function isMissingColumnError(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  const msg = typeof e?.message === "string" ? e.message : "";
  return (
    code === "42703" ||
    code === "PGRST204" ||
    /column .* does not exist|could not find the '.*' column/i.test(msg)
  );
}

interface InsertableClient {
  from: (table: string) => { insert: (row: Record<string, unknown>) => PromiseLike<{ error: unknown }> };
}

export interface LeadBase {
  email: string;
  source: string;
  payload: Record<string, unknown>;
}

/**
 * Insert `base + extra` into leads; on a missing-column error retry `base`
 * alone. Returns the final error (null on success). Never throws.
 */
export async function insertLeadWithFallback(
  sb: InsertableClient,
  base: LeadBase,
  extra: Record<string, unknown>,
): Promise<{ error: unknown; degraded: boolean }> {
  try {
    const first = await sb.from("leads").insert({ ...base, ...extra });
    if (!first.error || Object.keys(extra).length === 0 || !isMissingColumnError(first.error)) {
      return { error: first.error ?? null, degraded: false };
    }
    console.warn("[blockid:lead] leads follow-up columns missing (0480 pending) — stored payload only");
    const retry = await sb.from("leads").insert({ ...base });
    return { error: retry.error ?? null, degraded: true };
  } catch (err) {
    return { error: err, degraded: false };
  }
}
