import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  guestDescriptionFor,
  guestInputTypeFor,
  guestInputTypeForSubmission,
  guestPaidCopy,
  guestUrlFor,
  shouldAutoRun,
} from "./analyze-root";
import { PAYG_OFF_VIEW, PAYG_ON_VIEW } from "@/lib/pricing/payg-copy";
import type { IntakeResult } from "@/lib/intake/analyze-input";

const deckIntake = { inputKind: "pitch_deck" } as IntakeResult;
const siteIntake = { inputKind: "website", rawText: "https://a.io" } as IntakeResult;
const ideaIntake = { inputKind: "idea_text" } as IntakeResult;

describe("guestPaidCopy (G35 P5 payg switch, copy only)", () => {
  it("flag OFF: today's legacy one-off wording, byte-identical, whatever the tier param", () => {
    for (const tier of ["full", "snapshot"] as const) {
      const c = guestPaidCopy(PAYG_OFF_VIEW, tier);
      expect(c.banner).toBe("Paid report · A$3 inc. GST · emailed as a PDF");
      expect(c.cta).toBe("Continue — A$3 report");
      expect(c.title).toBe("Your A$3 report");
      expect(c.oneOff).toBe("One-off A$3 inc. GST");
      expect(c.checkoutPrice).toBe("A$3");
      expect(c.tierName).toBeUndefined();
      expect(c.quoteLabel).toBeNull();
    }
  });

  it("flag ON (G37 D33): the Full Business Report only — a stale ?payg=snapshot link reads as Full", () => {
    const full = guestPaidCopy(PAYG_ON_VIEW);
    expect(PAYG_ON_VIEW.full).toBe("A$9.99");
    expect(full.cta).toBe(`Continue — Full Business Report ${PAYG_ON_VIEW.full}`);
    expect(full.title).toBe(`Your Full Business Report — ${PAYG_ON_VIEW.full}`);
    expect(full.banner).toBe(`Full Business Report · ${PAYG_ON_VIEW.full} inc. GST · e-mailed as a PDF`);
    expect(full.quoteLabel).toBe(`Full Business Report ${PAYG_ON_VIEW.full} inc. GST`);
    expect(full.tierName).toBe("Full Business Report");
    expect(full.tier).toBe("full");
    expect(guestPaidCopy(PAYG_ON_VIEW, "snapshot")).toEqual(full);
    for (const v of Object.values(full)) if (typeof v === "string") expect(v).not.toMatch(/A\$3(?!\d)|Snapshot/);
  });
});

describe("shouldAutoRun", () => {
  it("runs straight away for an anonymous free visitor", () => {
    // True on EVERY path, not just the hero handoff. For an anonymous caller
    // the confirm modal renders a sign-in link in place of the run button, so
    // routing run 1 through it would wall the one run that must never be
    // walled.
    expect(shouldAutoRun({ tier: "free", authenticated: false })).toBe(true);
  });

  it("never skips confirmation on the paid tier", () => {
    expect(shouldAutoRun({ tier: "paid", authenticated: false })).toBe(false);
    expect(shouldAutoRun({ tier: "paid", authenticated: true })).toBe(false);
  });

  it("never skips confirmation for a signed-in user (credits can be spent)", () => {
    expect(shouldAutoRun({ tier: "free", authenticated: true })).toBe(false);
  });

  it("does not auto-run when the session state is unknown", () => {
    expect(shouldAutoRun({ tier: "free" })).toBe(false);
  });

  // Returning from the signup gate. The run was promised free BEFORE the
  // account existed, so a credit confirmation here would be a bait and
  // switch — and a brand-new account has no credits to clear it with, so the
  // CTA would be disabled and the promise simply broken.
  it("runs straight away for someone returning from the signup gate", () => {
    expect(
      shouldAutoRun({ tier: "free", authenticated: true, resumedFromSignup: true }),
    ).toBe(true);
  });

  it("still never skips the paid confirmation, even resuming from signup", () => {
    expect(
      shouldAutoRun({ tier: "paid", authenticated: true, resumedFromSignup: true }),
    ).toBe(false);
  });
});

