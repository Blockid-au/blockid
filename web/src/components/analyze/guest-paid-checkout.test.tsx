// Colocated tests for the A$3 guest checkout island. Uses
// renderToStaticMarkup (this workspace has no @testing-library/react) for the
// markup assertions, and a stubbed global fetch for the request-shape
// assertions — the contract must stay byte-identical to one-click-form.tsx,
// because that shape is what /api/guest-analysis/create-order validates.

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GuestPaidCheckout, TERMS_REFUNDS_HREF, isPaidUploadFile, completenessForInput, emailOnOpen, startGuestCheckout } from "./guest-paid-checkout";
import { buildPaygOffer } from "@/lib/pricing/payg-offer";
import type { PublicPaygPricing } from "@/lib/pricing/use-payg-pricing";
import { REPORT_CHECKOUT_CONSENT_LABEL } from "@/lib/email/marketing-consent-copy";

const ON = buildPaygOffer({ config: { payg_enabled: true }, orders: [], openVerifiedCount: 0 }) as PublicPaygPricing;

function html(el: React.ReactElement): string {
  return renderToStaticMarkup(el);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GuestPaidCheckout render", () => {
  it("renders nothing when closed", () => {
    expect(
      html(
        <GuestPaidCheckout
          open={false}
          onClose={() => {}}
          inputType="website_url"
          url="https://example.com"
        />,
      ),
    ).toBe("");
  });

  it("renders the price CTA and email field when open", () => {
    const out = html(
      <GuestPaidCheckout
        open
        onClose={() => {}}
        inputType="website_url"
        url="https://example.com"
      />,
    );
    expect(out).toContain("guest-paid-checkout");
    expect(out).toContain("guest-paid-email");
    expect(out).toContain("A$3");
    expect(out).toContain("Get your full report — A$3");
  });

  it("G35 P5: the flag-OFF price is derived from the legacy SKU; a ?payg tier is accepted for the W3 picker", () => {
    const out = html(
      <GuestPaidCheckout open onClose={() => {}} inputType="website_url" url="https://example.com" initialTier="snapshot" />,
    );
    // Before /api/pricing/payg answers (SSR), the legacy dialog renders.
    expect(out).toContain("Get your full report — A$3");
  });
});

describe("startGuestCheckout request contract", () => {
  it("posts website_url orders straight to create-order", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push([url, init]);
        return {
          ok: true,
          json: async () => ({ checkoutUrl: "https://checkout.stripe.com/x" }),
        } as unknown as Response;
      }),
    );

    const out = await startGuestCheckout({
      email: "Founder@Example.com ",
      inputType: "website_url",
      url: " https://example.com ",
    });

    expect(out).toBe("https://checkout.stripe.com/x");
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("/api/guest-analysis/create-order");
    const body = JSON.parse(String(calls[0][1]?.body));
    expect(body).toMatchObject({
      email: "founder@example.com",
      inputType: "website_url",
      inputValue: "https://example.com",
    });
  });

  it("uploads the pitch first, then creates the order with the returned path", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        urls.push(url);
        if (url === "/api/guest-analysis/upload-pitch") {
          return {
            ok: true,
            json: async () => ({
              inputValue: "guest/abc.pdf",
              filename: "deck.pdf",
            }),
          } as unknown as Response;
        }
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({
          inputType: "pitch_file",
          inputValue: "guest/abc.pdf",
          inputFilename: "deck.pdf",
        });
        return {
          ok: true,
          json: async () => ({ checkoutUrl: "https://checkout.stripe.com/y" }),
        } as unknown as Response;
      }),
    );

    const file = new File(["x"], "deck.pdf", { type: "application/pdf" });
    const out = await startGuestCheckout({
      email: "a@b.com",
      inputType: "pitch_file",
      file,
    });
    expect(out).toBe("https://checkout.stripe.com/y");
    expect(urls).toEqual([
      "/api/guest-analysis/upload-pitch",
      "/api/guest-analysis/create-order",
    ]);
  });

  it("surfaces the server error message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ({
          ok: false,
          json: async () => ({ error: "Invalid email" }),
        }) as unknown as Response,
      ),
    );
    await expect(
      startGuestCheckout({
        email: "a@b.com",
        inputType: "website_url",
        url: "https://example.com",
      }),
    ).rejects.toThrow("Invalid email");
  });
});

