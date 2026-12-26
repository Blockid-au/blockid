// G42-B — who visited, who came back and what each customer did (§ 5 of
// docs/plans/g42-real-traffic-full-review-2026-12-25.md). Pure: rows in,
// customers + timelines out.
//
// A customer is a PERSON WE CAN RECOGNISE: an e-mail address (account, or an
// address given for a report / checkout / contact form), or a consented
// first-party cookie not yet tied to an address. Visits at the `day` identity
// level can not be recognised on another day, so they never become customers;
// submissions with no identity at all are grouped under ANON_KEY, which is a
// list of submissions, not a person.
//
// A cookie seen with exactly one person belongs to that person. One seen with
// two or more (a shared browser) stays separate rather than merging strangers.

import { createHash } from "node:crypto";
import { flagForEmail } from "@/lib/admin/identity";
import { sourceOf } from "@/lib/admin/traffic/aggregate";
import type { CustomerRow } from "./labels";
import type { GuestSaleRow, OrderSaleRow, Payment } from "@/lib/admin/traffic/payments";
import type { AccountRow } from "@/lib/admin/traffic/load";
import { sydneyDateKey } from "@/lib/time/au-business-days";

export type { CustomerRow } from "./labels";

export const ANON_KEY = "unidentified";

export interface EventRow {
  id: string;
  ts: string;
  event_name: string;
  source: string | null;
  user_id: string | null;
  visitor_id: string | null;
  traffic: string | null;
  qa: string | null;
  path: string | null;
  ref_host: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  device: string | null;
  country: string | null;
  seconds: string | null;
  surface: string | null;
  input_kind: string | null;
  outcome: string | null;
  reason: string | null;
}
export interface IdentityRow {
  id: string;
  visitor_id: string | null;
  user_id: string | null;
  email: string | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
}
export interface IntakeRow {
  id: string;
  created_at: string;
  surface: string | null;
  input_kind: string | null;
  outcome: string | null;
  reason: string | null;
  visitor_id: string | null;
  user_id: string | null;
  email: string | null;
  analysis_id: string | null;
  guest_analysis_id: string | null;
  traffic: string | null;
}
export interface AnalysisRow {
  id: string;
  created_at: string;
  user_id: string | null;
  input_kind: string | null;
  full_report_status: string | null;
  full_report_email: string | null;
  summary_email: string | null;
}
export interface SessionRow {
  user_id: string;
  created_at: string;
  last_used_at: string | null;
}
export interface LeadRow {
  id: string;
  created_at: string;
  email: string | null;
  source: string | null;
}

export interface CustomerInput {
  accounts: readonly AccountRow[];
  events: readonly EventRow[];
  identities: readonly IdentityRow[];
  intakes: readonly IntakeRow[];
  analyses: readonly AnalysisRow[];
  /** analysis id → address on its free-report grant. */
  grantEmails: ReadonlyMap<string, string>;
  guests: readonly GuestSaleRow[];
  orders: readonly OrderSaleRow[];
  payments: readonly Payment[];
  sessions: readonly SessionRow[];
  leads: readonly LeadRow[];
}

/** Which stored content an entry can open; loaded only on request, after the audit row. */
export interface ContentRef {
  table: "analyses" | "guest_analyses" | "intake_records" | "leads";
  id: string;
}
export interface TimelineEntry {
  at: string;
  kind: "account" | "login" | "page" | "attempt" | "analysis" | "checkout" | "payment" | "lead" | "event";
  title: string;
  detail: string | null;
  content: ContentRef | null;
}

export interface CustomerRecord extends CustomerRow {
  timeline: TimelineEntry[];
}
export interface CustomerBook {
  customers: CustomerRecord[];
  /** Submissions we cannot tie to anyone. */
  unidentified: TimelineEntry[];
  hiddenInternal: number;
  sharedBrowsers: number;
}

/** Opaque id for URLs and audit rows: an address must not end up in an access log. */
export function customerKey(person: string): string {
  return createHash("sha256").update(`blockid-customer:${person}`).digest("hex").slice(0, 24);
}

