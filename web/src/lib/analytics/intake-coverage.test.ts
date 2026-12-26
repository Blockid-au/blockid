// Every route where a visitor submits something is wrapped (G42-A). A new exit
// or a refactor that drops the wrapper would make refused submissions invisible
// again, which nobody would notice.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { INTAKE_SURFACES } from "./intake-surfaces";

const ROUTES: Record<string, string> = {
  "intake": "analyze",
  "guest-analysis/create-order": "guest_checkout",
  "guest-analysis/upload-pitch": "deck_upload",
  "upload": "workspace_upload",
  "pitchdeck/analyze": "workspace_analyze",
  "rnd": "workspace_analyze",
  "funding/preview": "funding_matcher",
  "funding/report": "funding_report",
  "funding/checkout": "funding_report",
  "intake/[slug]/submit": "intake_link",
  "lead": "lead",
  "tbr/[token]/lead": "lead",
  "auth/register": "signup",
  "auth/register-with-card": "signup",
  "auth/request": "signup",
  "auth/google": "google_auth",
};

it.each(Object.entries(ROUTES))("api/%s records as %s", (route, surface) => {
  expect(INTAKE_SURFACES).toContain(surface);
  const src = readFileSync(join(process.cwd(), "src/app/api", route, "route.ts"), "utf8");
  expect(src).toMatch(new RegExp(`export const POST = apiRoute\\(\\{[^}]*\\}, withIntakeAttempt\\(\\{ surface: "${surface}"`));
  expect(src).toContain("noteIntake(request, {");
});
