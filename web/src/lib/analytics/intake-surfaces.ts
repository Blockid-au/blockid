// The closed vocabulary of `intake_attempt` — shared by the browser (which
// may only report the two outcomes the server cannot see) and the server.

export const INTAKE_SURFACES = Object.freeze([
  "home_hero", // the box on / and /vi — started only; the run itself is `analyze`
  "analyze", // POST /api/intake
  "guest_checkout", // POST /api/guest-analysis/create-order (submitted = Stripe session created)
  "deck_upload", // POST /api/guest-analysis/upload-pitch (the step before guest_checkout)
  "workspace_upload", // POST /api/upload
  "workspace_analyze", // POST /api/rnd, /api/pitchdeck/analyze
  "funding_matcher", // POST /api/funding/preview
  "funding_report", // POST /api/funding/report, /api/funding/checkout
  "intake_link", // POST /api/intake/[slug]/submit
  "contact", // POST /api/lead from the contact form
  "lead", // POST /api/lead from a tool, POST /api/tbr/[token]/lead
  "signup", // password / card / magic link / new Google account
  "google_auth", // a Google sign-in that failed: new or returning is unknown
] as const);

export type IntakeSurface = (typeof INTAKE_SURFACES)[number];

export const INTAKE_KINDS = Object.freeze(["text", "website", "deck", "file", "form", "password", "card", "magic_link", "google", "unknown"] as const);

export type IntakeKind = (typeof INTAKE_KINDS)[number];

/** What the browser may report: the visitor pressed the button, or the page refused before sending. */
export const CLIENT_INTAKE_SURFACES = ["home_hero", "analyze"] as const satisfies readonly IntakeSurface[];
export const CLIENT_INTAKE_KINDS = ["text", "website", "deck", "unknown"] as const satisfies readonly IntakeKind[];
export const CLIENT_INTAKE_OUTCOMES = ["started", "rejected"] as const;
export const CLIENT_INTAKE_REASONS = ["file_too_large"] as const;
