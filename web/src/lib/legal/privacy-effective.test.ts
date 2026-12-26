import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DATA_PURPOSE_COPY } from "@/lib/privacy/data-purpose-copy";
import { NOTICE_COPY, NOTICE_ENDS_MS, PrivacyUpdateNotice, shouldShowNotice } from "@/components/legal/privacy-update-notice";
import { PRIVACY_V2_7_DATE_EN, PRIVACY_V2_7_DATE_VI, PRIVACY_V2_7_EFFECTIVE_AT, isPrivacyV27Effective } from "./privacy-effective";
import { DISCLAIMER_SURFACES } from "./surfaces";
import { DISCLAIMER_VERSIONS, getCurrentVersion } from "./versions";

const read = (...p: string[]) => readFileSync(path.join(process.cwd(), ...p), "utf8");
const AT = Date.parse(PRIVACY_V2_7_EFFECTIVE_AT);

afterEach(() => void vi.useRealTimers());

describe("the v2.7 effective date", () => {
  it("is one Sydney midnight, and every text that names it agrees", () => {
    const sydney = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "long", year: "numeric", hour: "2-digit", hourCycle: "h23" });
    expect(sydney.format(AT)).toMatch(new RegExp(`^${PRIVACY_V2_7_DATE_EN}.*00$`));
    const iso = PRIVACY_V2_7_EFFECTIVE_AT.slice(0, 10);
    expect(PRIVACY_V2_7_DATE_VI.split("/").reverse().join("-")).toBe(iso);

    const policy = read("content", "legal", "privacy-v2.mdx");
    expect(policy).toContain(`effective_from: ${iso}`);
    expect(policy).toContain(`This version 2.7 takes effect on **${PRIVACY_V2_7_DATE_EN}**`);
    expect(policy).toContain(`effective ${PRIVACY_V2_7_DATE_EN}**`);
    expect(read("supabase", "pending-authority", "0490_g42_privacy_v2_7_registry.sql")).toContain(`timestamptz '${iso} 00:00:00+11'`);
    expect(read("src", "components", "analytics", "consent-banner.tsx").match(new RegExp(PRIVACY_V2_7_DATE_EN, "g"))).toHaveLength(2);
    // Capture may start later than the date, so no text promises the day itself.
    expect(read("src", "components", "analytics", "consent-banner.tsx").match(/2027 at the earliest/g)).toHaveLength(2);
    for (const line of [DATA_PURPOSE_COPY.en.analysis, DATA_PURPOSE_COPY.en.account, NOTICE_COPY.en.body]) expect(line).toContain("at the earliest");
    for (const line of [DATA_PURPOSE_COPY.vi.analysis, DATA_PURPOSE_COPY.vi.account, NOTICE_COPY.vi.body]) expect(line).toMatch(/sớm nhất/i);
    for (const line of [DATA_PURPOSE_COPY.en.analysis, DATA_PURPOSE_COPY.en.account, NOTICE_COPY.en.title]) expect(line).toContain(PRIVACY_V2_7_DATE_EN);
    for (const line of [DATA_PURPOSE_COPY.vi.analysis, DATA_PURPOSE_COPY.vi.account, NOTICE_COPY.vi.title]) expect(line).toContain(PRIVACY_V2_7_DATE_VI);
    expect(read("..", "docs", "ops", "privacy-v2-7-notice-email.md")).toContain(`takes effect on\n${PRIVACY_V2_7_DATE_EN}`);
  });

  it("nobody can acknowledge v2.7 before it is in force, in the same running process", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: AT - 1 });
    expect(isPrivacyV27Effective()).toBe(false);
    expect(getCurrentVersion("privacy")).toBe("v2.6-2026-12-14");
    expect(DISCLAIMER_SURFACES.general_all!.body_md).toContain("(v2.6-2026-12-14)");
    vi.setSystemTime(AT);
    expect(DISCLAIMER_VERSIONS.privacy).toBe("v2.7-2027-01-17");
    expect(DISCLAIMER_SURFACES.general_all!.body_md).toContain("(v2.7-2027-01-17)");
  });

  it("the in-product notice shows until it is closed or a month after the date, and never in server HTML", () => {
    expect(shouldShowNotice(null, AT - 1)).toBe(true);
    expect(shouldShowNotice(null, AT + 1)).toBe(true);
    expect(shouldShowNotice("closed", AT - 1)).toBe(false);
    expect(shouldShowNotice(null, NOTICE_ENDS_MS)).toBe(false);
    expect(renderToStaticMarkup(createElement(PrivacyUpdateNotice))).toBe("");
  });
});