describe("G37 review-before-pay dialog (flag ON)", () => {
  const review = (extra: Partial<React.ComponentProps<typeof GuestPaidCheckout>> = {}) =>
    html(
      <GuestPaidCheckout
        open
        onClose={() => {}}
        inputType="description"
        description="We sell compliance software to Australian aged-care providers on a monthly subscription."
        pricingOverride={ON}
        {...extra}
      />,
    );

  it("a PPTX / image deck is refused before Pay (upload route takes PDF / DOCX only)", () => {
    expect(isPaidUploadFile({ name: "deck.pdf", type: "application/pdf" })).toBe(true);
    expect(isPaidUploadFile({ name: "plan.DOCX", type: "" })).toBe(true);
    expect(isPaidUploadFile({ name: "deck.pptx", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" })).toBe(false);
    expect(isPaidUploadFile({ name: "slide.png", type: "image/png" })).toBe(false);
    expect(isPaidUploadFile(null)).toBe(false);
    const pptx = new File(["x"], "deck.pptx", { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
    const out = review({ inputType: "pitch_file", description: undefined, file: pptx });
    expect(out).toContain('data-testid="guest-unsupported-file"');
    expect(out).toMatch(/data-testid="guest-paid-submit"[^>]*disabled|disabled[^>]*data-testid="guest-paid-submit"/);
    const pdf = new File(["x"], "deck.pdf", { type: "application/pdf" });
    expect(review({ inputType: "pitch_file", description: undefined, file: pdf })).not.toContain('data-testid="guest-unsupported-file"');
  });

  it("shows the product, contents, estimate, wait, refund line and an explicit Pay A$9.99 button", () => {
    const out = review();
    expect(out).toContain("Full Business Report");
    expect(out).toContain('data-testid="guest-review-contents"');
    expect(out).toContain('data-testid="guest-review-estimate"');
    expect(out).toContain('role="meter"');
    expect(out).toContain('data-testid="guest-review-wait"');
    expect(out).toContain("About 5 minutes, at most 10");
    expect(out).toContain('data-testid="guest-review-refund"');
    expect(out).toMatch(/Pay A\$9\.99/);
    expect(out).not.toMatch(/Snapshot|Verified/);
  });

  it("a thin description suggests adding a website or deck; a deck estimates more pages", () => {
    expect(review()).toContain('data-testid="guest-review-tip"');
    const thin = completenessForInput({ inputType: "description", description: "We sell compliance software to aged care providers." });
    const deck = completenessForInput({ inputType: "pitch_file", file: new File(["x"], "d.pdf") });
    expect(deck.pages).toBeGreaterThan(thin.pages);
    expect(thin.pages).toBeGreaterThanOrEqual(10);
    expect(deck.pages).toBeLessThanOrEqual(25);
  });

  it("the signed-in buyer's address is locked to the account", () => {
    const out = review({ initialEmail: "member@example.com", emailLocked: true });
    expect(out).toContain('value="member@example.com"');
    expect(out).toContain("readOnly");
  });

  it("D36: the optional follow-up box is unticked, shows its wording verbatim and never disables Pay", () => {
    const out = review();
    expect(out).toContain('data-testid="guest-review-follow-up"');
    expect(out).toContain(REPORT_CHECKOUT_CONSENT_LABEL.replace(/'/g, "&#x27;"));
    expect(out).not.toMatch(/id="guest-paid-follow-up"[^>]*checked/);
    expect(out).not.toMatch(/data-testid="guest-paid-submit"[^>]*disabled=""/);
  });

  it("G37 UI review: no required delivery checkbox — delivery is stated, Terms (clause 3A) linked as text; ONE checkbox (Keep me posted)", () => {
    for (const out of [review(), review({ pricingOverride: null, inputType: "website_url", url: "https://example.com", description: undefined })]) {
      expect(out).not.toContain("guest-paid-consent");
      expect(out).not.toMatch(/agree to receive my report/i);
      expect(out).toContain('data-testid="guest-review-terms"');
      expect(out).toContain('href="/legal/terms#refunds"');
      expect(out).toContain("(refunds: clause 3A)");
      expect(out).toContain('data-testid="guest-review-delivery"');
    }
    expect(review().match(/type="checkbox"/g) ?? []).toHaveLength(1);
    expect(TERMS_REFUNDS_HREF).toBe("/legal/terms#refunds");
  });

  it("G37 UI review: an accessible modal — aria-modal, labelled by a focusable heading (initial focus target), 44 px Close / Add more detail / checkbox label", () => {
    const out = review({ onEdit: () => {} });
    expect(out).toContain('role="dialog"');
    expect(out).toContain('aria-modal="true"');
    expect(out).toContain('aria-labelledby="guest-paid-checkout-title"');
    expect(out).toMatch(/<h2 id="guest-paid-checkout-title" tabindex="-1"/);
    const tag = (id: string) => {
      const i = out.indexOf(id);
      const start = out.lastIndexOf("<", i);
      return out.slice(start, out.indexOf(">", i));
    };
    expect(tag('data-testid="guest-paid-close"')).toContain("h-11 w-11");
    expect(tag('data-testid="guest-review-edit"')).toContain("min-h-11");
    expect(tag('for="guest-paid-follow-up"')).toContain("min-h-11");
  });

  it("G37 UI review: the price and Pay sit in a sticky footer outside the scrolling body", () => {
    const out = review();
    const body = out.indexOf('data-testid="guest-review-body"');
    const footer = out.indexOf('data-testid="guest-review-footer"');
    expect(body).toBeGreaterThan(-1);
    expect(footer).toBeGreaterThan(body);
    const footerHtml = out.slice(footer);
    expect(footerHtml).toContain('data-testid="guest-review-footer-price"');
    expect(footerHtml).toContain("A$9.99");
    expect(footerHtml).toContain('data-testid="guest-paid-submit"');
  });

  it("G37 UI review P1: the e-mail step's address is carried into the dialog (and re-synced on every open)", () => {
    expect(review({ initialEmail: "founder@example.com" })).toContain('value="founder@example.com"');
    expect(emailOnOpen("", "founder@example.com")).toBe("founder@example.com");
    expect(emailOnOpen("old@example.com", "new@example.com")).toBe("new@example.com");
    expect(emailOnOpen("typed@example.com", undefined)).toBe("typed@example.com");
    expect(emailOnOpen("typed@example.com", "  ")).toBe("typed@example.com");
  });

  it("a typed description is not sellable with the flag OFF (no legacy SKU for it)", () => {
    const out = review({ pricingOverride: null });
    expect(out).toMatch(/data-testid="guest-paid-submit"[^>]*disabled=""|disabled=""[^>]*data-testid="guest-paid-submit"/);
  });
});

describe("startGuestCheckout — G37 description + follow-up", () => {
  it("sends the typed description, the Full tier and the follow-up flag only when ticked", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { ok: true, json: async () => ({ checkoutUrl: "https://checkout.stripe.com/z" }) } as unknown as Response;
      }),
    );
    await startGuestCheckout({ email: "a@b.com", inputType: "description", description: " An idea in eight or more words for sure. ", tier: "full", followUp: true });
    await startGuestCheckout({ email: "a@b.com", inputType: "description", description: "An idea in eight or more words for sure.", tier: "full" });
    expect(bodies[0]).toMatchObject({ inputType: "description", description: "An idea in eight or more words for sure.", tier: "full", followUp: { consent: true } });
    expect(bodies[0].inputValue).toBeUndefined();
    expect(bodies[1].followUp).toBeUndefined();
  });
});
