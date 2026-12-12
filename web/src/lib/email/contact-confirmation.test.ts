// G37 D36 — the contact / demo confirmation: transactional wording, the
// 1-business-day promise, demo "what to expect" + the sample report link,
// and the T-class send shape. F2-1: nothing the submitter typed is echoed to
// the (unverified) address; the double opt-in link rides only when ticked.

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
    const r = renderContactConfirmation({ interest: "demo" });
    expect(r.subject).toBe("We got your BlockID demo request");
    expect(r.html).toContain("Hi,");
    expect(r.html).toContain("within 1 business day (Sydney time)");
    expect(r.html).toContain("What to expect");
    expect(r.html).toContain('href="https://blockid.au/tbr/demo"');
    expect(r.text).toContain("Sample report: https://blockid.au/tbr/demo");
  });

  it("non-demo: no sample-report button, still the reply promise", () => {
    const r = renderContactConfirmation({ interest: "partnership" });
    expect(r.subject).toBe("We got your message — BlockID");
    expect(r.html).toContain("Hi,");
    expect(r.html).not.toContain("/tbr/demo");
    expect(r.html).toContain("within 1 business day (Sydney time)");
  });

  it("F2-1: relays nothing the submitter typed — the input has no name / message slot and the copy is fixed", () => {
    // Even if a caller smuggles extra fields in, the render ignores them.
    const smuggled = { interest: "other", name: "Click http://evil.example", message: "<b>buy crypto</b> at evil.example" } as never;
    const r = renderContactConfirmation(smuggled);
    for (const out of [r.html, r.text, r.subject]) {
      expect(out).not.toContain("evil.example");
      expect(out).not.toContain("Click");
      expect(out).not.toContain("Your message");
    }
    expect(r.html).toContain("ABN");
    expect(r.html).toContain("nothing else will be sent");
  });

  it("F2-1: the double opt-in button appears only with a consent link, and only an http(s) one", () => {
    expect(renderContactConfirmation({ interest: "demo" }).html).not.toContain("Yes, keep me posted");
    const url = "https://blockid.au/contact/keep-posted?token=abc.123.sig";
    const r = renderContactConfirmation({ interest: "demo", consentUrl: url });
    expect(r.html).toContain("Yes, keep me posted");
    expect(r.html).toContain(`href="${url}"`);
    expect(r.text).toContain(`Yes, keep me posted: ${url}`);
    expect(r.text).toContain("expires in 14 days");
    expect(renderContactConfirmation({ interest: "demo", consentUrl: "javascript:alert(1)" }).html).not.toContain("Yes, keep me posted");
  });
});

describe("sendContactConfirmation", () => {
  it("sends once as T-class with its own flow/template and never throws", async () => {
    await sendContactConfirmation("jo@acme.io", { interest: "demo" });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({ to: "jo@acme.io", emailClass: "T", template: "contact_confirmation" });
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await sendContactConfirmation("jo@acme.io", { interest: "demo" });
    expect(r.ok).toBe(false);
    err.mockRestore();
  });
});
