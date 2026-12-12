import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "11111111-2222-4333-8444-555555555555";
const ANALYSIS = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SESSION = "cs_test_a1B2c3D4e5F6g7H8i9J0";

let row: Record<string, unknown> | null = null;

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }),
      }),
    }),
  }),
}));

vi.mock("@/lib/analyses/first-analysis/download-token", () => ({
  mintDownloadToken: (id: string) => `999.sig-${id.slice(0, 4)}`,
}));

import { GET } from "./route";
import { handedOffAnalysisId, sessionMatches } from "@/lib/guest-analysis/session-binding";

function call(query = "") {
  return GET(new Request(`http://localhost/api/guest-analysis/status/${ORDER}${query}`), {
    params: Promise.resolve({ id: ORDER }),
  });
}

beforeEach(() => {
  row = {
    status: "analyzing",
    delivered_at: null,
    report_pdf_url: null,
    stripe_session_id: SESSION,
    report_data: { fullReport: { analysisId: ANALYSIS } },
  };
});

describe("sessionMatches (G37 session binding)", () => {
  it("accepts only the exact stored Checkout Session id", () => {
    expect(sessionMatches(SESSION, SESSION)).toBe(true);
    expect(sessionMatches(`${SESSION}x`, SESSION)).toBe(false);
    expect(sessionMatches("cs_test_other0000000", SESSION)).toBe(false);
    expect(sessionMatches(null, SESSION)).toBe(false);
    expect(sessionMatches(SESSION, null)).toBe(false);
    expect(sessionMatches("not-a-session", "not-a-session")).toBe(false);
  });

  it("reads the hand-off analysis id only when it is a uuid", () => {
    expect(handedOffAnalysisId({ fullReport: { analysisId: ANALYSIS } })).toBe(ANALYSIS);
    expect(handedOffAnalysisId({ fullReport: { analysisId: "x" } })).toBeNull();
    expect(handedOffAnalysisId(null)).toBeNull();
  });
});

describe("GET /api/guest-analysis/status/[id]", () => {
  it("without the paying session never leaks the analysis id or link", async () => {
    const res = await call();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ status: "analyzing", deliveredAt: null, reportPdfUrl: null, verified: false });
    expect(JSON.stringify(body)).not.toContain(ANALYSIS);
  });

  it("a wrong session id is treated as unverified", async () => {
    const body = await (await call("?session_id=cs_test_wrongwrongwrong123")).json();
    expect(body.verified).toBe(false);
    expect(body.analysisId).toBeUndefined();
    expect(body.reportUrl).toBeUndefined();
  });

  it("the paying session gets the signed live-timeline link", async () => {
    const res = await call(`?session_id=${SESSION}`);
    const body = await res.json();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      verified: true,
      handedOff: true,
      analysisId: ANALYSIS,
      reportUrl: `/analyze/${ANALYSIS}?t=999.sig-aaaa`,
      refunded: false,
    });
  });

  it("before hand-off the paying session sees no link yet", async () => {
    row = { ...row, status: "paid", report_data: null };
    const body = await (await call(`?session_id=${SESSION}`)).json();
    expect(body).toMatchObject({ verified: true, handedOff: false, analysisId: null, reportUrl: null });
  });

  it("reports a refunded order to the paying session", async () => {
    row = { ...row, status: "refunded" };
    const body = await (await call(`?session_id=${SESSION}`)).json();
    expect(body.refunded).toBe(true);
  });

  it("404s an unknown order and 400s a bad id", async () => {
    row = null;
    expect((await call()).status).toBe(404);
    const bad = await GET(new Request("http://localhost/x"), { params: Promise.resolve({ id: "nope" }) });
    expect(bad.status).toBe(400);
  });
});
