import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const user = vi.fn(async (): Promise<unknown> => null);
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => user() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => null }));

import { flushIntakeAttempts, noteIntake, reasonFor, recordIntake, setIntakeSink, withIntakeAttempt, type IntakeDetail } from "./intake-attempt";
import type { IntakeAttemptParams } from "./web-events";

const HUMAN = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "cf-connecting-ip": "203.0.113.9",
};
const req = (headers: Record<string, string> = {}) => new Request("https://blockid.au/api/x", { method: "POST", headers: { ...HUMAN, ...headers } });
let rows: { row: IntakeAttemptParams; detail: IntakeDetail }[] = [];

beforeEach(() => {
  rows = [];
  user.mockReset().mockResolvedValue(null);
  setIntakeSink((row, _h, detail) => void rows.push({ row, detail }));
});
afterEach(() => setIntakeSink(null));

async function run(handler: (r: Request) => Response | Promise<Response>, meta: Parameters<typeof withIntakeAttempt>[0] = { surface: "analyze" }, headers = {}) {
  const res = await withIntakeAttempt(meta, handler)(req(headers));
  await flushIntakeAttempts();
  return res;
}

describe("outcome comes from the response", () => {
  it.each([
    [200, { ok: true }, "submitted", null],
    [200, { ok: false, reason: "free_report_allowance_used" }, "rejected", "free_report_allowance_used"],
    [400, { error: "Invalid JSON body" }, "rejected", "invalid_input"],
    [400, { error: "x y", field: "email" }, "rejected", "invalid_email"],
    [413, { error: "file_too_large" }, "rejected", "file_too_large"],
    [429, { error: "slow down" }, "rejected", "rate_limited"],
    [500, { error: "Intake failed: my idea" }, "failed", "http_500"],
  ] as const)("%i %j → %s / %s", async (status, body, outcome, reason) => {
    const res = await run(() => Response.json(body, { status }));
    expect(rows[0]!.row).toEqual({ surface: "analyze", input_kind: "unknown", outcome, reason, traffic: "human" });
    expect(await res.json()).toEqual(body); // the visitor still gets the whole response
  });

  it("a throwing handler is recorded as failed and still throws", async () => {
    await expect(run(() => { throw new Error("boom"); })).rejects.toThrow("boom");
    await flushIntakeAttempts();
    expect(rows[0]!.row).toMatchObject({ outcome: "failed", reason: "http_500" });
  });

  it("a stream is passed through unread", async () => {
    const res = await run(() => new Response("data: 1\n\n", { headers: { "content-type": "text/event-stream" } }));
    expect(rows[0]!.row.outcome).toBe("submitted");
    expect(await res.text()).toBe("data: 1\n\n");
  });
});

describe("notes", () => {
  it("content and e-mail go to the record only — the event row never has them", async () => {
    await run((r) => {
      noteIntake(r, { kind: "text", email: "a@example.com", content: { description: "my idea" } });
      noteIntake(r, { content: { url: "https://a.co" }, analysisId: "id-1" });
      return Response.json({ ok: true });
    });
    expect(rows[0]!.detail).toMatchObject({ email: "a@example.com", analysisId: "id-1", content: { description: "my idea", url: "https://a.co" } });
    expect(Object.keys(rows[0]!.row).sort()).toEqual(["input_kind", "outcome", "reason", "surface", "traffic"]);
    expect(JSON.stringify(rows[0]!.row)).not.toMatch(/idea|example/);
  });

  it("skip records nothing; a filled hidden field is a bot; the outcome can be corrected", async () => {
    await run((r) => (noteIntake(r, { skip: true }), Response.json({ ok: true })));
    expect(rows).toHaveLength(0);
    await run((r) => (noteIntake(r, { honeypot: true }), Response.json({ ok: true })));
    expect(rows[0]!.row.traffic).toBe("bot");
    await run((r) => (noteIntake(r, { outcome: "rejected", reason: "email_taken" }), Response.json({ ok: true, pending: true })));
    expect(rows[1]!.row).toMatchObject({ outcome: "rejected", reason: "email_taken" });
  });

  it("the signed-in account is used; staff are internal", async () => {
    user.mockResolvedValue({ id: "u1", email: "qa@blockid.au", role: "user" });
    await run(() => Response.json({ ok: true }), { surface: "analyze" }, { cookie: "blockid_session=t" });
    expect(rows[0]).toMatchObject({ row: { traffic: "internal" }, detail: { userId: "u1", email: "qa@blockid.au" } });
  });
});

it("recordIntake, for places with no response", async () => {
  recordIntake({ surface: "signup", input_kind: "google", outcome: "completed" }, req().headers, { userId: "u1", email: "a@example.com" });
  await flushIntakeAttempts();
  expect(rows[0]).toMatchObject({ row: { surface: "signup", traffic: "human" }, detail: { userId: "u1" } });
});

it("without a sink nothing is recorded under vitest", async () => {
  setIntakeSink(null);
  await run(() => Response.json({ ok: true }));
  expect(rows).toHaveLength(0);
});

it("a reason is always a code, never prose", () => {
  expect(reasonFor(400, { error: "Your idea about robots is too short" })).toBe("invalid_input");
  expect(reasonFor(418, null)).toBe("http_418");
});
