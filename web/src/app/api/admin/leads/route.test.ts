// Colocated vitest for GET + POST /api/admin/leads and GET /api/admin/leads/export
// (G37 D36 — replaces the P9 suite that pinned the broken `status, notes`
// projection: those columns never existed, so the admin list was always empty).
//
// Pins:
//   - auth: 401 signed out, 403 signed-in non-admin (G36-A), on every verb
//   - GET: unified rows from leads + tbr_leads + contact_unlock_requests,
//     newest first, consent class per row, QA/test rows hidden unless
//     ?show_test=1, filters by interest / status / source
//   - GET before 0480: falls back to the 0001 projection, migrationPending
//     true, rows read-only, name / interest / consent read from payload
//   - POST: closed status set, bounded notes, ISO follow-up date, eq(id)
//     on `leads` only, updated_at stamped; 409 migration_pending on a missing
//     column; 404 when no row matched
//   - export: CSV of EXPRESS consent only (no assumed / none / test rows),
//     attachment + no-store

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; role?: string },
  sb: null as unknown,
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => mocks.user,
  ADMIN_EMAIL: "admin@blockid.au",
}));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => mocks.sb }));

import { GET, POST, dynamic, leadPatch } from "./route";
import { GET as EXPORT } from "./export/route";
import { NextRequest } from "next/server";

// ── fake supabase ───────────────────────────────────────────────────────────

type Rows = Record<string, unknown>[];
interface Fake {
  tables: Record<string, Rows>;
  /** leads select with these columns errors (simulates pre-0480). */
  missingLeadCols?: boolean;
  updates: Array<{ table: string; patch: Record<string, unknown>; eq: [string, unknown] | null }>;
  updateError?: unknown;
  updateMatches?: number;
}

