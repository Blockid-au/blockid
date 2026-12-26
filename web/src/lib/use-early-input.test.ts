import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { earlyValue } from "./use-early-input";

describe("earlyValue (G42-E)", () => {
  it("keeps text typed or autofilled before hydration", () => {
    expect(earlyValue({ value: "sam@example.com" }, "")).toBe("sam@example.com");
    expect(earlyValue({ value: "edited@example.com" }, "prefilled@example.com")).toBe("edited@example.com");
  });
  it("does nothing when the field is untouched or empty", () => {
    expect(earlyValue({ value: "" }, "")).toBeNull();
    expect(earlyValue({ value: "founder" }, "founder")).toBeNull();
    expect(earlyValue({ value: "" }, "founder_starter")).toBeNull();
  });
  it("follows a box ticked or unticked early", () => {
    expect(earlyValue({ value: "on", checked: true }, false)).toBe(true);
    expect(earlyValue({ value: "on", checked: false }, true)).toBe(false);
    expect(earlyValue({ value: "on", checked: false }, false)).toBeNull();
  });
});

describe("the conversion forms use it, and cannot be sent before React is ready", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), "src", p), "utf8");
  it.each([
    ["components/analyze/smart-intake.tsx"],
    ["app/auth/login/login-form.tsx"],
    ["app/(marketing)/one-click-report/one-click-form.tsx"],
    ["app/(marketing)/contact/contact-form.tsx"],
  ])("%s", (file) => {
    const src = read(file);
    expect(src).toContain("useEarlyInput");
    // A native submit before hydration reloads the page and, on the sign-in
    // form, would put the password in the URL.
    expect(src).toMatch(/disabled=\{!hydrated \|\|/);
  });
  it("sign-up keeps early input; its button already waits for Stripe", () => {
    expect(read("app/signup/signup-form.tsx")).toContain("useEarlyInput");
    expect(read("app/signup/signup-form.tsx")).toContain("disabled={submitting || !stripe}");
  });
});
