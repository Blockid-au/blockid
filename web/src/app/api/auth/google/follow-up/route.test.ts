// G37 F2-2 — POST /api/auth/google/follow-up mints the single-use nonce the
// Google sign-in follow-up box needs: HttpOnly, SameSite=Strict, scoped to
// /api/auth/google, same value in the JSON body.

import { describe, expect, it } from "vitest";
import { POST } from "./route";

describe("POST /api/auth/google/follow-up", () => {
  it("sets an HttpOnly SameSite=Strict nonce cookie on /api/auth/google and returns the same nonce", async () => {
    const res = await POST(new Request("https://blockid.au/api/auth/google/follow-up", { method: "POST" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; nonce: string };
    expect(body.ok).toBe(true);
    expect(body.nonce).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toContain(`blockid_followup_g=${body.nonce}`);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=strict/i);
    expect(set).toContain("Path=/api/auth/google");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("mints a fresh nonce every call", async () => {
    const a = (await (await POST(new Request("https://blockid.au/x", { method: "POST" }))).json()) as { nonce: string };
    const b = (await (await POST(new Request("https://blockid.au/x", { method: "POST" }))).json()) as { nonce: string };
    expect(a.nonce).not.toBe(b.nonce);
  });
});
