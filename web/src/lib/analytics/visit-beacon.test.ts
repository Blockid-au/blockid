import { afterEach, describe, expect, it, vi } from "vitest";
import { VISIT_ENDPOINT, VisitTracker, intakeKindOf, refHostOf, reportIntake, sendVisit } from "./visit-beacon";

function rig() {
  const s = { t: 0, visible: true, pct: 40, sent: [] as Record<string, unknown>[] };
  const tracker = new VisitTracker({ now: () => s.t, visible: () => s.visible, scrollPct: () => s.pct, send: (b) => s.sent.push(b) });
  return { s, tracker, engaged: () => s.sent.filter((b) => b.k === "engaged") };
}

describe("VisitTracker", () => {
  it("counts visible time only; the rows of one page add up", () => {
    const { s, tracker, engaged } = rig();
    tracker.view("/pricing", { r: "google.com" });
    expect(s.sent[0]).toEqual({ k: "view", p: "/pricing", r: "google.com" });
    s.t = 10_000;
    s.visible = false;
    tracker.visibility();
    s.t = 100_000; // hidden: does not count
    s.visible = true;
    tracker.visibility();
    s.t = 105_000;
    s.pct = 90;
    tracker.scrolled();
    tracker.flush();
    expect(engaged()).toEqual([
      { k: "engaged", p: "/pricing", s: 10, d: 40 },
      { k: "engaged", p: "/pricing", s: 5, d: 90 },
    ]);
    tracker.flush(); // pagehide after visibilitychange: nothing twice
    expect(engaged()).toHaveLength(2);
  });

  it("a client-side navigation closes the old page without measuring the new one", () => {
    const { s, tracker, engaged } = rig();
    tracker.view("/a");
    s.t = 3_000;
    tracker.scrolled();
    s.pct = 100; // the new page's DOM is already in place
    tracker.view("/b");
    expect(engaged()).toEqual([{ k: "engaged", p: "/a", s: 3, d: 40 }]);
    expect(s.sent.at(-1)).toEqual({ k: "view", p: "/b" });
  });

  it("ignores the loading skeleton's height, and stops at 30 minutes a page", () => {
    const { s, tracker, engaged } = rig();
    s.pct = 100;
    tracker.view("/a");
    s.t = 500;
    tracker.scrolled();
    s.t = 2_000;
    s.pct = 20;
    tracker.scrolled();
    s.t = 5 * 3_600_000;
    tracker.flush();
    expect(engaged()).toEqual([{ k: "engaged", p: "/a", s: 1_800, d: 20 }]);
  });

  it("a page opened in a background tab has a view but no time", () => {
    const { s, tracker, engaged } = rig();
    s.visible = false;
    tracker.view("/a");
    s.t = 60_000;
    tracker.flush();
    expect(engaged()).toEqual([]);
  });
});

describe("sending", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses sendBeacon, falls back to fetch, and never throws", () => {
    const sendBeacon = vi.fn(() => true);
    const fetchMock = vi.fn(async () => new Response(null));
    vi.stubGlobal("navigator", { sendBeacon, webdriver: true });
    vi.stubGlobal("fetch", fetchMock);
    sendVisit({ k: "view", p: "/" });
    expect(sendBeacon).toHaveBeenCalledWith(VISIT_ENDPOINT, JSON.stringify({ k: "view", p: "/", w: 1 }));
    expect(fetchMock).not.toHaveBeenCalled();
    sendBeacon.mockReturnValue(false);
    sendVisit({ k: "view", p: "/" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.stubGlobal("navigator", { sendBeacon: () => { throw new Error("blocked"); } });
    expect(() => sendVisit({ k: "view", p: "/" })).not.toThrow();
  });

  it("an intake report names the kind, never the input", () => {
    const sendBeacon = vi.fn((..._a: unknown[]) => true);
    vi.stubGlobal("navigator", { sendBeacon });
    const sub = { text: "my secret idea" };
    reportIntake({ surface: "home_hero", kind: intakeKindOf(sub), outcome: "started" });
    expect(JSON.parse(sendBeacon.mock.calls[0]![1] as string)).toEqual({ k: "intake", surface: "home_hero", kind: "text", outcome: "started" });
  });

  it("kinds and referrer host", () => {
    expect(intakeKindOf({ file: {} })).toBe("deck");
    expect(intakeKindOf({ text: "acme.com.au/about" })).toBe("website");
    expect(intakeKindOf({ url: "https://a.co", text: "" })).toBe("website");
    expect(intakeKindOf({ text: "a robot for acme.com" })).toBe("text");
    expect(intakeKindOf({})).toBe("unknown");
    expect(refHostOf("https://news.example.com/private?q=1")).toBe("news.example.com");
    expect(refHostOf("")).toBeNull();
  });
});
