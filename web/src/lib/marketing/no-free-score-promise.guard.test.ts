// G37 (D31/D32, 12/12/2026) guard — no user-visible "free score / free
// report" promise survives. The free allowance defaults to 0: a guest or a
// plan-less account going to /analyze is sold the Full Business Report
// (one-off), so "Get your score free", "Score a startup free", "the free
// score, then …" and their VI twins are untrue. The UI review after the G37
// deploy found several left behind; this scan keeps them from coming back.
//
// Genuinely free things stay free and are allow-listed below: the grant /
// program directory, the funding match preview ("Show my matches — free"),
// free tools, free trials, the Free founder plan and the in-workspace "free
// preview" line (581bf8273). Comment lines are skipped — history and code
// notes may name the old promise.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = join(__dirname, "..", "..", "..");
const ROOTS = ["src/app", "src/components", "src/lib"];

/** A promise of a free score / report / analysis. */
const PROMISE: readonly RegExp[] = [
  /score (it |a startup |your startup |my startup )?(for )?free\b/i,
  /\bfree (svi|score|analysis|startup score|business report|trust report|startup value index)\b/i,
  /\bget (your|my) (svi|score|report)[^"'`]{0,12}\bfree\b/i,
  /(score|svi|report|analy[sz]e[^"'`]{0,20})\s+— free\b/i,
  /\bfirst (run|analysis|score|svi analysis) is (completely )?free\b/i,
  /\bfounders (score|get the feedback) free\b/i,
  /chấm điểm[^"'`]{0,25}miễn phí/i,
  /(phân tích|báo cáo|điểm)[^"'`]{0,25}(đầu tiên )?miễn phí/i,
];

/**
 * `file:fragment` pairs that are true today. Keep this list short and say
 * why; a new entry needs the reason the thing really is free.
 */
const ALLOW: ReadonlyArray<readonly [string, RegExp, string]> = [
  // Changelog history — what shipped then, not a promise now.
  ["src/app/version/page.tsx", /\[G2[0-9]\]|\(G28\)|Free reports 1–2/, "changelog history"],
  // The free summary PDF title / first-analysis PDF title for a run that was free when it ran.
  ["src/lib/pdf/", /free report|free \$\{|free summary/i, "PDF of a run that was free when it ran"],
  // Grant / program directory and the funding match preview are free.
  ["src/lib/funding/", /grant|browse|match/i, "free grant directory / match preview"],
  // The /analyze free-allowance machinery (cap > 0 re-enables it via env).
  ["src/components/analyze/", /free report|free reports|miễn phí/i, "free-allowance status lines (only shown when the cap is > 0)"],
  ["src/lib/reports/", /free/i, "free-allowance rules and copy (gated on freeAvailable)"],
  // Internal admin growth advice (never shown to a customer).
  ["src/app/api/cron/growth-insights/", /acquisition hook/i, "admin-only growth note"],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === "__tests__" || name === "messages") continue;
      walk(full, out);
    } else if (/\.(tsx?|json)$/.test(name) && !/\.(test|spec|guard\.test)\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function isComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("{/*");
}

function offenders(rel: string, text: string): string[] {
  const found: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (isComment(line)) return;
    if (!PROMISE.some((re) => re.test(line))) return;
    const allowed = ALLOW.some(([prefix, frag]) => rel.startsWith(prefix) && frag.test(line));
    if (!allowed) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
  });
  return found;
}

describe("G37 guard — no free score / free report promise in user-visible copy", () => {
  it("source (src/app, src/components, src/lib)", () => {
    const hits: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(WEB, root))) {
        const rel = relative(WEB, file).split("\\").join("/");
        hits.push(...offenders(rel, readFileSync(file, "utf8")));
      }
    }
    expect(hits).toEqual([]);
  });

  it("message catalogues (EN + VI), outside the gated free_report.* allowance copy", () => {
    const hits: string[] = [];
    for (const loc of ["en", "vi"]) {
      const rel = `src/lib/i18n/messages/${loc}.json`;
      const cat = JSON.parse(readFileSync(join(WEB, rel), "utf8")) as Record<string, unknown>;
      for (const [key, value] of Object.entries(cat)) {
        if (typeof value !== "string" || key.startsWith("free_report.")) continue;
        if (PROMISE.some((re) => re.test(value))) hits.push(`${rel} ${key}: ${value.slice(0, 120)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the patterns catch the strings the G37 UI review found", () => {
    for (const s of [
      "Get my score — free",
      "Score a startup free, or open the sample Investor Dossier",
      "Get your free SVI score",
      "Get your score free",
      "The first run is free and needs no card.",
      "Chấm điểm startup miễn phí",
      "Phân tích đầu tiên MIỄN PHÍ",
    ]) {
      expect(PROMISE.some((re) => re.test(s)), s).toBe(true);
    }
    // Genuinely free things are not caught.
    for (const s of ["Show my matches — free", "Browse open grants — free", "7-day free trial, card required", "Start free."]) {
      expect(PROMISE.some((re) => re.test(s)), s).toBe(false);
    }
  });
});
