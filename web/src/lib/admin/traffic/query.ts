// G42-B — complete reads through PostgREST.
//
// The API answers at most PGRST_DB_MAX_ROWS (1000) rows per request whatever
// limit is asked for, so a single select silently truncates. readAll() asks for
// the exact count with the first page and keeps paging until it holds that many
// rows; anything short of that is an ERROR, never a smaller number.

/** The slice of the supabase-js builder used here (mockable, avoids TS2589). */
export interface AdminQuery extends PromiseLike<{ data: unknown; error: unknown; count?: number | null }> {
  select(cols: string, opts?: { count?: "exact"; head?: boolean }): AdminQuery;
  eq(col: string, v: string | boolean | number): AdminQuery;
  neq(col: string, v: string): AdminQuery;
  in(col: string, v: readonly string[]): AdminQuery;
  is(col: string, v: null): AdminQuery;
  not(col: string, op: string, v: null): AdminQuery;
  or(filter: string): AdminQuery;
  gt(col: string, v: number): AdminQuery;
  lt(col: string, v: string | number): AdminQuery;
  gte(col: string, v: string): AdminQuery;
  order(col: string, opts: { ascending: boolean }): AdminQuery;
  range(from: number, to: number): AdminQuery;
  limit(n: number): AdminQuery;
}
export interface AdminDb {
  from(table: string): AdminQuery;
}

/** ok = measured (0 means 0) · not_enabled = the table does not exist yet · unavailable = the read failed. */
export type Read<T> = { state: "ok"; value: T } | { state: "not_enabled" } | { state: "unavailable"; error: string };

export const ok = <T,>(value: T): Read<T> => ({ state: "ok", value });
export const valueOr = <T,>(r: Read<T>, fallback: T): T => (r.state === "ok" ? r.value : fallback);

export const PAGE_SIZE = 1000;
export const MAX_ROWS = 200_000;
const PARALLEL = 4;

export function errText(e: unknown): string {
  const m = e && typeof e === "object" && "message" in e ? (e as { message?: unknown }).message : e;
  return String(m ?? "error").slice(0, 160);
}

function isMissingTable(e: unknown): boolean {
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : null;
  return code === "42P01" || code === "PGRST205";
}

/**
 * Every row of `build(table)`. `build` must be re-callable and carry a total
 * order (…, id) so pages do not overlap.
 */
export async function readAll<T>(build: (opts?: { count: "exact" }) => AdminQuery, maxRows = MAX_ROWS): Promise<Read<T[]>> {
  try {
    const first = await build({ count: "exact" }).range(0, PAGE_SIZE - 1);
    if (first.error) return isMissingTable(first.error) ? { state: "not_enabled" } : { state: "unavailable", error: errText(first.error) };
    const rows = (Array.isArray(first.data) ? first.data : []) as T[];
    const total = first.count ?? null;
    if (total === null) return { state: "unavailable", error: "the database did not return a row count" };
    if (total > maxRows) return { state: "unavailable", error: `${total} rows is over the ${maxRows} this report reads — choose a shorter range` };
    // The server may cap pages below PAGE_SIZE: step by what it really returns.
    const step = rows.length;
    if (rows.length < total && step === 0) return { state: "unavailable", error: "the database returned an empty page" };
    const offsets: number[] = [];
    for (let o = step; o < total; o += step) offsets.push(o);
    for (let i = 0; i < offsets.length; i += PARALLEL) {
      const pages = await Promise.all(offsets.slice(i, i + PARALLEL).map((o) => build().range(o, o + step - 1)));
      for (const p of pages) {
        if (p.error) return { state: "unavailable", error: errText(p.error) };
        rows.push(...((Array.isArray(p.data) ? p.data : []) as T[]));
      }
    }
    if (rows.length < total) return { state: "unavailable", error: `read ${rows.length} of ${total} rows` };
    return ok(rows);
  } catch (e) {
    return { state: "unavailable", error: errText(e) };
  }
}

/** Exact row count without transferring rows. */
export async function countRows(q: AdminQuery): Promise<Read<number>> {
  try {
    const { count, error } = await q;
    if (error) return isMissingTable(error) ? { state: "not_enabled" } : { state: "unavailable", error: errText(error) };
    return typeof count === "number" ? ok(count) : { state: "unavailable", error: "the database did not return a row count" };
  } catch (e) {
    return { state: "unavailable", error: errText(e) };
  }
}
