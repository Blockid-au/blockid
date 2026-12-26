import { describe, it, expect } from "vitest";
import {
  DISCLAIMER_VERSIONS,
  getCurrentVersion,
  isKnownDisclaimerKind,
  type DisclaimerKind,
} from "./versions";

import { isPrivacyV27Effective } from "./privacy-effective";

const PRIVACY_NOW = isPrivacyV27Effective() ? "v2.7-2027-01-10" : "v2.6-2026-12-14";

// Canonical list mirrors the DisclaimerKind union in versions.ts. If a new
// kind is added or an existing one is renamed this list is the single point
// of drift — CI catches a stale registry before a consent-flow ships that
// stores rows against an unknown kind.
const CANONICAL_KINDS: readonly DisclaimerKind[] = [
  "tos",
  "privacy",
  "general_advice_warning",
  "wholesale_certification",
  "equity_offer_disclaimer",
  "not_financial_advice",
  "marketing",
] as const;

const VERSION_FORMAT = /^v\d+\.\d+-\d{4}-\d{2}-\d{2}$/;

describe("DISCLAIMER_VERSIONS registry integrity", () => {
  it("ships every canonical kind and no orphans", () => {
    const keys = Object.keys(DISCLAIMER_VERSIONS).sort();
    const expected = [...CANONICAL_KINDS].sort();
    expect(keys).toEqual(expected);
  });

  it("ships exactly 7 disclaimer kinds", () => {
    expect(Object.keys(DISCLAIMER_VERSIONS)).toHaveLength(7);
  });

  it("every version string matches v<major>.<minor>-<YYYY-MM-DD>", () => {
    for (const [kind, version] of Object.entries(DISCLAIMER_VERSIONS)) {
      expect(version, `${kind} version format`).toMatch(VERSION_FORMAT);
    }
  });

  it("every version's ISO date suffix parses as a real UTC calendar date", () => {
    for (const [kind, version] of Object.entries(DISCLAIMER_VERSIONS)) {
      const iso = version.slice(-10); // YYYY-MM-DD
      const parsed = Date.parse(`${iso}T00:00:00Z`);
      expect(Number.isFinite(parsed), `${kind} iso=${iso}`).toBe(true);
      // Guard against JS accepting "2026-02-30" via silent day roll-over.
      const round = new Date(parsed).toISOString().slice(0, 10);
      expect(round, `${kind} calendar round-trip`).toBe(iso);
    }
  });

  it("no version string is blank or whitespace", () => {
    for (const [kind, version] of Object.entries(DISCLAIMER_VERSIONS)) {
      expect(version.length, `${kind}`).toBeGreaterThan(0);
      expect(version.trim(), `${kind} trimmed`).toBe(version);
    }
  });

  it("every version's date is not in the future (would imply a typo)", () => {
    // Freeze against 2027-02-01 so this stays green as time progresses; the
    // intent is to catch obvious 2999-xx-xx typos, not to gate on real time.
    const upperBound = Date.parse("2027-02-01T00:00:00Z");
    for (const [kind, version] of Object.entries(DISCLAIMER_VERSIONS)) {
      const iso = version.slice(-10);
      const ts = Date.parse(`${iso}T00:00:00Z`);
      expect(ts, `${kind} iso=${iso}`).toBeLessThan(upperBound);
    }
  });

  it("G38 (2026-12-13) tos v2.6 (subscription key terms + renewal reminders); privacy v2.6 until v2.7 takes effect (G42) — distinct version strings", () => {
    expect(DISCLAIMER_VERSIONS.tos).toBe("v2.6-2026-12-13");
    expect(DISCLAIMER_VERSIONS.privacy).toBe(PRIVACY_NOW);
    expect(DISCLAIMER_VERSIONS.tos).not.toBe(DISCLAIMER_VERSIONS.privacy);
  });

  it("G38 renewal reminders: tos_au_v2_6 is written insert-only in 0488", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "supabase", "pending-authority", "0488_g38_terms_v2_6_registry.sql"), "utf8");
    expect(sql).toContain("'tos_au_v2_6'");
    expect(sql).toContain("'2.6'");
    expect(sql).toContain("on conflict (id) do nothing");
    expect(sql).toMatch(/about 30 days before each annual renewal/);
    expect(sql).toMatch(/every cancellation is confirmed by e-mail/);
    expect(sql).not.toMatch(/A\$\d/);
  });

  it("G38 subscription readiness: tos_au_v2_5 is written insert-only in 0487", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "supabase", "pending-authority", "0487_g38_terms_v2_5_registry.sql"), "utf8");
    expect(sql).toContain("'tos_au_v2_5'");
    expect(sql).toContain("'2.5'");
    expect(sql).toContain("'tos'");
    expect(sql).toContain("on conflict (id) do nothing");
    expect(sql).toMatch(/This is a subscription/);
    expect(sql).toMatch(/Australian Consumer Law guarantees are not excluded/);
    expect(sql).not.toMatch(/A\$\d/);
  });

  it("history: G38 registry rows (tos_au_v2_4, privacy_au_v2_5) are written insert-only in 0485", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "supabase", "pending-authority", "0485_g38_legal_registry.sql"), "utf8");
    expect(sql).toContain("'tos_au_v2_4'");
    expect(sql).toContain("'privacy_au_v2_5'");
    expect(sql).toContain("'2.4'");
    expect(sql).toContain("'2.5'");
    expect(sql).toContain("timestamptz '2026-12-13 00:00:00+00'");
    expect((sql.match(/on conflict \(id\) do nothing/g) ?? []).length).toBe(2);
    expect(sql).not.toMatch(/A\$\d/);
    expect(sql).toMatch(/Australian Consumer Law guarantees are not excluded/);
    const privacyBody = sql.slice(sql.indexOf("privacy_body text := '"), sql.indexOf("';", sql.indexOf("privacy_body text := '")));
    expect(privacyBody).toMatch(/United States/);
    expect(privacyBody).not.toMatch(/Sydney/);
  });

  it("G39 registry row privacy_au_v2_6 is written insert-only in 0486 (Brave gone, Wikipedia named)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "supabase", "pending-authority", "0486_g39_privacy_v2_6_registry.sql"), "utf8");
    expect(sql).toContain("'privacy_au_v2_6'");
    expect(sql).toContain("'2.6'");
    expect(sql).toContain("timestamptz '2026-12-14 00:00:00+00'");
    expect((sql.match(/on conflict \(id\) do nothing/g) ?? []).length).toBe(1);
    const body = sql.slice(sql.indexOf("privacy_body text := '"), sql.indexOf("';", sql.indexOf("privacy_body text := '")));
    expect(body).toMatch(/Privacy Policy v2\.6/);
    expect(body).toMatch(/Wikipedia/);
    expect(body).not.toMatch(/Brave/);
  });

  it("G42 registry row privacy_au_v2_7 is written insert-only in 0490 and matches the published policy", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "supabase", "pending-authority", "0490_g42_privacy_v2_7_registry.sql"), "utf8");
    expect(sql).toContain("('privacy_au_v2_7', '2.7', 'AU', 'privacy', timestamptz '2027-01-10 00:00:00+11'");
    expect((sql.match(/on conflict \(id\) do nothing/g) ?? []).length).toBe(1);
    expect(sql).toMatch(/Privacy Policy v2\.7/);
    const mdx = readFileSync(join(process.cwd(), "content", "legal", "privacy-v2.mdx"), "utf8");
    expect(mdx).toMatch(/^version: 2\.7\neffective_from: 2027-01-10$/m);
  });

  it("history: tos v2.3 (G37 D31, 2026-12-12) was newer than privacy v2.4 (2026-09-26)", () => {
    expect("v2.3-2026-12-12".slice(-10) > "v2.4-2026-09-26".slice(-10)).toBe(true);
  });

  it("history: tos v2.3 has its registry row written (pending-authority, insert-only)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "supabase", "pending-authority", "0483_terms_v2_3_registry.sql"), "utf8");
    expect(sql).toContain("'tos_au_v2_3'");
    expect(sql).toContain("'2.3'");
    expect(sql).toContain("timestamptz '2026-12-12 00:00:00+00'");
    expect(sql).toContain("on conflict (id) do nothing");
    expect(sql).not.toMatch(/A\$\d/);
    expect(sql).toMatch(/Australian Consumer Law guarantees are not excluded/);
    expect(sql).toMatch(/refunded in full automatically/);
  });

  it("history: tos v2.2 has its registry row written (0477)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "supabase", "pending-authority", "0477_terms_v2_2_registry.sql"), "utf8");
    expect(sql).toContain("'tos_au_v2_2'");
    expect(sql).toContain("'2.2'");
    expect(sql).toContain("on conflict (id) do nothing");
    expect(sql).not.toContain("A$3");
    expect(sql).toMatch(/Australian Consumer Law guarantees are not excluded/);
    expect(sql).toMatch(/refunded in full on request while it is still in review/);
  });

  it("history: tos v2.1 (QA-3 refund policy, 2026-09-12) preceded privacy v2.4 (APP 1.7, 2026-09-26)", () => {
    const TOS_V2_1 = "v2.1-2026-09-12";
    expect(DISCLAIMER_VERSIONS.privacy > TOS_V2_1).toBe(true);
  });
  // tos and privacy shared "v2.0-2026-07-16" until the privacy policy was
  // consolidated (v2.1 T0275, v2.2 S14-A, v2.3 S21-A review). tos moved to
  // v2.1 on 2026-09-12 (one refund policy, clause 3A) and to v2.2 on
  // 2026-10-20 (G35). Only step-trial records the tos version; existing
  // consent rows are untouched.
});

