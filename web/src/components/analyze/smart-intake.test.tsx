// Colocated tests for SmartIntake.
//
// The public surface is the pure `classifyInput` truth table — it drives
// the CTA label, the chip, and which downstream endpoint the parent
// fires. Interactive behaviour (drag/drop, debounced fetch) is exercised
// via Playwright E2E in web/tests/e2e/analyze/ per the plan.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SMART_INTAKE_MAX_ROWS, autoGrowHeight, classifyInput, SmartIntake, smartIntakeSeed } from "./smart-intake";

describe("classifyInput — truth table", () => {
  it("accepts direct images through the existing file flow", () => {
    const r = classifyInput({ file: { name: "financials.png", type: "image/png", size: 2048 } });
    expect(r.variant).toBe("deck");
    expect(r.chipLabel).toContain("OCR");
  });
  it("empty input is empty variant", () => {
    const r = classifyInput({ text: "", file: null });
    expect(r.variant).toBe("empty");
  });

  it("URL string is url variant", () => {
    const r = classifyInput({ text: "https://stripe.com/atlas", file: null });
    expect(r.variant).toBe("url");
    expect(r.ctaLabel).toMatch(/visit/i);
  });

  it("bare domain with no scheme still classifies as url", () => {
    const r = classifyInput({ text: "stripe.com", file: null });
    expect(r.variant).toBe("url");
  });

  // The floor is 8 tokens, not 40. A founder describing their business in one
  // sentence should be able to run it; the old 40-word bar left the CTA stuck
  // on "Keep typing…" for most genuine attempts.
  it("a bare fragment is still too thin to classify", () => {
    const r = classifyInput({ text: "fintech app", file: null });
    expect(r.variant).toBe("empty");
    expect(r.chipLabel).toMatch(/\d+ words/);
    expect(r.reason).toMatch(/tell us a little more/i);
  });

  it("shows no chip and an inviting CTA when the box is empty", () => {
    const r = classifyInput({ text: "", file: null });
    expect(r.variant).toBe("empty");
    expect(r.chipLabel).toBe("");
    expect(r.ctaLabel).toMatch(/paste a link, drop a deck, or type an idea/i);
  });

  it("one descriptive sentence is enough to classify as an idea", () => {
    const r = classifyInput({
      text: "We build an AI copilot that drafts letters of advice for Australian solicitors.",
      file: null,
    });
    expect(r.variant).toBe("idea");
    expect(r.ctaLabel).toMatch(/classify/i);
  });

  it("nudges for more detail on a short idea, but still lets it run", () => {
    const r = classifyInput({
      text: "An AI copilot for Australian solicitors that drafts advice letters.",
      file: null,
    });
    expect(r.variant).toBe("idea");
    expect(r.chipLabel).toMatch(/more detail sharpens it/i);
  });

  it("long text is idea variant without the nudge", () => {
    const long = Array.from({ length: 55 }, (_, i) => `word${i}`).join(" ");
    const r = classifyInput({ text: long, file: null });
    expect(r.variant).toBe("idea");
    expect(r.ctaLabel).toMatch(/classify/i);
    expect(r.chipLabel).not.toMatch(/more detail/i);
  });

  it("PDF file (mime) is deck variant regardless of text", () => {
    const r = classifyInput({
      text: "",
      file: { name: "deck.pdf", size: 1024 * 1024, type: "application/pdf" },
    });
    expect(r.variant).toBe("deck");
    expect(r.chipLabel).toMatch(/MB/);
    expect(r.ctaLabel).toMatch(/read my deck/i);
  });

  it("PDF file recognised by extension when mime is missing", () => {
    const r = classifyInput({
      text: "",
      file: { name: "deck.pdf", size: 2 * 1024 * 1024, type: "" },
    });
    expect(r.variant).toBe("deck");
  });

  it("PPTX file classifies as deck", () => {
    const r = classifyInput({
      text: "",
      file: {
        name: "pitch.pptx",
        size: 3 * 1024 * 1024,
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
    });
    expect(r.variant).toBe("deck");
  });

  it("DOCX file classifies as deck", () => {
    const r = classifyInput({
      text: "",
      file: {
        name: "one-pager.docx",
        size: 500_000,
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    });
    expect(r.variant).toBe("deck");
  });

  it("file wins over text when both present", () => {
    const long = Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ");
    const r = classifyInput({
      text: long,
      file: { name: "deck.pdf", size: 1024, type: "application/pdf" },
    });
    expect(r.variant).toBe("deck");
  });
});

describe("SmartIntake static render", () => {
  it("mounts with the label + upload affordance", () => {
    const out = renderToStaticMarkup(<SmartIntake />);
    expect(out).toContain("smart-intake");
    expect(out).toMatch(/upload/i);
  });
});

describe("SmartIntake pill shell", () => {
  const out = renderToStaticMarkup(<SmartIntake />);

  // The ring is AnimatedSearchFrame's padding band. If the child does not
  // carry the same radius the band shows a square shoulder outside a
  // rounded child — the exact defect the pill redesign fixed.
  it("frame and field agree on the corner radius", () => {
    expect(out).toContain("rounded-[1.75rem] sm:rounded-full");
    expect(out).toContain("rounded-[inherit]");
  });

  it("keeps the rotating ring wrapper", () => {
    expect(out).toContain("asf-wrap");
  });

  it("still exposes the file input and a labelled text input", () => {
    expect(out).toContain('id="smart-intake-file"');
    expect(out).toContain('for="smart-intake-input"');
  });
});

describe("empty-state CTA copy", () => {
  // The classifier still reports the long invitation — analyze-root and any
  // telemetry consumer depend on it. The *button* must not render it: inside
  // a pill it squeezed the input to a third of the bar at 1440.
  it("classifyInput keeps the long invitation", () => {
    expect(classifyInput({ text: "", file: null }).ctaLabel).toMatch(
      /paste a link, drop a deck, or type an idea/i,
    );
  });

  it("the rendered button says Analyse and the invitation moves below", () => {
    const out = renderToStaticMarkup(<SmartIntake />);
    expect(out).toContain(">Analyse<");
    expect(out).toContain("Drop a PDF, DOCX or PPTX here");
    expect(out).not.toMatch(/>Paste a link, drop a deck, or type an idea</);
  });
});

describe("SmartIntake busy (AF10)", () => {
  it("a submission in flight disables the CTA so it cannot fire twice", () => {
    const idle = renderToStaticMarkup(<SmartIntake />);
    const busy = renderToStaticMarkup(<SmartIntake busy />);
    const submitIdle = idle.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";
    const submitBusy = busy.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";
    expect(submitBusy).toContain("disabled");
    expect(submitBusy).toMatch(/ disabled=""/);
    // G42-E: idle and empty is announced as disabled, looks like the page's
    // primary action, and — once hydrated; server HTML is disabled — a press
    // focuses the box (`disabled` must not include the empty state).
    expect(submitIdle).toContain('aria-disabled="true"');
    expect(readFileSync(join(__dirname, "smart-intake.tsx"), "utf8")).toContain("disabled={!hydrated || busy}");
    expect(submitIdle).toContain("bg-action ");
    const filled = renderToStaticMarkup(<SmartIntake initialValue={{ text: "https://example.com.au", file: null }} />);
    expect(filled.match(/<button[^>]*type="submit"[^>]*>/)?.[0]).not.toContain("aria-disabled");
  });
});

describe("ER1 — deck walk is capped", () => {
  it("never holds the result back more than ~1.2 s, keeps the heartbeat for short decks", async () => {
    const { slideTickMs, DECK_WALK_MAX_MS } = await import("./deck-reader-panel");
    expect(slideTickMs(3)).toBe(320);
    expect(slideTickMs(20) * 20).toBeLessThanOrEqual(DECK_WALK_MAX_MS);
    expect(slideTickMs(200)).toBeGreaterThanOrEqual(40);
  });
});

describe("G37 UI review — the description box", () => {
  it("is a multi-line textarea (one row at rest), still labelled + test-id'd", () => {
    const out = renderToStaticMarkup(<SmartIntake />);
    expect(out).toMatch(/<textarea[^>]*id="smart-intake-input"/);
    expect(out).toMatch(/<textarea[^>]*rows="1"/);
    expect(out).toContain('data-testid="smart-intake-text"');
    expect(out).not.toMatch(/<input[^>]*id="smart-intake-input"/);
  });

  it("autoGrowHeight: one 44 px line, grows with the content, caps at SMART_INTAKE_MAX_ROWS then scrolls", () => {
    expect(autoGrowHeight(20)).toBe(44);
    expect(autoGrowHeight(120)).toBe(120);
    const cap = autoGrowHeight(10_000);
    expect(cap).toBe(SMART_INTAKE_MAX_ROWS * 24 + 20);
    expect(autoGrowHeight(cap + 1)).toBe(cap);
  });

  it("the classifier reason and the chip both count words (no 'tokens' on screen)", () => {
    const long = Array.from({ length: 102 }, (_, i) => `word${i}`).join(" ");
    const r = classifyInput({ text: long, file: null });
    expect(r.reason).toBe("Detected idea text (102 words)");
    expect(r.chipLabel).toBe("Idea · 102 words");
    expect(r.reason).not.toMatch(/tokens/);
  });

  it("back-to-edit: smartIntakeSeed restores the text / URL / file, and the box renders it", () => {
    const file = new File(["x"], "deck.pdf", { type: "application/pdf" });
    expect(smartIntakeSeed(null)).toEqual({ text: "", file: null });
    expect(smartIntakeSeed({ variant: "idea", text: "A typed description of the business." })).toEqual({ text: "A typed description of the business.", file: null });
    expect(smartIntakeSeed({ variant: "url", text: "https://x.au", url: "https://x.au" })).toEqual({ text: "https://x.au", file: null });
    expect(smartIntakeSeed({ variant: "deck", file })).toEqual({ text: "", file });
    const out = renderToStaticMarkup(<SmartIntake initialValue={{ text: "We sell compliance software to aged-care providers in Australia.", file: null }} autoFocus />);
    expect(out).toContain("We sell compliance software to aged-care providers in Australia.</textarea>");
    const withFile = renderToStaticMarkup(<SmartIntake initialValue={{ text: "", file }} />);
    expect(withFile).toContain("deck.pdf");
  });
});
