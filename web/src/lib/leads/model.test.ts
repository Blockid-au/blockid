// G37 D36 — leads follow-up model: status / interest sets mirror the 0480
// CHECKs, topic ↔ interest mapping, QA/test detection, filters, the
// express-consent-only CSV (formula-injection safe), and the Reply mailto.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  LEAD_INTERESTS,
  LEAD_STATUSES,
  expressConsentCsv,
  filterInbox,
  interestFromTopic,
  isTestLead,
  normaliseStatus,
  replyMailto,
  topicForInterest,
  type InboxRow,
} from "./model";

const MIGRATION = readFileSync(
  path.resolve(__dirname, "../../../supabase/pending-authority/0480_g37_leads_followup.sql"),
  "utf8",
);

function row(over: Partial<InboxRow> = {}): InboxRow {
  return {
    key: "leads:1",
    table: "leads",
    id: "1",
    email: "jo@acme.io",
    name: "Jo",
    source: "contact",
    topic: "demo",
    interest: "demo",
    message: "hi",
    status: "new",
    notes: null,
    followUpAt: null,
    createdAt: "2026-12-12T00:00:00.000Z",
    consent: "express",
    consentDetail: "contact_form · 2026-12-12.v2",
    isTest: false,
    editable: true,
    ...over,
  };
}

describe("status + interest sets", () => {
  it("mirror the CHECK constraints in 0480", () => {
    expect(MIGRATION).toContain(`CHECK (status IN (${LEAD_STATUSES.map((s) => `'${s}'`).join(",")}))`);
    expect(MIGRATION).toContain(`interest IN (${LEAD_INTERESTS.map((s) => `'${s}'`).join(",")})`);
  });

  it("normaliseStatus accepts only the closed set", () => {
    expect(normaliseStatus(" Demo_Booked ")).toBe("demo_booked");
    expect(normaliseStatus("converted")).toBeNull();
    expect(normaliseStatus(3)).toBeNull();
  });
});

describe("0480 migration hygiene", () => {
  it("is additive + idempotent, service-role only, with the (status, created_at) index", () => {
    expect(MIGRATION).not.toMatch(/\bDROP (TABLE|COLUMN)\b/);
    for (const c of ["status", "notes", "topic", "interest", "name", "follow_up_at", "consent_at", "consent_method", "updated_at"]) {
      expect(MIGRATION).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS ${c}\\b`));
    }
    expect(MIGRATION).toMatch(/status\s+text NOT NULL DEFAULT 'new'/);
    expect(MIGRATION).toMatch(/CREATE INDEX IF NOT EXISTS leads_status_created_idx ON public\.leads \(status, created_at DESC\)/);
    expect(MIGRATION).toMatch(/REVOKE ALL ON public\.leads FROM anon, authenticated/);
    expect(MIGRATION).toMatch(/NOTIFY pgrst, 'reload schema'/);
    // Constraints are re-created by name, so a re-run is clean.
    expect(MIGRATION.match(/DROP CONSTRAINT IF EXISTS/g)?.length).toBe(3);
  });
});

describe("topic ↔ interest", () => {
  it("interestFromTopic", () => {
    expect(interestFromTopic("demo")).toBe("demo");
    expect(interestFromTopic("pilot")).toBe("demo");
    expect(interestFromTopic("sales")).toBe("report");
    expect(interestFromTopic("partnership")).toBe("partnership");
    expect(interestFromTopic("press")).toBe("content");
    expect(interestFromTopic("legal")).toBe("other");
    expect(interestFromTopic(null)).toBe("other");
  });

  it("topicForInterest keeps URL-only topics for 'other'", () => {
    expect(topicForInterest("demo", "legal")).toBe("demo");
    expect(topicForInterest("other", "legal")).toBe("legal");
    expect(topicForInterest("other", "demo")).toBe("general");
    expect(topicForInterest("content", "press")).toBe("press");
    expect(topicForInterest("report", "general")).toBe("sales");
  });
});

describe("isTestLead", () => {
  it.each([
    [{ source: "qa", email: "a@acme.io" }, true],
    [{ source: "test", email: "a@acme.io" }, true],
    [{ source: "api-test", email: "a@acme.io" }, true],
    [{ source: "contact", email: "qa-live-x@blockid.au" }, true],
    [{ source: "contact", email: "someone@example.com" }, true],
    [{ source: "' OR 1=1 --", email: "a@acme.io" }, true],
    [{ source: "contact", email: "jo@acme.io" }, false],
    [{ source: "contact", email: "contest@acme.io" }, false],
    [{ source: "founding50", email: "testa.rossa@acme.io" }, false],
  ])("%o → %s", (r, expected) => {
    expect(isTestLead(r)).toBe(expected);
  });
});

describe("filterInbox", () => {
  const rows = [row(), row({ key: "leads:2", isTest: true }), row({ key: "tbr_leads:3", table: "tbr_leads", interest: "other", status: null, source: "tbr" })];
  it("hides test rows by default", () => {
    expect(filterInbox(rows, {}).map((r) => r.key)).toEqual(["leads:1", "tbr_leads:3"]);
    expect(filterInbox(rows, { hideTest: false })).toHaveLength(3);
  });
  it("filters by interest, status, source", () => {
    expect(filterInbox(rows, { interest: "demo" }).map((r) => r.key)).toEqual(["leads:1"]);
    expect(filterInbox(rows, { status: "new" }).map((r) => r.key)).toEqual(["leads:1"]);
    expect(filterInbox(rows, { source: "tbr" }).map((r) => r.key)).toEqual(["tbr_leads:3"]);
  });
});

describe("expressConsentCsv", () => {
  it("exports express consent only — never assumed, none, or test rows — one line per address", () => {
    const csv = expressConsentCsv([
      row({ email: "Express@Acme.io" }),
      row({ key: "leads:dup", email: "express@acme.io", createdAt: "2026-01-01T00:00:00.000Z" }),
      row({ key: "leads:a", email: "assumed@acme.io", consent: "assumed" }),
      row({ key: "leads:n", email: "none@acme.io", consent: "none" }),
      row({ key: "leads:t", email: "qa@acme.io", isTest: true }),
    ]);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("email,name,interest,topic,source,consent,consent_detail,created_at");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^express@acme\.io,Jo,demo,demo,contact,express,/);
    expect(csv).not.toContain("assumed@");
    expect(csv).not.toContain("none@");
  });

  it("neutralises spreadsheet formulas and quotes commas", () => {
    const csv = expressConsentCsv([row({ name: "=HYPERLINK(\"x\")", topic: "a,b" })]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a,b"');
  });
});

describe("replyMailto", () => {
  it("prefills subject + greeting + quoted message", () => {
    const href = replyMailto(row({ name: "Jo Smith", message: "Can we talk?" }));
    expect(href.startsWith("mailto:jo@acme.io?subject=")).toBe(true);
    const params = new URLSearchParams(href.split("?")[1]);
    expect(params.get("subject")).toBe("Re: your BlockID demo request");
    expect(params.get("body")).toContain("Hi Jo,");
    expect(params.get("body")).toContain("> Can we talk?");
  });
});
