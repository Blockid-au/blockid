// Colocated test for /admin/leads (G37 D36): page gate (anon → login,
// non-admin → /admin), the client inbox renders one h1, filters with labels,
// a row per lead with the consent class, editors only on editable `leads`
// rows, a Reply mailto, the express-consent export link, test rows hidden by
// default, the 0480-pending banner, and stays on the light template.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { darkSurfaceOffences } from "@/design/light-markup";
import { renderToReadableStream } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/leads",
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  permanentRedirect: (url: string) => {
    throw new Error(`PERMANENT:${url}`);
  },
}));
const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), loadInbox: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => mocks.getCurrentUser(), ADMIN_EMAIL: "admin@blockid.au" }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => null }));
vi.mock("@/lib/leads/inbox", () => ({ loadInbox: (...a: unknown[]) => mocks.loadInbox(...a) }));
vi.mock("server-only", () => ({}));

import type { InboxRow } from "@/lib/leads/model";
import { LeadsInboxClient } from "./leads-inbox-client";
import AdminLeadsPage from "./page";
import AdminSalesRedirect from "../sales/page";

async function html(el: React.ReactElement): Promise<string> {
  const stream = await renderToReadableStream(el);
  await stream.allReady;
  return new Response(stream).text();
}

function row(over: Partial<InboxRow>): InboxRow {
  return {
    key: "leads:1", table: "leads", id: "1", email: "jo@acme.io", name: "Jo", source: "contact", topic: "demo",
    interest: "demo", message: "Can we see a demo?", status: "new", notes: null, followUpAt: null,
    createdAt: "2026-12-12T03:00:00.000Z", consent: "express", consentDetail: "contact_form · 2026-12-12.v2",
    isTest: false, editable: true, ...over,
  };
}

const ROWS: InboxRow[] = [
  row({}),
  row({ key: "tbr_leads:7", table: "tbr_leads", id: "7", email: "ivy@fund.vc", name: "Ivy", source: "tbr_lead", interest: null, status: null, consent: "none", consentDetail: null, editable: false }),
  row({ key: "leads:9", id: "9", email: "qa-live-x@blockid.au", source: "qa", isTest: true }),
];
const ADMIN = { email: "admin@blockid.au", displayName: "Admin" };

beforeEach(() => {
  mocks.getCurrentUser.mockReset();
  mocks.loadInbox.mockReset().mockResolvedValue({ rows: ROWS, migrationPending: false, warnings: [] });
});

describe("<LeadsInboxClient>", () => {
  it("one h1, labelled filters, consent badges, editor only on editable leads, Reply + export, test rows hidden", async () => {
    const out = await html(<LeadsInboxClient user={ADMIN} initialRows={ROWS} migrationPending={false} warnings={[]} />);
    expect(darkSurfaceOffences(out), "G26 light template").toEqual([]);
    expect(out.match(/<h1\b/g)).toHaveLength(1);
    for (const id of ["leads-filter-interest", "leads-filter-status", "leads-filter-source"]) {
      expect(out).toContain(`for="${id}"`);
    }
    expect(out.match(/data-testid="lead-row"/g)).toHaveLength(2);
    expect(out).not.toContain("qa-live-x@blockid.au");
    expect(out.match(/data-testid="lead-editor"/g)).toHaveLength(1);
    expect(out).toContain("Consent: <!-- -->Express");
    expect(out).toContain("Consent: <!-- -->None");
    expect(out).toContain('href="mailto:jo@acme.io?subject=');
    expect(out).toContain('href="/api/admin/leads/export"');
    expect(out).toContain("Investor interest on a shared report");
    expect(out).toContain("Show test / QA rows (<!-- -->1<!-- -->)");
  });

  it("0480 pending → banner, and leads rows read-only", async () => {
    const pending = ROWS.map((r) => ({ ...r, editable: false }));
    const out = await html(<LeadsInboxClient user={ADMIN} initialRows={pending} migrationPending warnings={[]} />);
    expect(out).toContain("Migration 0480 is not applied yet");
    expect(out).not.toContain('data-testid="lead-editor"');
  });
});

describe("AdminLeadsPage gate", () => {
  it("anon → login with next, non-admin → /admin, admin → inbox", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    await expect(AdminLeadsPage()).rejects.toThrow("REDIRECT:/auth/login?next=/admin/leads");
    mocks.getCurrentUser.mockResolvedValue({ email: "x@acme.io", role: "user" });
    await expect(AdminLeadsPage()).rejects.toThrow("REDIRECT:/admin");
    expect(mocks.loadInbox).not.toHaveBeenCalled();
    mocks.getCurrentUser.mockResolvedValue({ email: "admin@blockid.au", role: "admin", displayName: "A" });
    const out = await html(await AdminLeadsPage());
    expect(out).toContain("Leads inbox");
  });

  it("/admin/sales permanently redirects to /admin/leads", () => {
    expect(() => AdminSalesRedirect()).toThrow("PERMANENT:/admin/leads");
  });
});
