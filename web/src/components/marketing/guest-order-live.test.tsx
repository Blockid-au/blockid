// G37 F1-3 — the success page takes order + session_id out of the address
// bar after reading them, and a reload resumes from sessionStorage.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  GUEST_ORDER_STASH_KEY,
  GuestOrderLive,
  adoptGuestOrder,
  cleanSuccessUrl,
  readGuestOrderStash,
  type GuestOrderWindow,
} from "./guest-order-live";

const REF = { order: "1b2c3d4e-0000-4000-8000-000000000001", session: "cs_live_abcdefghijkl" };
const URL_WITH = `https://blockid.au/one-click-report/success?order=${REF.order}&session_id=${REF.session}`;

function fakeWindow(href: string, stash: Record<string, string> = {}) {
  const store = new Map(Object.entries(stash));
  const replaceState = vi.fn();
  const w: GuestOrderWindow = {
    location: { href },
    history: { replaceState },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
  };
  return { w, store, replaceState };
}

describe("adoptGuestOrder", () => {
  it("fresh redirect: stashes the pair and replaceStates to the bare path", () => {
    const { w, store, replaceState } = fakeWindow(URL_WITH);
    expect(adoptGuestOrder(REF, w)).toEqual(REF);
    expect(JSON.parse(store.get(GUEST_ORDER_STASH_KEY)!)).toEqual(REF);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/one-click-report/success");
  });

  it("keeps unrelated params (utm_*) and the hash", () => {
    const { w, replaceState } = fakeWindow(`${URL_WITH}&utm_source=stripe#top`);
    adoptGuestOrder(REF, w);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/one-click-report/success?utm_source=stripe#top");
  });

  it("reload (clean URL): resumes from sessionStorage, no history write", () => {
    const { w, replaceState } = fakeWindow("https://blockid.au/one-click-report/success", { [GUEST_ORDER_STASH_KEY]: JSON.stringify(REF) });
    expect(adoptGuestOrder(null, w)).toEqual(REF);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("no params and no stash → nothing to show", () => {
    const { w } = fakeWindow("https://blockid.au/one-click-report/success");
    expect(adoptGuestOrder(null, w)).toBeNull();
  });

  it("a storage that throws never breaks the live view", () => {
    const { w, replaceState } = fakeWindow(URL_WITH);
    w.sessionStorage = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(adoptGuestOrder(REF, w)).toEqual(REF);
    expect(replaceState).toHaveBeenCalled();
    expect(adoptGuestOrder(null, w)).toBeNull();
  });
});

describe("readGuestOrderStash", () => {
  it("refuses a tampered / malformed stash", () => {
    const get = (v: string) => ({ getItem: () => v });
    expect(readGuestOrderStash(get("not json"))).toBeNull();
    expect(readGuestOrderStash(get(JSON.stringify({ order: "../x", session: REF.session })))).toBeNull();
    expect(readGuestOrderStash(get(JSON.stringify({ order: REF.order, session: "cs_evil" })))).toBeNull();
    expect(readGuestOrderStash(null)).toBeNull();
  });
});

describe("cleanSuccessUrl", () => {
  it("drops order + session_id only", () => {
    expect(cleanSuccessUrl(URL_WITH)).toBe("/one-click-report/success");
  });
});

describe("GuestOrderLive (server render)", () => {
  it("with the pair it renders the live progress island; without, nothing until mount", () => {
    expect(renderToStaticMarkup(<GuestOrderLive initial={REF} />)).toContain('data-testid="guest-order-progress"');
    expect(renderToStaticMarkup(<GuestOrderLive initial={null} />)).toBe("");
  });
});
