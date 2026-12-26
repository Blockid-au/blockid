// G42-C — did an expected event actually HAPPEN, according to our own
// `analytics_events` table? The weekly GA4 audit used to call every event
// GA4 had not seen "missing", so a quiet week looked like a broken pipeline
// (15 of 17 on 2026-12-21). With the first-party count beside the GA4 count
// each event gets one verdict:
//
//   arrived        GA4 has it
//   not_delivered  a customer did it, the server should have mirrored it, GA4
//                  has nothing — the only verdict that is a defect
//   consent_gated  a customer did it, only the browser tag reports it, and
//                  Consent Mode is denied until the visitor accepts
//   did_not_occur  no customer did it in the range
//   browser_only   never stored first-party; GA4 is the only witness, so its
//                  absence proves nothing
//   unverified     analytics_events could not be read
//
// QA accounts, internal accounts, bots and rows whose account has since been
// erased (the live-QA suite erases its accounts) do not count as customers.

import { isNonCustomerRow, shouldMirrorToGa4 } from "./ga4-mirror";

export type Ga4EventVerdict = "arrived" | "not_delivered" | "consent_gated" | "did_not_occur" | "browser_only" | "unverified";

export interface OccurrenceRow {
  event_name: string;
  source: string;
  user_id: string | null;
  consent_granted: boolean;
  params: Record<string, unknown>;
  /** The account is a BlockID one (@blockid.au). */
  internal?: boolean;
}

export interface OccurrenceReader {
  /** Rows of the named events in [from, to). */
  events(names: readonly string[], from: string, to: string): Promise<OccurrenceRow[]>;
  /** Human first-party page views in [from, to) whose path matches any SQL LIKE pattern; all of them when omitted. */
  humanPageViews(from: string, to: string, patterns?: readonly string[]): Promise<number>;
}

/**
 * Events only the browser tag sends, with the pages they can fire on: no
 * human view of the page means the event cannot have happened. An empty list
 * = no page to check against.
 */
export const BROWSER_ONLY_EVENTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  hero_variant_shown: ["/", "/vi"],
  funding_preview: ["/funding", "/vi/funding"],
  funding_paywall_hit: ["/funding", "/vi/funding"],
  evaluator_pricing_viewed: ["/pricing", "/vi/pricing"],
  evaluator_checklist_viewed: ["/workspace/evaluations%"],
  compare_viewed: ["/compare%", "/vi/compare%"],
  funding_directory_viewed: ["/funding/grants%", "/funding/programs%"],
});

/** Server emitters that always know the account, so a null `user_id` means it was erased. */
const ACCOUNT_BOUND: ReadonlySet<string> = new Set([
  "dossier_view",
  "assessment_submitted",
  "tbr_share_created",
  "funding_report_paid",
  "evaluator_trial_started",
]);

export function isCustomerOccurrence(row: OccurrenceRow): boolean {
  if (row.internal || isNonCustomerRow(row.params)) return false;
  if (row.user_id === null && row.source === "server") {
    if (typeof row.params?.user_id === "string" || ACCOUNT_BOUND.has(row.event_name)) return false;
  }
  return true;
}

export interface Ga4EventFinding {
  event: string;
  verdict: Ga4EventVerdict;
  /** Hits in GA4. */
  ga4: number;
  /** Customer rows in analytics_events; null = not stored there / not readable. */
  occurred: number | null;
  /** Rows left out: QA, internal, bot or erased account. */
  excluded: number;
}

/** One verdict per expected event. `rows` null = analytics_events unreadable. */
export function classifyEvents(input: {
  expected: readonly string[];
  seen: Readonly<Record<string, number>>;
  rows: readonly OccurrenceRow[] | null;
  /** event → human views of its pages; absent = first-party page views were not recorded in the range. */
  pageViews?: Readonly<Record<string, number>>;
}): Ga4EventFinding[] {
  return input.expected.map((event) => {
    const ga4 = input.seen[event] ?? 0;
    const browserOnly = event in BROWSER_ONLY_EVENTS;
    const own = browserOnly || !input.rows ? null : input.rows.filter((r) => r.event_name === event);
    const customers = own?.filter(isCustomerOccurrence) ?? null;
    const base = { event, ga4, occurred: customers?.length ?? null, excluded: own && customers ? own.length - customers.length : 0 };
    if (ga4 > 0) return { ...base, verdict: "arrived" };
    if (browserOnly) return { ...base, verdict: input.pageViews?.[event] === 0 ? "did_not_occur" : "browser_only" };
    if (!customers) return { ...base, verdict: "unverified" };
    if (customers.length === 0) return { ...base, verdict: "did_not_occur" };
    if (customers.some(shouldMirrorToGa4)) return { ...base, verdict: "not_delivered" };
    return { ...base, verdict: "consent_gated" };
  });
}

/** Names worth reading from analytics_events for this expected list. */
export function storedEventNames(expected: readonly string[]): string[] {
  return expected.filter((e) => !(e in BROWSER_ONLY_EVENTS));
}

const PAGE = 1000;

/** Production reader (service role, SELECT only); null when Supabase is not configured. */
export async function supabaseOccurrenceReader(): Promise<OccurrenceReader | null> {
  const { getSupabaseAdmin } = await import("@/lib/supabase");
  const admin = getSupabaseAdmin();
  if (!admin) return null;
  return {
    async events(names, from, to) {
      const out: OccurrenceRow[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await admin
          .from("analytics_events")
          .select("event_name, source, user_id, consent_granted, params, app_users(email)")
          .in("event_name", [...names])
          .gte("ts", from)
          .lt("ts", to)
          .order("id")
          .range(offset, offset + PAGE - 1);
        if (error) throw new Error(`analytics_events: ${error.message}`);
        for (const r of (data ?? []) as unknown as Array<OccurrenceRow & { app_users: { email: string | null } | null }>) {
          out.push({
            event_name: r.event_name,
            source: r.source ?? "server",
            user_id: r.user_id,
            consent_granted: r.consent_granted === true,
            params: r.params ?? {},
            internal: /@blockid\.au$/i.test(r.app_users?.email ?? ""),
          });
        }
        if ((data ?? []).length < PAGE) return out;
      }
    },
    async humanPageViews(from, to, patterns) {
      let total = 0;
      for (const pattern of patterns ?? ["%"]) {
        const { count, error } = await admin
          .from("analytics_events")
          .select("id", { count: "exact", head: true })
          .eq("event_name", "page_view")
          .eq("source", "web")
          .eq("params->>traffic", "human")
          .like("params->>path", pattern)
          .gte("ts", from)
          .lt("ts", to);
        if (error) throw new Error(`analytics_events page_view: ${error.message}`);
        total += count ?? 0;
      }
      return total;
    },
  };
}