function fakeClient(f: Fake) {
  return {
    from(table: string) {
      let cols = "";
      let inFilter: [string, string[]] | null = null;
      let updatePatch: Record<string, unknown> | null = null;
      let eqPair: [string, unknown] | null = null;
      const result = () => {
        if (updatePatch) {
          f.updates.push({ table, patch: updatePatch, eq: eqPair });
          if (f.updateError) return { data: null, error: f.updateError };
          return { data: Array.from({ length: f.updateMatches ?? 1 }, () => ({ id: eqPair?.[1] })), error: null };
        }
        if (table === "leads" && f.missingLeadCols && cols.includes("status")) {
          return { data: null, error: { code: "42703", message: 'column leads.status does not exist' } };
        }
        let data = f.tables[table] ?? [];
        if (inFilter) data = data.filter((r) => inFilter![1].includes(String(r[inFilter![0]])));
        return { data, error: null };
      };
      const q: Record<string, unknown> = {
        select: (c: string) => {
          cols = c;
          return q;
        },
        order: () => q,
        limit: () => q,
        in: (c: string, v: string[]) => {
          inFilter = [c, v];
          return q;
        },
        update: (p: Record<string, unknown>) => {
          updatePatch = p;
          return q;
        },
        eq: (c: string, v: unknown) => {
          eqPair = [c, v];
          return q;
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
      };
      return q;
    },
  };
}

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ID3 = "33333333-3333-4333-8333-333333333333";

function seed(): Fake {
  return {
    updates: [],
    tables: {
      leads: [
        {
          id: ID1, email: "jo@acme.io", source: "contact", created_at: "2026-12-12T03:00:00Z",
          payload: { message: "demo please", consent: true, consent_version: "2026-12-12.v2" },
          status: "new", notes: null, topic: "demo", interest: "demo", name: "Jo", follow_up_at: null,
          consent_at: "2026-12-12T03:00:00Z", consent_method: "contact_form",
        },
        {
          id: ID2, email: "old@acme.io", source: "contact", created_at: "2026-12-11T00:00:00Z",
          payload: { message: "pricing", name: "Old" }, status: "contacted", notes: "called", topic: "sales",
          interest: "report", name: "Old", follow_up_at: null, consent_at: null, consent_method: null,
        },
        {
          id: ID3, email: "qa-live-x@blockid.au", source: "qa", created_at: "2026-12-12T05:00:00Z",
          payload: {}, status: "new", notes: null, topic: null, interest: null, name: null, follow_up_at: null,
          consent_at: "2026-12-12T05:00:00Z", consent_method: "contact_form",
        },
      ],
      tbr_leads: [
        { id: 7, investor_name: "Ivy", investor_email: "ivy@fund.vc", investor_firm: "Fund", investor_role: "Partner", interest_level: "warm", message: "keen", created_at: "2026-12-10T00:00:00Z" },
      ],
      contact_unlock_requests: [
        { id: "u-1", investor_id: "inv-1", founder_email: "f@startup.au", ticker: "ACME", slug: null, message: "intro?", created_at: "2026-12-09T00:00:00Z" },
      ],
      app_users: [
        { id: "inv-1", email: "angel@fund.vc", display_name: "Angel", created_at: "2026-01-01T00:00:00Z" },
        { id: "x", email: "old@acme.io", display_name: "Old", created_at: "2026-05-01T00:00:00Z" },
      ],
      email_preferences: [],
    },
  };
}

function getReq(qs = "") {
  return new NextRequest(`https://blockid.au/api/admin/leads${qs}`);
}
function postReq(body: unknown) {
  return new NextRequest("https://blockid.au/api/admin/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

let fake: Fake;
beforeEach(() => {
  mocks.user = { id: "a", email: "admin@blockid.au", role: "admin" };
  fake = seed();
  mocks.sb = fakeClient(fake);
});

describe("auth", () => {
  it("dynamic = force-dynamic", () => expect(dynamic).toBe("force-dynamic"));

  it("401 signed out, 403 non-admin — GET, POST and export", async () => {
    mocks.user = null;
    expect((await GET(getReq())).status).toBe(401);
    expect((await POST(postReq({ id: ID1, status: "won" }))).status).toBe(401);
    expect((await EXPORT()).status).toBe(401);
    mocks.user = { id: "u", email: "someone@acme.io", role: "user" };
    expect((await GET(getReq())).status).toBe(403);
    expect((await POST(postReq({ id: ID1, status: "won" }))).status).toBe(403);
    expect((await EXPORT()).status).toBe(403);
    expect(fake.updates).toHaveLength(0);
  });
});

describe("GET /api/admin/leads", () => {
  it("unified list, newest first, test rows hidden by default, consent classes", async () => {
    const res = await GET(getReq());
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { rows: Array<Record<string, unknown>>; migrationPending: boolean };
    expect(body.migrationPending).toBe(false);
    expect(body.rows.map((r) => r.key)).toEqual([`leads:${ID1}`, `leads:${ID2}`, "tbr_leads:7", "contact_unlock_requests:u-1"]);
    const [jo, old, ivy, angel] = body.rows;
    expect(jo).toMatchObject({ consent: "express", consentDetail: "contact_form · 2026-12-12.v2", editable: true, interest: "demo", message: "demo please" });
    // Account created before the 25/09/2026 cut-over → assumed, not express.
    expect(old).toMatchObject({ consent: "assumed", status: "contacted", notes: "called" });
    expect(ivy).toMatchObject({ table: "tbr_leads", editable: false, consent: "none", topic: "investor · warm", name: "Ivy (Partner, Fund)" });
    expect(angel).toMatchObject({ table: "contact_unlock_requests", email: "angel@fund.vc", editable: false, topic: "intro → ACME" });
  });

  it("?show_test=1 includes QA rows; filters by interest / status / source", async () => {
    let rows = ((await (await GET(getReq("?show_test=1"))).json()) as { rows: unknown[] }).rows;
    expect(rows).toHaveLength(5);
    rows = ((await (await GET(getReq("?interest=demo"))).json()) as { rows: unknown[] }).rows;
    expect(rows).toHaveLength(1);
    rows = ((await (await GET(getReq("?status=contacted"))).json()) as { rows: unknown[] }).rows;
    expect(rows).toHaveLength(1);
    rows = ((await (await GET(getReq("?source=tbr_lead"))).json()) as { rows: unknown[] }).rows;
    expect(rows).toHaveLength(1);
  });

  it("before 0480: base projection, migrationPending, read-only rows, consent from payload", async () => {
    fake.missingLeadCols = true;
    fake.tables.leads = [
      { id: ID1, email: "jo@acme.io", source: "contact", created_at: "2026-12-12T03:00:00Z", payload: { name: "Jo", interest: "demo", message: "m", consent: true, consent_version: "2026-12-12.v2", consent_method: "contact_form" } },
    ];
    const body = (await (await GET(getReq())).json()) as { rows: Array<Record<string, unknown>>; migrationPending: boolean };
    expect(body.migrationPending).toBe(true);
    expect(body.rows[0]).toMatchObject({ name: "Jo", interest: "demo", editable: false, consent: "express", status: "new" });
  });

  it("no database → empty list, not a crash", async () => {
    mocks.sb = null;
    expect(await (await GET(getReq())).json()).toEqual({ rows: [], migrationPending: false, warnings: [] });
  });
});

describe("POST /api/admin/leads", () => {
  it("updates status / notes / follow_up_at on ONE leads row with updated_at", async () => {
    const res = await POST(postReq({ id: ID1, status: "demo_booked", notes: "  Thu 10am ", follow_up_at: "2026-12-15" }));
    expect(res.status).toBe(200);
    expect(fake.updates).toHaveLength(1);
    const u = fake.updates[0]!;
    expect(u.table).toBe("leads");
    expect(u.eq).toEqual(["id", ID1]);
    expect(u.patch).toMatchObject({ status: "demo_booked", notes: "Thu 10am", follow_up_at: "2026-12-15T00:00:00.000Z" });
    expect(typeof u.patch.updated_at).toBe("string");
    // never copies unrelated keys
    expect(Object.keys(u.patch).sort()).toEqual(["follow_up_at", "notes", "status", "updated_at"]);
  });

  it("rejects bad input with 400 and writes nothing", async () => {
    for (const body of [
      { id: "not-a-uuid", status: "won" },
      { id: ID1, status: "converted" },
      { id: ID1, notes: 5 },
      { id: ID1, notes: "x".repeat(4001) },
      { id: ID1, follow_up_at: "soon" },
      { id: ID1 },
    ]) {
      expect((await POST(postReq(body))).status).toBe(400);
    }
    expect(fake.updates).toHaveLength(0);
  });

  it("missing 0480 columns → 409 migration_pending", async () => {
    fake.updateError = { code: "PGRST204", message: "Could not find the 'status' column of 'leads' in the schema cache" };
    const res = await POST(postReq({ id: ID1, status: "won" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "migration_pending" });
  });

  it("no matching row → 404", async () => {
    fake.updateMatches = 0;
    expect((await POST(postReq({ id: ID1, status: "won" }))).status).toBe(404);
  });

  it("leadPatch clears notes / follow-up with null", () => {
    const r = leadPatch({ id: ID1, notes: "", follow_up_at: null });
    expect(r.ok && r.patch).toMatchObject({ notes: null, follow_up_at: null });
  });
});

describe("GET /api/admin/leads/export", () => {
  it("CSV of express consent only — no assumed, none, or test rows", async () => {
    const res = await EXPORT();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="blockid-express-consent-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const csv = await res.text();
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^jo@acme\.io,Jo,demo,demo,contact,express,/);
    expect(csv).not.toContain("old@acme.io"); // assumed
    expect(csv).not.toContain("ivy@fund.vc"); // none
    expect(csv).not.toContain("qa-live-x"); // test row even though express
  });

  it("an unsubscribed address never exports, even with an express grant", async () => {
    fake.tables.email_preferences = [{ email: "jo@acme.io", marketing_consent_at: "2026-12-12T03:00:00Z", unsubscribed_all: true, suppressed_reason: null }];
    const csv = await (await EXPORT()).text();
    expect(csv).not.toContain("jo@acme.io");
  });
});
