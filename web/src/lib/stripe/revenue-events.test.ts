import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PaygFakeDb } from "@/lib/pricing/payg-fake-db.fixture";
import { insertRevenueEvent, insertRevenueOncePerSession } from "./revenue-events";

const sale = (over: { stripeEventId?: string; session_id?: string } = {}) => ({
  userId: null,
  planId: null,
  stripeEventId: over.stripeEventId ?? "evt_1",
  grossCents: 999,
  currency: "aud",
  kind: "report_full",
  detail: { session_id: over.session_id ?? "cs_1" },
});
const db = (opts = {}) => new PaygFakeDb({ revenue_events: [] }, { unique: { revenue_events: [["stripe_event_id"]] }, ...opts });

describe("revenue_events writer", () => {
  it("splits GST out of the gross and upper-cases the currency", async () => {
    const d = db();
    expect(await insertRevenueEvent(d as never, sale())).toBe(true);
    const row = d.rows("revenue_events")[0]!;
    expect(row).toMatchObject({ gross_aud_cents: 999, currency: "AUD", kind: "report_full" });
    expect(Number(row.gst_aud_cents) + Number(row.net_aud_cents)).toBe(999);
  });

  it("books one sale per Checkout session across different events; another session still books", async () => {
    const d = db();
    expect(await insertRevenueOncePerSession(d as never, sale())).toBe(true);
    expect(await insertRevenueOncePerSession(d as never, sale({ stripeEventId: "evt_2" }))).toBe(false);
    expect(await insertRevenueOncePerSession(d as never, sale({ stripeEventId: "evt_3", session_id: "cs_2" }))).toBe(true);
    expect(d.rows("revenue_events")).toHaveLength(2);
  });

  it("a failed insert returns false and never throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await insertRevenueEvent(db({ failing: ["revenue_events"] }) as never, sale())).toBe(false);
    spy.mockRestore();
  });
});
