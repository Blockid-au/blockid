// useModalDialog — focus management for the review-before-pay dialog (G37 UI
// review P1) and every other aria-modal overlay. This workspace has no DOM
// test environment, so React's effects are run synchronously (mocked
// useEffect / useRef) against a tiny fake DOM: initial focus, the Tab trap,
// Escape → onClose, and focus returning to the opener on close.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cleanups: Array<() => void> = [];

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useRef: <T,>(v: T) => ({ current: v }),
    useEffect: (fn: () => void | (() => void)) => {
      const c = fn();
      if (typeof c === "function") cleanups.push(c);
    },
  };
});

import { useModalDialog } from "./useModalDialog";

type Listener = (e: { key: string; shiftKey: boolean; preventDefault: () => void; stopPropagation: () => void }) => void;

function setActive(el: FakeEl | null): void {
  activeElement = el;
}

class FakeEl {
  hidden = false;
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  listeners: Listener[] = [];
  constructor(public name: string, public focusable = true) {}
  focus() {
    setActive(this);
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  closest() {
    return null;
  }
  contains(n: unknown): boolean {
    return n === this || this.children.some((c) => c.contains(n));
  }
  querySelectorAll() {
    return this.children.filter((c) => c.focusable);
  }
  querySelector(sel: string) {
    return this.children.find((c) => `#${c.name}` === sel) ?? null;
  }
  addEventListener(_t: string, l: Listener) {
    this.listeners.push(l);
  }
  removeEventListener(_t: string, l: Listener) {
    this.listeners = this.listeners.filter((x) => x !== l);
  }
  key(key: string, shiftKey = false) {
    let prevented = false;
    for (const l of this.listeners) l({ key, shiftKey, preventDefault: () => (prevented = true), stopPropagation: () => {} });
    return prevented;
  }
}

let activeElement: FakeEl | null = null;
let opener: FakeEl;
let root: FakeEl;
let heading: FakeEl;
let email: FakeEl;
let pay: FakeEl;

beforeEach(() => {
  cleanups.length = 0;
  opener = new FakeEl("review-and-pay");
  heading = new FakeEl("guest-paid-checkout-title", false);
  email = new FakeEl("guest-paid-email");
  pay = new FakeEl("guest-paid-submit");
  root = new FakeEl("dialog", false);
  root.children = [heading, email, pay];
  activeElement = opener;
  vi.stubGlobal("document", {
    get activeElement() {
      return activeElement;
    },
    contains: (n: unknown) => n === opener || root.contains(n),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useModalDialog (G37 review dialog focus management)", () => {
  it("moves focus to the initialFocus target (the dialog heading) on open", () => {
    useModalDialog({ current: root as unknown as HTMLDivElement }, { onClose: () => {}, initialFocus: "#guest-paid-checkout-title" });
    expect(activeElement).toBe(heading);
    expect(root.getAttribute("tabindex")).toBe("-1");
  });

  it("traps Tab inside: Tab on the last control wraps to the first, Shift+Tab on the first wraps to the last", () => {
    useModalDialog({ current: root as unknown as HTMLDivElement }, { onClose: () => {} });
    expect(activeElement).toBe(email); // first tabbable without an initialFocus
    pay.focus();
    expect(root.key("Tab")).toBe(true);
    expect(activeElement).toBe(email);
    expect(root.key("Tab", true)).toBe(true);
    expect(activeElement).toBe(pay);
  });

  it("Escape calls onClose; closing returns focus to the opener", () => {
    const onClose = vi.fn();
    useModalDialog({ current: root as unknown as HTMLDivElement }, { onClose, initialFocus: "#guest-paid-checkout-title" });
    root.key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    for (const c of cleanups) c();
    expect(activeElement).toBe(opener);
    expect(root.listeners).toHaveLength(0);
  });

  it("does nothing while inactive (the dialog is closed)", () => {
    useModalDialog({ current: root as unknown as HTMLDivElement }, { active: false, onClose: () => {} });
    expect(activeElement).toBe(opener);
    expect(root.listeners).toHaveLength(0);
  });
});
