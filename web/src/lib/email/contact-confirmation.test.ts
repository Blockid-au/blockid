// G37 D36 — the contact / demo confirmation: transactional wording, the
// 1-business-day promise, demo "what to expect" + the sample report link,
// escaping of the quoted message, and the T-class send shape.

import { beforeEach, describe, expect, it, vi } from "vitest";

const sendEmail = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/email-core", () => ({ sendEmail: (a: unknown) => sendEmail(a) }));

import { renderContactConfirmation, sendContactConfirmation } from "./contact-confirmation";

beforeEach(() => {
  sendEmail.mockReset().mockResolvedValue({ ok: true, id: "x" });
  delete process.env.NEXT_PUBLIC_SITE_URL;
});

describe("renderContactConfirmation", () => {
  it("demo: what to expect + the /tbr/demo sample report + 1 Sydney business day", () => {
    const r = renderContactConfirmation({ name: "Jo Smith", interest: "demo", message: "Show me" });
    expect(r.subject).toBe("We got your BlockID demo request");
    expect(r.html).toContain("Hi Jo,");
    expect(r.html).toContain("within 1 business day (Sydney time)");
    expect(r.html).toContain("What to expect");
    expect(r.html).toContain('href="https://blockid.au/tbr/demo"');
    expect(r.text).toContain("Sample report: https://blockid.au/tbr/demo");
  });

  it("non-demo: no sample-report button, still the reply promise", () => {
    const r = renderContactConfirmation({ name: null, interest: "partnership", message: "hi" });
    expect(r.subject).toBe("We got your message — BlockID");
    expect(r.html).toContain("Hi,");
    expect(r.html).not.toContain("/tbr/demo");
    expect(r.html).toContain("within 1 business day (Sydney time)");
  });

  it("escapes the quoted message and carries the sender identity", () => {
    const r = renderContactConfirmation({ name: "<b>x</b>", interest: "other", message: "<script>alert(1)</script>" });
    expect(r.html).not.toContain("<script>");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).toContain("ABN");
    expect(r.html).toContain("nothing else will be sent");
  });
});

describe("sendContactConfirmation", () => {
  it("sends once as T-class with its own flow/template and never throws", async () => {
    await sendContactConfirmation("jo@acme.io", { name: "Jo", interest: "demo", message: "m" });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({ to: "jo@acme.io", emailClass: "T", template: "contact_confirmation" });
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await sendContactConfirmation("jo@acme.io", { name: "Jo", interest: "demo", message: "m" });
    expect(r.ok).toBe(false);
    err.mockRestore();
  });
});
