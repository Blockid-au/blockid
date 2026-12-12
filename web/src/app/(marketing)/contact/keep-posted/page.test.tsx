// G37 F2-1 — /contact/keep-posted: a valid token shows ONE button (a plain
// same-origin form POST); loading the page records nothing. Bad / expired
// tokens and the post-confirm statuses show fixed copy only.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToReadableStream } from "react-dom/server";

vi.mock("@/components/marketing/marketing-shell", () => ({
  MarketingShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import KeepPostedPage, { metadata } from "./page";
import { mintContactConsentToken, newContactConsentNonce } from "@/lib/leads/contact-consent-token";

async function html(params: Record<string, string>): Promise<string> {
  const el = await KeepPostedPage({ searchParams: Promise.resolve(params) });
  const stream = await renderToReadableStream(el);
  await stream.allReady;
  return new Response(stream).text();
}

beforeEach(() => {
  process.env.REPORT_LINK_SECRET = "test-secret-0123456789abcdef";
});
afterEach(() => {
  delete process.env.REPORT_LINK_SECRET;
});

describe("/contact/keep-posted", () => {
  it("valid token → the confirm form posting the token to /api/lead/confirm; noindex", async () => {
    const token = mintContactConsentToken(newContactConsentNonce())!;
    const out = await html({ token });
    const form = /<form[^>]*>/.exec(out)?.[0] ?? "";
    expect(form).toContain('action="/api/lead/confirm"');
    expect(form).toContain('method="post"');
    expect(out).toContain(`name="token" value="${token}"`);
    expect(out).toContain("Yes, keep me posted");
    expect((out.match(/<h1\b/g) ?? []).length).toBe(1);
    expect(metadata.robots).toMatchObject({ index: false });
  });

  it("no / tampered token → invalid, expired → expired; no form", async () => {
    expect(await html({})).toContain("This link is not valid");
    const t = mintContactConsentToken(newContactConsentNonce())!;
    const bad = await html({ token: t.slice(0, -2) + "zz" });
    expect(bad).toContain("This link is not valid");
    expect(bad).not.toContain("<form");
    const old = mintContactConsentToken(newContactConsentNonce(), { now: Date.now() - 30 * 86_400_000 })!;
    expect(await html({ token: old })).toContain("This link has expired");
  });

  it("?status=done shows the thank-you; an unknown status falls back to the token check", async () => {
    expect(await html({ status: "done" })).toContain("you&#x27;re on the list");
    expect(await html({ status: "pwned" })).toContain("This link is not valid");
  });
});
