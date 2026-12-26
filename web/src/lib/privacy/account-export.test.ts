import { describe, expect, it, vi } from "vitest";
import { EXPORT_DATASETS, EXPORT_MAX_ROWS, buildAccountExport } from "./account-export";

const NOW = new Date("2026-12-26T00:00:00Z");

function db(answer: (table: string, from: number) => { data: unknown[] | null; error: { code: string; message: string } | null }) {
  const calls: { table: string; eq: [string, string][] }[] = [];
  return {
    calls,
    from(table: string) {
      const call = { table, eq: [] as [string, string][] };
      calls.push(call);
      const q = {
        select: () => q,
        eq: (c: string, v: string) => (call.eq.push([c, v]), q),
        order: () => q,
        range: async (from: number) => answer(table, from),
      };
      return q;
    },
  };
}

describe("account export", () => {
  it("covers what we hold, always by account id — never by an unverified e-mail", async () => {
    const d = db(() => ({ data: [{ x: 1 }], error: null }));
    const out = await buildAccountExport(d, "u1", NOW);
    expect(Object.keys(out.data)).toEqual(expect.arrayContaining(["account", "analyses", "submissions", "recognised_browsers", "visits"]));
    for (const c of d.calls) expect(c.eq[0]).toEqual([c.table === "app_users" ? "id" : "user_id", "u1"]);
    expect(d.calls.find((c) => c.table === "analytics_events")!.eq).toContainEqual(["source", "web"]);
  });

  it("no secret or payment column is ever listed", () => {
    for (const s of EXPORT_DATASETS) expect(s.columns, s.key).not.toMatch(/hash|token|stripe|password|access_|error_message|\*/);
  });

  it("a table that is not there yet, a failed read and a very long history are each said plainly", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const d = db((table) =>
      table === "intake_records" ? { data: null, error: { code: "PGRST205", message: "" } }
      : table === "projects" ? { data: null, error: { code: "57014", message: "" } }
      : table === "analytics_events" ? { data: Array.from({ length: 1_000 }, () => ({})), error: null }
      : { data: [], error: null });
    const { data } = await buildAccountExport(d, "u1", NOW);
    expect(data.submissions).toEqual({ rows: [], status: "not_enabled" });
    expect(data.projects!.status).toBe("unavailable");
    expect(data.visits).toMatchObject({ status: "truncated" });
    expect(data.visits!.rows).toHaveLength(EXPORT_MAX_ROWS);
  });
});
