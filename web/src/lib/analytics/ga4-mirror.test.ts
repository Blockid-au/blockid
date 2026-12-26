import { describe, expect, it } from "vitest";
import { GA4_SERVER_CLIENT_ID, buildGa4Payloads, ga4EventName, shouldMirrorToGa4, type Ga4MirrorEvent } from "./ga4-mirror";

const ev = (over: Partial<Ga4MirrorEvent> = {}): Ga4MirrorEvent => ({
  event_id: "e-1",
  event_name: "subscription_created",
  user_id: "u-1",
  session_id: "s-1",
  params: {},
  consent_granted: true,
  source: "server",
  ...over,
});

describe("GA4 mirror rules (G42-C)", () => {
  it("never sends QA, internal or bot rows", () => {
    expect(shouldMirrorToGa4(ev())).toBe(true);
    for (const params of [{ qa: true }, { traffic: "internal" }, { traffic: "bot" }]) expect(shouldMirrorToGa4(ev({ params }))).toBe(false);
  });

  it("browser rows (client, web) need consent; server rows do not", () => {
    for (const source of ["client", "web"]) {
      expect(shouldMirrorToGa4(ev({ source, consent_granted: false })), source).toBe(false);
      expect(shouldMirrorToGa4(ev({ source, consent_granted: true })), source).toBe(true);
    }
    expect(shouldMirrorToGa4(ev({ source: "webhook:stripe", consent_granted: false }))).toBe(true);
  });

  it("does not repeat an event the browser tag sends", () => {
    expect(shouldMirrorToGa4(ev({ event_name: "dossier_view" }))).toBe(false);
  });

  it("server rows share one client id and carry no identity", () => {
    const out = buildGa4Payloads([
      ev({ params: { plan: "growth", user_id: "u-1", project_id: "p-1" } }),
      ev({ event_id: "e-2", user_id: "u-2", session_id: "cs_test_1", source: "webhook:stripe", params: { sku: "report_full", order_id: "o-1", session_id: "cs_test_1" } }),
    ]);
    expect(out).toEqual([
      {
        client_id: GA4_SERVER_CLIENT_ID,
        events: [
          { name: "subscription_created", params: { plan: "growth", engagement_time_msec: 1 } },
          { name: "subscription_created", params: { sku: "report_full", engagement_time_msec: 1 } },
        ],
      },
    ]);
  });

  it("splits at the 25-event Measurement Protocol cap", () => {
    const out = buildGa4Payloads(Array.from({ length: 30 }, (_, i) => ev({ event_id: `e-${i}` })));
    expect(out.map((p) => p.events.length)).toEqual([25, 5]);
  });

  it("makes every name valid for GA4", () => {
    expect(ga4EventName("esic_gate.warn_missing")).toBe("esic_gate_warn_missing");
    expect(ga4EventName("x".repeat(60))).toHaveLength(40);
  });
});
