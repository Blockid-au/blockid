// Test double: a PostgREST-like client over in-memory rows that, like the real
// one, never answers more than MAX_ROWS_PER_REPLY rows and applies filters.

import type { AdminDb, AdminQuery } from "./query";

type Row = Record<string, unknown>;
export const MAX_ROWS_PER_REPLY = 1000;

const read = (row: Row, col: string): unknown => {
  const m = /^(\w+)->>(\w+)$/.exec(col);
  if (!m) return row[col];
  const v = (row[m[1]] as Row | null | undefined)?.[m[2]];
  return v === undefined || v === null ? null : String(v);
};

const cmp = (a: unknown, b: unknown): number =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;

export function fakeDb(tables: Record<string, Row[] | { error: unknown }>): AdminDb & { requests: string[] } {
  const requests: string[] = [];
  return {
    requests,
    from(table) {
      requests.push(table);
      const src = tables[table];
      let rows: Row[] = Array.isArray(src) ? [...src] : [];
      const error = src === undefined ? { code: "PGRST205", message: `Could not find the table 'public.${table}'` } : Array.isArray(src) ? null : src.error;
      const orders: [string, boolean][] = [];
      let cols = "*";
      let head = false;
      let window: [number, number] | null = null;
      const keep = (f: (r: Row) => boolean) => {
        rows = rows.filter(f);
        return q;
      };
      const q: AdminQuery = {
        select(c, o) {
          cols = c;
          head = Boolean(o?.head);
          return q;
        },
        eq: (c, v) => keep((r) => read(r, c) === v),
        neq: (c, v) => keep((r) => read(r, c) !== v),
        in: (c, v) => keep((r) => v.includes(String(read(r, c)))),
        is: (c) => keep((r) => (read(r, c) ?? null) === null),
        not: (c) => keep((r) => (read(r, c) ?? null) !== null),
        or: (f) => keep((r) => f.split(",").some((p) => (read(r, p.replace(/\.not\.is\.null$/, "")) ?? null) !== null)),
        gt: (c, v) => keep((r) => Number(read(r, c)) > v),
        lt: (c, v) => keep((r) => cmp(read(r, c), v) < 0),
        gte: (c, v) => keep((r) => cmp(read(r, c), v) >= 0),
        order(c, o) {
          orders.push([c, o.ascending]);
          return q;
        },
        range(a, b) {
          window = [a, b];
          return q;
        },
        limit(n) {
          window = [0, n - 1];
          return q;
        },
        then(res, rej) {
          if (error) return Promise.resolve({ data: null, error, count: null }).then(res, rej);
          const sorted = [...rows].sort((a, b) => orders.reduce((acc, [c, asc]) => acc || cmp(read(a, c), read(b, c)) * (asc ? 1 : -1), 0));
          const [from, to] = window ?? [0, Infinity];
          const data = sorted.slice(from, Math.min(to + 1, from + MAX_ROWS_PER_REPLY)).map((r) =>
            cols === "*"
              ? r
              : Object.fromEntries(
                  cols.split(",").map((c) => {
                    const m = /^\s*(?:(\w+):)?(.+?)\s*$/.exec(c) as RegExpExecArray;
                    return [m[1] ?? m[2], read(r, m[2]) ?? null];
                  }),
                ),
          );
          return Promise.resolve({ data: head ? null : data, error: null, count: rows.length }).then(res, rej);
        },
      };
      return q;
    },
  };
}
