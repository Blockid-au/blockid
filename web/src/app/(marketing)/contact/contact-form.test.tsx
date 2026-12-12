// G37 D36 — contact / demo form markup contract (static render — no jsdom in
// this repo): interest select defaulted from ?topic=, UNTICKED consent box
// labelled with the v2 wording, labelled fields, honeypot. The interest →
// routing-topic mapping is pinned in lib/leads/model.test.ts; the API side
// (consent recorded, one confirmation) in app/api/lead/route.test.ts.

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const nav = vi.hoisted(() => ({ qs: "topic=demo" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.qs) }));

import { ContactForm } from "./contact-form";
import { FOLLOW_UP_CONSENT_LABEL } from "@/lib/email/marketing-consent-copy";

function html(qs: string): string {
  nav.qs = qs;
  return renderToStaticMarkup(<ContactForm />);
}

function selected(out: string): string | null {
  return /<option value="([a-z]+)" selected="">/.exec(out)?.[1] ?? null;
}

describe("ContactForm (G37 D36)", () => {
  it("?topic=demo pre-selects the demo interest", () => {
    expect(selected(html("topic=demo"))).toBe("demo");
  });

  it("?topic=sales → reports, ?topic=partnership → partnership, unknown → other", () => {
    expect(selected(html("topic=sales"))).toBe("report");
    expect(selected(html("topic=partnership"))).toBe("partnership");
    expect(selected(html("topic=zzz"))).toBe("other");
  });

  it("consent box is unticked, separate, and labelled with the exact v2 wording", () => {
    const out = html("topic=demo");
    const box = /<input[^>]*id="contact-consent"[^>]*>/.exec(out)?.[0] ?? "";
    expect(box).toContain('type="checkbox"');
    expect(box).not.toContain("checked");
    expect(out).toContain(`<label for="contact-consent" class="text-xs leading-relaxed text-secondary">${FOLLOW_UP_CONSENT_LABEL.replace(/&/g, "&amp;")}</label>`);
  });

  it("every field has a label; e-mail + message are required; honeypot present", () => {
    const out = html("");
    for (const id of ["contact-interest", "contact-name", "contact-email", "contact-message", "contact-consent"]) {
      expect(out).toContain(`for="${id}"`);
      expect(out).toContain(`id="${id}"`);
    }
    expect(/<input[^>]*id="contact-email"[^>]*>/.exec(out)?.[0]).toContain('aria-required="true"');
    expect(/<textarea[^>]*id="contact-message"[^>]*>/.exec(out)?.[0]).toContain('aria-required="true"');
    expect(out).toContain('name="company_website"');
    // No field error is shown before a submit.
    expect(out).not.toContain('aria-invalid="true"');
  });
});
