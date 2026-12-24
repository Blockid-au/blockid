import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The one app-side path for ops alerts and operator notifications. A silent
// regression here means the founder stops hearing about failures, so the
// contract is pinned: recipient, subject, dedup flag, storm cap, never throws.

type Args = { to: string; subject: string; text: string; dedup?: boolean };
const sendEmail = vi.hoisted(() => vi.fn<(a: unknown) => Promise<boolean>>());
vi.mock("@/lib/ops-alert-email", () => ({ sendOpsAlertEmail: sendEmail }));

const ENV = ["OPS_ALERT_EMAIL_TEST", "ADMIN_EMAIL", "ALERT_EMAIL"] as const;
let saved: Record<string, string | undefined>;
let sendOpsAlert: (t: string) => Promise<boolean>;
let mdEscape: (t: string) => string;
let errorSpy: ReturnType<typeof vi.spyOn>;
const args = (n = 0) => sendEmail.mock.calls[n][0] as Args;

beforeEach(async () => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.OPS_ALERT_EMAIL_TEST = "1";
  process.env.ADMIN_EMAIL = "ops@example.com";
  delete process.env.ALERT_EMAIL;
  sendEmail.mockReset().mockResolvedValue(true);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.resetModules(); // fresh hourly window
  ({ sendOpsAlert, mdEscape } = await import("./ops-alert"));
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  errorSpy.mockRestore();
});

describe("sendOpsAlert", () => {
  it("mails ADMIN_EMAIL with the first line as subject, Markdown markers removed", async () => {
    await expect(sendOpsAlert("⚠️ *Cron Failed*: `x`\nline 2")).resolves.toBe(true);
    expect(args()).toEqual({
      to: "ops@example.com",
      subject: "[blockid ops] ⚠️ Cron Failed: x",
      text: "⚠️ Cron Failed: x\nline 2",
      dedup: true,
    });
  });

  it("prefers ALERT_EMAIL", async () => {
    process.env.ALERT_EMAIL = "alerts@example.com";
    await sendOpsAlert("x failed");
    expect(args().to).toBe("alerts@example.com");
  });

  it("never dedups a business notification", async () => {
    await sendOpsAlert("🎯 New lead: Jane (jane@example.com)\nfrom /pricing");
    expect(args().dedup).toBe(false);
  });

  it("returns false and says so when no recipient is configured", async () => {
    delete process.env.ADMIN_EMAIL;
    await expect(sendOpsAlert("x")).resolves.toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
  });

  it("does nothing under test without the opt-in hook", async () => {
    delete process.env.OPS_ALERT_EMAIL_TEST;
    await expect(sendOpsAlert("x")).resolves.toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("passes a delivery failure through, and never throws", async () => {
    sendEmail.mockResolvedValueOnce(false);
    await expect(sendOpsAlert("x")).resolves.toBe(false);
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    await expect(sendOpsAlert("x")).resolves.toBe(false);
    expect(errorSpy.mock.calls.flat().join(" ")).toContain("smtp down");
  });

  it("caps at 30 alerts an hour", async () => {
    for (let i = 0; i < 30; i++) expect(await sendOpsAlert(`lead ${i}`)).toBe(true);
    expect(await sendOpsAlert("lead 31")).toBe(false);
    expect(sendEmail).toHaveBeenCalledTimes(30);
  });
});

describe("mdEscape", () => {
  it("escapes only _ * ` [", () => {
    expect(mdEscape("_a*b`c[d](#)~ Tóm")).toBe("\\_a\\*b\\`c\\[d](#)~ Tóm");
  });

  it("round-trips: escaped dynamic text reaches the e-mail literally", async () => {
    const raw = "*.log _x_ `y` [P9]";
    await sendOpsAlert(`*Note*: ${mdEscape(raw)}`);
    expect(args().text).toBe(`Note: ${raw}`);
  });
});