describe("guestInputTypeFor", () => {
  it("sells a deck upload as pitch_file", () => {
    const file = new File(["d"], "d.pdf", { type: "application/pdf" });
    expect(guestInputTypeFor(deckIntake, { variant: "deck", file })).toBe(
      "pitch_file",
    );
  });

  it("sells a site as website_url", () => {
    expect(
      guestInputTypeFor(siteIntake, {
        variant: "url",
        url: "https://a.io",
      }),
    ).toBe("website_url");
  });

  it("has no guest SKU for a typed idea with the flag OFF", () => {
    expect(guestInputTypeFor(ideaIntake, { variant: "idea", text: "x" })).toBeNull();
  });

  it("G37: sells a typed idea as description when payg is on (never a bare URL)", () => {
    const idea = { variant: "idea", text: "Marketplace for regional tradies to quote jobs online." } as const;
    expect(guestInputTypeFor(ideaIntake, idea, { payg: true })).toBe("description");
    expect(guestInputTypeForSubmission(idea, { payg: true })).toBe("description");
    expect(guestInputTypeForSubmission(idea)).toBeNull();
    expect(guestInputTypeForSubmission({ variant: "url", text: "https://a.io" } as never, { payg: true })).toBe("website_url");
    expect(guestDescriptionFor(null, { variant: "idea", text: "  An idea  " } as never)).toBe("An idea");
    expect(guestDescriptionFor(null, { variant: "url", text: "https://a.io" } as never)).toBe("");
  });

  it("returns null without an intake", () => {
    expect(guestInputTypeFor(null, { variant: "idea", text: "x" })).toBeNull();
  });
});

describe("guestUrlFor", () => {
  it("accepts an https url", () => {
    expect(guestUrlFor(siteIntake, { variant: "url", url: "https://a.io" })).toBe(
      "https://a.io",
    );
  });

  it("rejects a non-http scheme", () => {
    expect(
      guestUrlFor(siteIntake, { variant: "url", url: "javascript:alert(1)" }),
    ).toBe("");
  });

  it("rejects free text", () => {
    expect(guestUrlFor(ideaIntake, { variant: "idea", text: "not a url" })).toBe("");
  });
});

// 26/09 — the upload card starts from what the visitor handed over, nothing invented.
describe("initialIntakeProgress", () => {
  it("a file: its name and size, nothing uploaded yet", async () => {
    const { initialIntakeProgress } = await import("./analyze-root");
    const file = new File(["0123456789"], "deck.pdf", { type: "application/pdf" });
    expect(initialIntakeProgress(file, 5)).toEqual({ hasFile: true, source: "file", filename: "deck.pdf", loaded: 0, total: 10, uploaded: false, startedAt: 5, uploadedAt: null, at: 5 });
  });

  it("typed text or a URL: no upload row", async () => {
    const { initialIntakeProgress } = await import("./analyze-root");
    expect(initialIntakeProgress(null, 7)).toMatchObject({ hasFile: false, source: "text", filename: null, total: 0 });
    // 27/09 review: a website submission is read, not uploaded.
    expect(initialIntakeProgress(null, 7, "url")).toMatchObject({ hasFile: false, source: "website" });
    expect(initialIntakeProgress(null, 7, "idea")).toMatchObject({ source: "text" });
  });
});

// G37 UI review P1 — AnalyzeRoot's state machine cannot mount here (no DOM
// environment), so the two wiring fixes are pinned at the source: the
// e-mail is set BEFORE the allowance-used early return, and every "edit"
// affordance goes back to the input box keeping what was typed.
describe("G37 UI review — e-mail carry-over and back-to-edit wiring", () => {
  const src = readFileSync(resolve(__dirname, "analyze-root.tsx"), "utf8");

  it("the guest's address is stored before the pay-phase early return (it reaches the review dialog)", () => {
    const branch = src.slice(src.indexOf("if (data.ok === false && data.reason === FREE_REPORT_ALLOWANCE_USED) {"));
    const ret = branch.indexOf('setPhase("pay");');
    const set = branch.indexOf("setReportEmail(guest.email);");
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(ret);
  });

  it("'Add more detail' / 'Change what I entered' keep the input (handleBackToEdit); only 'Analyse another' resets", () => {
    expect(src).not.toMatch(/onEdit=\{handleReset\}/);
    expect((src.match(/onEdit=\{handleBackToEdit\}/g) ?? []).length).toBe(3);
    expect(src).toContain("handleBackToEdit();");
    const fn = src.slice(src.indexOf("function handleBackToEdit()"), src.indexOf("function handleReset()"));
    expect(fn).toContain("setEditSeed({ submission: keep");
    expect(src).toContain("initialValue={editSeed ? smartIntakeSeed(editSeed.submission) : undefined}");
    expect(src).toContain("autoFocus={Boolean(editSeed)}");
  });

  it("one marketing box per flow: the e-mail step hides its box when payg is on (the dialog's 'Keep me posted' is the one)", () => {
    expect(src).toContain("showMarketingConsent={!payg.enabled}");
  });
});
