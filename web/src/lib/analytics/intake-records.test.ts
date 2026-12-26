import { describe, expect, it, vi } from "vitest";
const insert = vi.fn(async (..._a: unknown[]) => ({ error: null }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => ({ from: () => ({ insert }) }) }));
import { MAX_CONTENT_BYTES, buildContent, intakeRecordRow, scrubSubmittedText, writeIntakeRecord } from "./intake-records";

const ID = "3f1c1c1e-1111-4111-8111-111111111111";
const base = { visitorId: null, userId: null, email: null, sessionId: "s" };
const row = (outcome: "submitted" | "rejected" | "failed") => ({ surface: "analyze", input_kind: "text", outcome, traffic: "human" as const });

describe("scrubSubmittedText", () => {
  // Built from parts so the repo's secret scanner does not see a key.
  it.each([
    ["sk_" + "live_abcdefgh12345678"],
    ["ghp" + "_abcdefghijklmnopqrstuvwxyz0123"],
    ["eyJhbGciOiJI" + ".eyJzdWIiOiIx" + ".abcDEF123"],
    ["4242 4242 4242 4242"],
  ])("removes %s", (secret) => {
    const out = scrubSubmittedText(`before ${secret} after`);
    expect(out).toBe("before [removed] after");
  });

  it("removes a labelled password and token-like URL parts, keeps the rest", () => {
    expect(scrubSubmittedText("Password: hunter2, thanks")).not.toContain("hunter2");
    const url = scrubSubmittedText("see https://me:pw@docs.example.com/deck?token=abc&page=2");
    expect(url).toBe("see https://docs.example.com/deck?page=2");
  });

  it("leaves ordinary business text alone", () => {
    const s = "ABN 51 824 753 556, raised $1,200,000 in 2025, call 0412 345 678. https://acme.com.au/about?ref=hn";
    expect(scrubSubmittedText(s)).toBe(s);
  });

  it("produces text Postgres accepts as jsonb", () => {
    expect(scrubSubmittedText("a\u0000b\ud83d")).toBe("ab\ufffd");
  });
});

describe("buildContent", () => {
  it("drops credential fields at any depth and empty values", () => {
    expect(
      buildContent({ name: "Acme", password: "x", nested: { api_key: "k", card_number: "1", ok: 1 }, blank: " ", none: null, stripe_payment_method_id: "pm_1" }),
    ).toEqual({ name: "Acme", nested: { ok: 1 } });
    expect(buildContent({ password: "x" })).toBeNull();
    expect(buildContent(undefined)).toBeNull();
  });

  it("fits a whole deck into the cap by shortening the longest text", () => {
    const out = buildContent({ file_name: "deck.pdf", file_text: "é".repeat(200_000) })!;
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(MAX_CONTENT_BYTES);
    expect(out).toMatchObject({ file_name: "deck.pdf", truncated: true });
    const many = buildContent(Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, { a: "x".repeat(5_000) }])))!;
    expect(Buffer.byteLength(JSON.stringify(many))).toBeLessThanOrEqual(MAX_CONTENT_BYTES);
  });
});

describe("intakeRecordRow", () => {
  it("a saved run points at its analysis; a refused one keeps what was submitted", () => {
    const content = { description: "robots" };
    expect(intakeRecordRow({ ...base, row: row("submitted"), content, analysisId: ID })).toMatchObject({ analysis_id: ID, content: null });
    expect(intakeRecordRow({ ...base, row: row("submitted"), content, analysisId: null })).toMatchObject({ analysis_id: null, content });
    expect(intakeRecordRow({ ...base, row: { ...row("rejected"), reason: "email_invalid" }, content })).toMatchObject({ reason: "email_invalid", content });
    expect(intakeRecordRow({ ...base, row: row("failed"), content, guestAnalysisId: ID })).toMatchObject({ guest_analysis_id: ID, content });
  });
});

it("writeIntakeRecord stores nothing until the date is reached and capture is switched on", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-16T12:59:59Z") });
  try {
    const input = { ...base, row: row("rejected"), content: { description: "robots" } };
    await writeIntakeRecord(input);
    expect(insert).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2027-01-16T13:00:00Z"));
    await writeIntakeRecord(input);
    expect(insert).not.toHaveBeenCalled(); // the date alone is not enough
    vi.stubEnv("G42_IDENTITY_CAPTURE", "on");
    await writeIntakeRecord(input);
    expect(insert).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