describe("getCurrentVersion", () => {
  it.each(CANONICAL_KINDS)("returns the pinned version for '%s'", (kind) => {
    expect(getCurrentVersion(kind)).toBe(DISCLAIMER_VERSIONS[kind]);
  });

  it("returned value round-trips through the registry", () => {
    for (const kind of CANONICAL_KINDS) {
      const v = getCurrentVersion(kind);
      expect(v).toMatch(VERSION_FORMAT);
      expect(DISCLAIMER_VERSIONS[kind]).toBe(v);
    }
  });

  it("throws on unknown kind with a helpful message", () => {
    expect(() => getCurrentVersion("unknown_kind")).toThrow(
      /getCurrentVersion: unknown disclaimer kind 'unknown_kind'/,
    );
  });

  it("throws on empty string (never silently returns a fallback)", () => {
    expect(() => getCurrentVersion("")).toThrow(/unknown disclaimer kind/);
  });

  it("is case-sensitive: 'TOS' is not the same as 'tos'", () => {
    // Registry keys are lower_snake_case; upper-case must not resolve. This
    // pins the contract for callers that build the kind from user or DB text
    // — they must lower-case at the boundary.
    expect(() => getCurrentVersion("TOS")).toThrow(/unknown disclaimer kind/);
  });

});

