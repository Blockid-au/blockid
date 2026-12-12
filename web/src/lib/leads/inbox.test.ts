// G37 F2-1 — a contact-form tick is double opt-in: a `contact_form_pending`
// lead is never "express", so it never reaches the admin's express CSV —
// until the e-mail link flips it to `contact_form` with consent_at.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/email-sends", async (orig) => {
  const real = await orig<typeof import("@/lib/email-sends")>();
  return { ...real, commercialConsentFacts: async () => new Map() };
});

import { loadInbox, type InboxClient } from "./inbox";
import { expressConsentCsv } from "./model";

function client(leads: Array<Record<string, unknown>>): InboxClient {
  const result = (data: unknown) => {
    const q = {
      select: () => q,
      order: () => q,
      limit: () => q,
      in: () => q,
      then: (res: (v: { data: unknown; error: unknown }) => unknown) => Promise.resolve({ data, error: null }).then(res),
    };
    return q;
  };
  return { from: (t: string) => result(t === "leads" ? leads : []) as never };
}

const base = { source: "contact", created_at: "2026-12-12T00:00:00.000Z", status: "new", topic: "demo", interest: "demo" };

describe("loadInbox — F2-1 pending contact consent", () => {
  it("pending (column or payload) is 'none' with an awaiting note and stays off the express CSV", async () => {
    const { rows } = await loadInbox(
      client([
        { ...base, id: "1", email: "pending@acme.io", consent_at: null, consent_method: "contact_form_pending", payload: { consent: false, consent_requested: true, consent_version: "2026-12-12.v2", consent_method: "contact_form_pending" } },
        // Even a forged / stale consent_at or payload.consent=true does not make a pending row express.
        { ...base, id: "2", email: "forged@acme.io", consent_at: "2026-12-12T00:00:00.000Z", consent_method: "contact_form_pending", payload: { consent: true, consent_version: "2026-12-12.v2" } },
        { ...base, id: "3", email: "payloadonly@acme.io", payload: { consent: true, consent_version: "2026-12-12.v2", consent_method: "contact_form_pending" } },
        { ...base, id: "4", email: "confirmed@acme.io", consent_at: "2026-12-13T00:00:00.000Z", consent_method: "contact_form", payload: { consent: true, consent_version: "2026-12-12.v2", consent_method: "contact_form" } },
      ]),
    );
    const by = new Map(rows.map((r) => [r.email, r]));
    for (const e of ["pending@acme.io", "forged@acme.io", "payloadonly@acme.io"]) {
      expect(by.get(e)?.consent).toBe("none");
      expect(by.get(e)?.consentDetail).toBe("requested — awaiting e-mail confirmation");
    }
    expect(by.get("confirmed@acme.io")?.consent).toBe("express");
    const csv = expressConsentCsv(rows);
    expect(csv).toContain("confirmed@acme.io");
    expect(csv).not.toContain("pending@acme.io");
    expect(csv).not.toContain("forged@acme.io");
    expect(csv).not.toContain("payloadonly@acme.io");
  });
});
