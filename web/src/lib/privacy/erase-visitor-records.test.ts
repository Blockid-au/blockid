import { describe, expect, it } from "vitest";
import { eraseVisitorRecords } from "./erase-visitor-records";

type Row = Record<string, unknown>;
const ME = "u-me";
const MAIL = "me@example.com";

const cell = (r: Row, col: string) => {
  const [head, key] = col.split("->>");
  return (key ? (r[head] as Row | undefined)?.[key] : r[head]) ?? null;
};

function fakeDb(tables: Record<string, Row[]>, fail: Record<string, { code: string }> = {}) {
  const order: string[] = [];
  const db = {
    from(table: string) {
      const tests: ((r: Row) => boolean)[] = [];
      let del = false;
      const q = {
        select: () => q,
        delete: () => ((del = true), q),
        eq: (c: string, v: unknown) => (tests.push((r) => cell(r, c) === v), q),
        is: (c: string, v: unknown) => (tests.push((r) => cell(r, c) === v), q),
        in: (c: string, v: unknown[]) => (tests.push((r) => v.includes(cell(r, c))), q),
        then(resolve: (v: unknown) => unknown) {
          if (fail[table]) return resolve({ data: null, count: null, error: { ...fail[table], message: MAIL } });
          const hit = (tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
          if (!del) return resolve({ data: hit, error: null });
          order.push(table);
          tables[table] = (tables[table] ?? []).filter((r) => !hit.includes(r));
          return resolve({ data: null, count: hit.length, error: null });
        },
      };
      return q;
    },
  };
  return { db, tables, order };
}

const seed = () => ({
  customer_identities: [
    { id: "own", visitor_id: "v1", user_id: ME, email: MAIL },
    { id: "own-anon", visitor_id: "v1", user_id: null, email: null },
    { id: "shared-me", visitor_id: "v2", user_id: ME, email: MAIL },
    { id: "shared-other", visitor_id: "v2", user_id: "u-2", email: "b@example.com" },
  ],
  intake_records: [
    { id: "mine", visitor_id: null, user_id: ME, email: null },
    { id: "before-signup", visitor_id: null, user_id: null, email: MAIL },
    { id: "own-browser", visitor_id: "v1", user_id: null, email: null },
    { id: "shared-browser", visitor_id: "v2", user_id: null, email: null },
    { id: "other", visitor_id: "v2", user_id: "u-2", email: "b@example.com" },
  ],
  analytics_events: [
    { id: "visit", source: "web", user_id: ME, params: {} },
    { id: "own-visit", source: "web", user_id: null, params: { visitor_id: "v1" } },
    { id: "shared-visit", source: "web", user_id: null, params: { visitor_id: "v2" } },
    { id: "sign-up", source: "server", user_id: ME, params: {} },
  ],
});
const ids = (rows: Row[]) => rows.map((r) => r.id);

describe("eraseVisitorRecords", () => {
  it("removes the person's rows and leaves a shared browser's unnamed rows and other people alone", async () => {
    const { db, tables, order } = fakeDb(seed());
    const removed = await eraseVisitorRecords(db, { userId: ME, email: "Me@Example.com" });
    expect(ids(tables.customer_identities)).toEqual(["shared-other"]);
    expect(ids(tables.intake_records)).toEqual(["shared-browser", "other"]);
    expect(ids(tables.analytics_events)).toEqual(["shared-visit", "sign-up"]);
    expect(removed).toEqual({ intake_records: 3, analytics_events: 2, customer_identities: 3 });
    // The links say which browser is whose: gone first, a retry could not finish.
    expect(order.lastIndexOf("intake_records")).toBeLessThan(order.indexOf("customer_identities"));
  });

  it("tables that do not exist yet are nothing to erase", async () => {
    const { db } = fakeDb(seed(), { customer_identities: { code: "PGRST205" }, intake_records: { code: "42P01" } });
    await expect(eraseVisitorRecords(db, { userId: ME, email: MAIL })).resolves.toMatchObject({ analytics_events: 1 });
  });

  it("any other failure throws, by code only", async () => {
    const { db } = fakeDb(seed(), { intake_records: { code: "57014" } });
    await expect(eraseVisitorRecords(db, { userId: ME, email: MAIL })).rejects.toThrow(/^intake_records: 57014$/);
  });
});