describe("isKnownDisclaimerKind", () => {
  it.each(CANONICAL_KINDS)("returns true for canonical kind '%s'", (kind) => {
    expect(isKnownDisclaimerKind(kind)).toBe(true);
  });

  it("returns false for an obvious typo", () => {
    expect(isKnownDisclaimerKind("terms_of_service")).toBe(false);
  });

  it("returns false for empty string", () => {
    expect(isKnownDisclaimerKind("")).toBe(false);
  });

  it("returns false for upper-case variant of a canonical kind", () => {
    expect(isKnownDisclaimerKind("TOS")).toBe(false);
    expect(isKnownDisclaimerKind("Privacy")).toBe(false);
  });

  it("returns false for kind with leading/trailing whitespace", () => {
    expect(isKnownDisclaimerKind(" tos")).toBe(false);
    expect(isKnownDisclaimerKind("tos ")).toBe(false);
  });

  it("narrows the type so callers can index DISCLAIMER_VERSIONS safely", () => {
    // Compile-time sanity via runtime shape check: after the guard, the
    // registry lookup is guaranteed to return a defined version string.
    const input: string = "not_financial_advice";
    if (isKnownDisclaimerKind(input)) {
      const v: string = DISCLAIMER_VERSIONS[input];
      expect(v).toMatch(VERSION_FORMAT);
    } else {
      throw new Error("guard should have returned true for a canonical kind");
    }
  });
});

describe("registry / guard cross-invariants", () => {
  it("every isKnownDisclaimerKind(k)=true kind resolves in getCurrentVersion", () => {
    for (const kind of CANONICAL_KINDS) {
      expect(isKnownDisclaimerKind(kind)).toBe(true);
      expect(() => getCurrentVersion(kind)).not.toThrow();
    }
  });

  it("no kind resolves to the string 'undefined' (would mask a real bug downstream)", () => {
    for (const kind of CANONICAL_KINDS) {
      expect(getCurrentVersion(kind)).not.toBe("undefined");
      expect(getCurrentVersion(kind)).not.toBe("");
    }
  });

  it("shipped release train: tos v2.6 (0488) + privacy v2.6 (0486) then v2.7 (0490), the other 5 kinds on v1.0", () => {
    // The 2026-07-16 bulk release stamped tos/privacy at v2.0 and the five
    // AFSL/consent kinds at v1.0; T0275 moved privacy alone to v2.1, S14-A
    // to v2.2 (registry row 0328), the S21-A review to v2.3 (0342); the
    // QA-3 commercial audit moved tos to v2.1 (0343, one refund policy);
    // G35 Pricing v5 moved tos to v2.2 (0477, flag-neutral clause 3A);
    // G37 moved tos to v2.3 (0483, automatic refund of an unproduced report).
    // Pin the distinct-string count so an accidental copy of one group's
    // version into another fires here instead of silently reusing a
    // body_md hash in consent_events.
    const versions = Object.values(DISCLAIMER_VERSIONS);
    const unique = new Set(versions);
    expect(unique.size).toBe(3);
    expect(unique.has("v2.6-2026-12-13")).toBe(true);
    expect(unique.has(PRIVACY_NOW)).toBe(true);
    expect(unique.has("v1.0-2026-07-16")).toBe(true);
    expect(DISCLAIMER_VERSIONS.tos).toBe("v2.6-2026-12-13");
    expect(DISCLAIMER_VERSIONS.privacy).toBe(PRIVACY_NOW);
    for (const kind of [
      "general_advice_warning",
      "wholesale_certification",
      "equity_offer_disclaimer",
      "not_financial_advice",
      "marketing",
    ] as const) {
      expect(DISCLAIMER_VERSIONS[kind]).toBe("v1.0-2026-07-16");
    }
  });
});
