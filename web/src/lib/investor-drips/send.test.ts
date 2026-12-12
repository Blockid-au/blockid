// G37 D36 — the investor drip (Step 1 from the lead route + Steps 2/3 from
// the cron) is paused unless TBR_LEAD_DRIP_EMAIL=live, matching the
// 25/09/2026 `# PAUSED-EMAIL tbr-lead-drip` crontab line.

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const sb = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => sb }));
const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendEmail: (a: unknown) => mail.send(a) }));

import { investorDripEnabled, sendStep1 } from "./send";

afterEach(() => {
  delete process.env.TBR_LEAD_DRIP_EMAIL;
  vi.restoreAllMocks();
});

describe("investorDripEnabled", () => {
  it("only an explicit `live` turns it on", () => {
    expect(investorDripEnabled({})).toBe(false);
    expect(investorDripEnabled({ TBR_LEAD_DRIP_EMAIL: "dry" })).toBe(false);
    expect(investorDripEnabled({ TBR_LEAD_DRIP_EMAIL: "1" })).toBe(false);
    expect(investorDripEnabled({ TBR_LEAD_DRIP_EMAIL: " Live " })).toBe(true);
  });
});

describe("sendStep1 while paused", () => {
  it("sends nothing and claims no drip slot", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const ok = await sendStep1({ leadId: 1, investorEmail: "ivy@fund.vc", investorName: null, shareToken: "tok12345", projectId: null, baseUrl: "https://blockid.au" });
    expect(ok).toBe(false);
    expect(sb.from).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });
});