const DAY_MS = 86_400_000;
const TEST_LEAD_SOURCE = /qa|test|^health$|[<>'";]/i;

const clean = (e: string | null | undefined): string | null => {
  const v = e?.trim().toLowerCase();
  return v && v.includes("@") ? v : null;
};

const INPUT_LABEL: Record<string, string> = {
  website: "a website",
  website_url: "a website",
  pitch_deck: "a pitch deck",
  pitch_file: "a pitch deck",
  idea_text: "an idea description",
  existing_company_text: "a company description",
  description: "a description",
};
const inputLabel = (k: string | null) => (k ? INPUT_LABEL[k] ?? k.replace(/_/g, " ") : "a submission");

const REPORT_STATE: Record<string, string> = {
  queued: "report queued",
  running: "report running",
  done: "report delivered",
  done_partial: "report delivered in part",
  failed: "report failed",
};

const EVENT_TITLE: Record<string, string> = {
  report_view: "Opened a report",
  paywall_view: "Saw a paid step",
  checkout_review_viewed: "Opened checkout review",
  checkout_started: "Pressed Pay",
  payg_tier_viewed: "Viewed a report price",
  payg_checkout_started: "Pressed Pay for a report",
  feature_gate_hit: "Reached a plan limit",
  dossier_view: "Opened a dossier",
  cohort_created: "Created a cohort",
  assessment_submitted: "Submitted an assessment",
  website_imported: "Imported a website",
  evidence_upload: "Uploaded evidence",
};

interface Draft {
  person: string;
  email: string | null;
  account: AccountRow | null;
  entries: TimelineEntry[];
  /** Moments that prove activity (one per entry, plus last-used stamps). */
  seen: number[];
  firstTouch: { at: number; source: string } | null;
  country: string | null;
  submissions: number;
  pageViews: number;
  payments: number;
  paidCents: number;
}

export function buildCustomers(input: CustomerInput, opts: { adminEmail?: string | null; now: Date }): CustomerBook {
  const adminEmail = opts.adminEmail ?? null;
  const accountById = new Map(input.accounts.map((a) => [a.id, a]));
  const accountByEmail = new Map(input.accounts.flatMap((a) => (clean(a.email) ? [[clean(a.email) as string, a] as const] : [])));

  const personOf = (email: string | null | undefined, userId: string | null | undefined): string | null => {
    const viaUser = userId ? clean(accountById.get(userId)?.email) : null;
    if (viaUser) return viaUser;
    return clean(email) ?? (userId ? `user:${userId}` : null);
  };

  // Cookie → people.
  const peopleOfVisitor = new Map<string, Set<string>>();
  const tie = (visitor: string | null, person: string | null) => {
    if (!visitor || !person) return;
    const s = peopleOfVisitor.get(visitor);
    if (s) s.add(person);
    else peopleOfVisitor.set(visitor, new Set([person]));
  };
  for (const i of input.identities) tie(i.visitor_id, personOf(i.email, i.user_id));
  for (const i of input.intakes) tie(i.visitor_id, personOf(i.email, i.user_id));
  for (const e of input.events) tie(e.visitor_id, personOf(null, e.user_id));
  const viaVisitor = (visitor: string | null): string | null => {
    if (!visitor) return null;
    const p = peopleOfVisitor.get(visitor);
    return p?.size === 1 ? [...p][0] : `visitor:${visitor}`;
  };

  const drafts = new Map<string, Draft>();
  const internal = new Set<string>();
  const draftFor = (person: string): Draft | null => {
    const email = person.includes("@") ? person : null;
    if (email && flagForEmail(email, adminEmail)) {
      internal.add(person);
      return null;
    }
    let d = drafts.get(person);
    if (!d) {
      const account = (email ? accountByEmail.get(email) : accountById.get(person.replace(/^user:/, ""))) ?? null;
      d = { person, email, account, entries: [], seen: [], firstTouch: null, country: null, submissions: 0, pageViews: 0, payments: 0, paidCents: 0 };
      drafts.set(person, d);
    }
    return d;
  };
  const unidentified: TimelineEntry[] = [];
  const add = (d: Draft, e: TimelineEntry) => {
    d.entries.push(e);
    d.seen.push(Date.parse(e.at));
  };

  for (const a of input.accounts) {
    const person = personOf(null, a.id);
    const d = person ? draftFor(person) : null;
    if (!d) continue;
    add(d, { at: a.created_at, kind: "account", title: "Created an account", detail: a.plan ? `Current plan: ${a.plan}` : null, content: null });
    if (a.last_login_at) d.seen.push(Date.parse(a.last_login_at));
  }
  for (const s of input.sessions) {
    const person = personOf(null, s.user_id);
    const d = person ? draftFor(person) : null;
    if (!d) continue;
    add(d, { at: s.created_at, kind: "login", title: "Signed in", detail: null, content: null });
    if (s.last_used_at) d.seen.push(Date.parse(s.last_used_at));
  }
  for (const i of input.identities) {
    const person = personOf(i.email, i.user_id) ?? viaVisitor(i.visitor_id);
    const d = person ? draftFor(person) : null;
    if (!d) continue;
    if (i.first_seen_at) d.seen.push(Date.parse(i.first_seen_at));
    if (i.last_seen_at) d.seen.push(Date.parse(i.last_seen_at));
  }

  // Submissions. A completed intake record points at the analysis it created: one entry, not two.
  const intakeByAnalysis = new Map(input.intakes.flatMap((i) => (i.analysis_id ? [[i.analysis_id, i] as const] : [])));
  const intakeByGuest = new Map(input.intakes.flatMap((i) => (i.guest_analysis_id ? [[i.guest_analysis_id, i] as const] : [])));
  // An accepted contact form writes a `leads` row and an intake record: one entry.
  const leadAt = new Map<string, number[]>();
  for (const l of input.leads) {
    const e = clean(l.email);
    if (e) leadAt.set(e, [...(leadAt.get(e) ?? []), Date.parse(l.created_at)]);
  }
  const isStoredLead = (i: IntakeRow) =>
    (i.surface === "lead" || i.surface === "contact") &&
    (i.outcome === "submitted" || i.outcome === "completed") &&
    (leadAt.get(clean(i.email) ?? "") ?? []).some((t) => Math.abs(t - Date.parse(i.created_at)) < 60_000);
  const submission = (person: string | null, e: TimelineEntry) => {
    const d = person ? draftFor(person) : null;
    if (d) {
      add(d, e);
      d.submissions += 1;
    } else if (!person) unidentified.push(e);
  };
  const analysisIds = new Set(input.analyses.map((a) => a.id));
  const guestIds = new Set(input.guests.map((g) => g.id));
  for (const a of input.analyses) {
    const via = intakeByAnalysis.get(a.id);
    if (via?.traffic === "internal") continue;
    const person = personOf(a.full_report_email ?? a.summary_email ?? input.grantEmails.get(a.id) ?? via?.email, a.user_id ?? via?.user_id) ?? viaVisitor(via?.visitor_id ?? null);
    submission(person, {
      at: a.created_at,
      kind: "analysis",
      title: `Analysed ${inputLabel(a.input_kind)}`,
      detail: a.full_report_status ? REPORT_STATE[a.full_report_status] ?? a.full_report_status : "score only",
      content: { table: "analyses", id: a.id },
    });
  }
  for (const i of input.intakes) {
    if (i.traffic === "internal" || i.traffic === "bot") continue;
    if ((i.analysis_id && analysisIds.has(i.analysis_id)) || (i.guest_analysis_id && guestIds.has(i.guest_analysis_id))) continue;
    if (isStoredLead(i)) continue;
    const signUp = i.surface === "signup" || i.surface === "google_auth";
    if (signUp) {
      // Opening an account is not a submission of a business: on the timeline, not in the count.
      const person = personOf(i.email, i.user_id) ?? viaVisitor(i.visitor_id);
      const d = person ? draftFor(person) : null;
      if (d) add(d, { at: i.created_at, kind: "attempt", title: `${i.surface === "signup" ? "Sign-up" : "Google sign-in"}: ${i.outcome ?? "outcome not recorded"}`, detail: [i.input_kind?.replace(/_/g, " "), i.reason].filter(Boolean).join(" · ") || null, content: null });
      continue;
    }
    submission(personOf(i.email, i.user_id) ?? viaVisitor(i.visitor_id), {
      at: i.created_at,
      kind: "attempt",
      title: `Submitted ${inputLabel(i.input_kind)}: ${i.outcome ?? "outcome not recorded"}`,
      detail: [i.surface, i.reason].filter(Boolean).join(" · ") || null,
      content: { table: "intake_records", id: i.id },
    });
  }
  for (const l of input.leads) {
    if (TEST_LEAD_SOURCE.test(l.source ?? "")) continue;
    submission(personOf(l.email, null), { at: l.created_at, kind: "lead", title: "Sent a form", detail: l.source, content: { table: "leads", id: l.id } });
  }

  // Orders and money.
  for (const g of input.guests) {
    const via = intakeByGuest.get(g.id);
    const person = personOf(g.email, null) ?? viaVisitor(via?.visitor_id ?? null);
    const d = person ? draftFor(person) : null;
    if (d) add(d, { at: g.created_at, kind: "checkout", title: "Opened checkout for a report", detail: g.status, content: { table: "guest_analyses", id: g.id } });
  }
  for (const o of input.orders) {
    const person = personOf(null, o.user_id);
    const d = person ? draftFor(person) : null;
    if (d) add(d, { at: o.created_at, kind: "checkout", title: "Ordered a report", detail: [o.product_sku, o.status].filter(Boolean).join(" · ") || null, content: null });
  }
  for (const p of input.payments) {
    if (p.state !== "paid" && p.state !== "refunded") continue;
    const person = personOf(p.customer, null);
    const d = person ? draftFor(person) : null;
    if (!d) continue;
    add(d, { at: p.at, kind: "payment", title: `${p.state === "paid" ? "Paid" : "Paid, then refunded"} A$${(p.amountCents / 100).toFixed(2)}`, detail: p.product, content: null });
    if (p.state === "paid") {
      d.payments += 1;
      d.paidCents += p.amountCents - p.refundedCents;
    }
  }

  for (const e of input.events) {
    if (e.traffic === "internal" || e.traffic === "bot" || e.qa === "true") continue;
    const person = personOf(null, e.user_id) ?? viaVisitor(e.visitor_id);
    const d = person ? draftFor(person) : null;
    if (!d) continue;
    const at = Date.parse(e.ts);
    if (e.country) d.country = e.country;
    if (e.event_name === "page_view") {
      d.pageViews += 1;
      const source = sourceOf(e);
      // The earliest visit that names a source wins; a direct one only fills the gap.
      const named = source !== "Direct or unknown";
      const cur = d.firstTouch;
      if (!cur || (named && (cur.source === "Direct or unknown" || at < cur.at))) d.firstTouch = { at, source };
      add(d, { at: e.ts, kind: "page", title: `Viewed ${e.path ?? "(unknown page)"}`, detail: [e.device, named ? `from ${source}` : null].filter(Boolean).join(" · ") || null, content: null });
    } else if (e.event_name === "page_engaged") {
      d.seen.push(at);
    } else if (e.event_name === "intake_attempt") {
      // intake_records is the full account of a sent form; the event adds only unsent starts.
      if (e.outcome === "started") add(d, { at: e.ts, kind: "attempt", title: `Started ${inputLabel(e.input_kind)}`, detail: e.surface, content: null });
      else d.seen.push(at);
    } else if (EVENT_TITLE[e.event_name]) {
      add(d, { at: e.ts, kind: "event", title: EVENT_TITLE[e.event_name], detail: null, content: null });
    }
  }

  const now = opts.now.getTime();
  const desc = (a: TimelineEntry, b: TimelineEntry) => Date.parse(b.at) - Date.parse(a.at);
  const customers: CustomerRecord[] = [];
  for (const d of drafts.values()) {
    const seen = d.seen.filter((t) => Number.isFinite(t) && t <= now);
    if (seen.length === 0) continue;
    const first = seen.reduce((a, b) => Math.min(a, b));
    const last = seen.reduce((a, b) => Math.max(a, b));
    const activeDays = new Set(seen.map((t) => sydneyDateKey(new Date(t)))).size;
    customers.push({
      key: customerKey(d.person),
      email: d.email,
      account: Boolean(d.account),
      plan: d.account?.plan ?? null,
      status: activeDays > 1 ? "returning" : now - first <= 30 * DAY_MS ? "new" : "once",
      activeDays,
      firstSeen: new Date(first).toISOString(),
      lastSeen: new Date(last).toISOString(),
      source: d.firstTouch?.source ?? null,
      country: d.country,
      submissions: d.submissions,
      pageViews: d.pageViews,
      payments: d.payments,
      paidCents: d.paidCents,
      timeline: d.entries.sort(desc),
    });
  }
  customers.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.key.localeCompare(b.key));
  return {
    customers,
    unidentified: unidentified.sort(desc),
    hiddenInternal: internal.size,
    sharedBrowsers: [...peopleOfVisitor.values()].filter((s) => s.size > 1).length,
  };
}
