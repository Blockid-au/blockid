// Colocated vitest for the account erasure map (S24-B).
//
// Pins: every FK in the live-schema fixture is classified exactly once (an
// unmapped or stale table fails), nullable-only rules for detach / nullRef,
// the append-only ledgers are never written, the financial ledgers the
// policy keeps for 7 years are never deleted, the dependency order the RPC
// relies on, and migration 0348 carries the VALUES blocks rendered from this
// map verbatim (TypeScript ↔ SQL parity) plus the service_role-only grants
// and the tombstone columns.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/app_users_fks.json";
import {
  ERASURE_MAP,
  CASCADE_ERASURE_COVERAGE,
  NON_FK_EXTRAS,
  PROJECT_DETACHES,
  TOMBSTONE_NULL_COLUMNS,
  entryKey,
  orderedEntries,
  summariseErasureMap,
  tombstoneEmail,
} from "./erasure-map";
import {
  DETACH_BEGIN,
  DETACH_END,
  EXTRAS_BEGIN,
  EXTRAS_END,
  ERASURE_MIGRATION_DIR,
  ERASURE_MIGRATION_FILE,
  MAP_BEGIN,
  MAP_END,
  extractBlock,
  parseMapBlock,
  renderDetachBlock,
  renderExtrasBlock,
  renderMapBlock,
} from "./erasure-sql";

const MIGRATION = path.resolve(__dirname, "..", "..", "..", "supabase", ERASURE_MIGRATION_DIR, ERASURE_MIGRATION_FILE);
const sql = readFileSync(MIGRATION, "utf8");

type Fk = { constraint: string; table: string; column: string; on_delete: string; not_null: boolean };
const fks = fixture.fks as Fk[];
const fkByKey = new Map(fks.map((f) => [`${f.table}.${f.column}`, f]));

describe("erasure map ↔ live-schema fixture", () => {
  it("fixture includes the reviewed 0447 seven cascade-covered FKs plus the 150-FK production baseline (129 live + the three 0393 investor FKs + the 0405 intake FK + the 0406 feedback-letter FK + the four 0417 claims/evidence_records/claim_versions FKs + the 0416 pilot_orders FK + the two 0422 intake_templates/cohort_snapshots FKs + the two 0418 corrections FKs + the four 0423 cohort overrides/members FKs + the two 0427 startup_outcomes FKs + the 0473 team_members FK + the three 0474 Verified-review reviewer FKs)", () => {
    expect(fixture.referenced).toBe("public.app_users(id)");
    expect(fks.length).toBe(160);
    expect(fixture.count).toBe(fks.length);
    const by = fks.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.on_delete]: (acc[f.on_delete] ?? 0) + 1 }), {});
    expect(by).toEqual({ CASCADE: 93, "NO ACTION": 21, "SET NULL": 40, RESTRICT: 6 });
  });

  it("every FK is mapped exactly once and nothing stale is mapped", () => {
    const keys = [...ERASURE_MAP.map(entryKey), ...CASCADE_ERASURE_COVERAGE.map(entryKey)];
    const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
    expect(dupes).toEqual([]);
    const unmapped = [...fkByKey.keys()].filter((k) => !keys.includes(k));
    expect(unmapped, "FK referencing app_users with no erasure decision").toEqual([]);
    const stale = keys.filter((k) => !fkByKey.has(k));
    expect(stale, "map entry with no matching FK in the fixture").toEqual([]);
    expect(ERASURE_MAP.length + CASCADE_ERASURE_COVERAGE.length).toBe(fks.length);
  });


  it("0447 authority child coverage points to a real deletion entry without adding direct deletes", () => {
    expect(CASCADE_ERASURE_COVERAGE).toHaveLength(7);
    for (const child of CASCADE_ERASURE_COVERAGE) {
      expect(ERASURE_MAP.find(entry => entryKey(entry) === child.via)?.mode).toBe("delete");
      expect(ERASURE_MAP.some(entry => entryKey(entry) === entryKey(child))).toBe(false);
      expect(child.scope).toBe("blockid_owned_analysis");
      expect(fkByKey.get(entryKey(child))).toMatchObject({ on_delete: "NO ACTION", not_null: true });
    }
    const authoritySql = readFileSync(path.resolve(__dirname, "..", "..", "..", "supabase", "migrations", "0447_reanalysis_authority.sql"), "utf8");
    expect(authoritySql).toContain("owned_analysis_id uuid REFERENCES public.analyses(id) ON DELETE CASCADE");
    expect(authoritySql).toContain("REFERENCES public.reanalysis_report_associations(id, actor_user_id, site) ON DELETE CASCADE");
    expect(authoritySql).toContain("REFERENCES public.reanalysis_wallet_grants(id, association_id, actor_user_id, wallet_id) ON DELETE CASCADE");
  });

  it("detach and nullRef only target nullable columns; immutable only the append-only ledgers", () => {
    for (const e of ERASURE_MAP) {
      const fk = fkByKey.get(entryKey(e))!;
      if (e.mode === "detach" || e.nullRef) expect(fk.not_null, `${entryKey(e)} is NOT NULL — cannot be nulled`).toBe(false);
      if (e.immutable) expect(e.mode).toBe("anonymise");
      if (e.nullRef) expect(e.mode).toBe("anonymise");
      expect(e.note.length).toBeGreaterThan(10);
    }
    const immutable = ERASURE_MAP.filter((e) => e.immutable).map(entryKey).sort();
    expect(immutable).toEqual(["app_user_audit_log.user_id", "reseller_audit_log.actor_user_id", "reseller_audit_log.subject_user_id"]);
  });

  it("RESTRICT / NOT NULL ledgers are never deleted — the tombstone keeps them valid", () => {
    const mustKeep = [
      "credit_transactions.user_id",
      "usage_logs.user_id",
      "coupon_redemptions.user_id",
      "referral_events.referrer_id",
      "referral_events.referred_id",
      "referrals.referrer_id",
      "revenue_events.user_id",
      "checkout_session_reseller_commissions.founder_id",
      "reseller_credit_grants.target_user_id",
      "report_orders.user_id",
      "startup_package_purchases.user_id",
      "app_user_audit_log.user_id",
      "reseller_audit_log.actor_user_id",
      "consent_events.user_id",
      "consents.grantor_user_id",
      "share_packages.owner_user_id",
      "valuation_certificates.user_id",
    ];
    for (const k of mustKeep) {
      const e = ERASURE_MAP.find((x) => entryKey(x) === k);
      expect(e, k).toBeDefined();
      expect(e!.mode, k).toBe("anonymise");
    }
    // Every RESTRICT FK is anonymise (kept) — RESTRICT rows cannot be cascaded away.
    for (const f of fks.filter((x) => x.on_delete === "RESTRICT")) {
      expect(ERASURE_MAP.find((e) => entryKey(e) === `${f.table}.${f.column}`)!.mode, `${f.table}.${f.column}`).toBe("anonymise");
    }
  });

  it("the actor pointers the task lists are detached", () => {
    for (const k of [
      "app_users.referred_by",
      "app_users.verified_by",
      "secondary_offers.reviewed_by",
      "evidence_versions.created_by",
      "reseller_notes.author_user_id",
      "svi_dimension_evidence.verified_by_user_id",
      "revocations.revoked_by_user_id",
      "equity_requests.reviewer_id",
      "corrections.submitted_by",
      "corrections.resolved_by",
    ]) {
      expect(ERASURE_MAP.find((e) => entryKey(e) === k)!.mode, k).toBe("detach");
    }
  });

  it("credentials go first, detaches before deletes, NO ACTION children before parents, parents last", () => {
    const ord = orderedEntries();
    const pos = (k: string) => ord.findIndex((e) => entryKey(e) === k);
    expect(ord[0].order).toBe(10);
    for (const k of ["sessions.user_id", "api_keys.user_id", "svi_api_keys.user_id", "webhook_endpoints.user_id", "oauth2_tokens.subject_user_id"]) {
      expect(ord.find((e) => entryKey(e) === k)!.order).toBe(10);
    }
    const lastDetach = Math.max(...ord.filter((e) => e.mode === "detach").map((e) => ord.indexOf(e)));
    const firstDelete = Math.min(...ord.filter((e) => e.mode === "delete" && e.order >= 20).map((e) => ord.indexOf(e)));
    expect(lastDetach).toBeLessThan(firstDelete);
    expect(pos("compliance_s708_certs.user_id")).toBeLessThan(pos("dataroom_files.user_id"));
    expect(pos("dataroom_files.user_id")).toBeLessThan(pos("user_source_folders.user_id"));
    for (const p of ["idea_evaluations.user_id", "equity_splits.user_id", "funding_plans.user_id"]) expect(pos("founder_packs.user_id")).toBeLessThan(pos(p));
    expect(pos("valuation_certificates.user_id")).toBeLessThan(pos("startup_score_history.user_id"));
    for (const parent of ["projects.user_id", "data_rooms.user_id", "evidence.owner_user_id"]) {
      expect(ord.find((e) => entryKey(e) === parent)!.order).toBe(40);
    }
    expect(pos("evidence_versions.created_by")).toBeLessThan(pos("evidence.owner_user_id"));
    // ledgers after everything the cascades could touch
    expect(Math.min(...ord.filter((e) => e.mode === "anonymise" && e.order === 50).map((e) => ord.indexOf(e)))).toBeGreaterThan(pos("projects.user_id"));
  });

  it("summary matches the classification", () => {
    const s = summariseErasureMap();
    expect(s.entries).toBe(153);
    expect(s.delete + s.anonymise + s.detach).toBe(153);
    expect(s).toMatchObject({ delete: 87, anonymise: 35, detach: 31, immutable: 3, tables: 133 });
    expect(s.project_detaches).toBe(PROJECT_DETACHES.length);
    expect(s.non_fk_extras).toBe(NON_FK_EXTRAS.length);
  });

  it("tombstone address carries no PII and non-FK extras name a scrub when anonymising", () => {
    expect(tombstoneEmail("u", "abc")).toBe("deleted+abc@erased.blockid.au");
    for (const x of NON_FK_EXTRAS) {
      if (x.mode === "anonymise") expect(x.scrub, x.table).toBeTruthy();
      expect(["email", "user_id", "account", "email_hash", "email_sha256"]).toContain(x.by);
    }
    expect(NON_FK_EXTRAS.map((x) => x.table)).toContain("magic_links");
    // Live QA 2026-09-13: the cap-table / dividend register is account_id-keyed
    // with no FK and mixed ids → covered by the 'account' mode, in dependency
    // order (share_transactions before shareholders / share_classes), and the
    // RPC must carry the matching CASE branch.
    const acct = NON_FK_EXTRAS.filter((x) => x.by === "account").map((x) => x.table);
    expect(acct).toEqual(["dividend_records", "share_transactions", "shareholders", "share_classes"]);
    expect(sql).toMatch(/WHEN v_step\.keyed = 'account'/);
    expect(sql).toMatch(/%I::text IN \(SELECT id::text FROM public\.svi_accounts WHERE lower\(email\) = %L OR project_id IN/);
    for (const d of PROJECT_DETACHES) expect(["projects", "svi_accounts"]).toContain(d.parent);
  });

  it("G34 DC09: address-keyed rows the FK walk misses are deleted by e-mail (email_preferences with user_id NULL, svi_notifications)", () => {
    const byEmail = (t: string) => NON_FK_EXTRAS.find((x) => x.table === t && x.by === "email");
    expect(byEmail("email_preferences")).toMatchObject({ column: "email", mode: "delete" });
    expect(byEmail("svi_notifications")).toMatchObject({ column: "email", mode: "delete" });
    // the FK entry for email_preferences stays alongside it
    expect(ERASURE_MAP.some((e) => e.table === "email_preferences" && e.column === "user_id" && e.mode === "delete")).toBe(true);
    // each (table, column) extra is listed once
    const keys = NON_FK_EXTRAS.map((x) => `${x.table}.${x.column}.${x.by}`);
    expect(new Set(keys).size).toBe(keys.length);
    // the RPC skips an extra whose table / column is absent live, so a missing svi_notifications.email cannot fail an erasure
    expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM information_schema\.columns/);
    expect(sql).toMatch(/'table_or_column_missing'/);
  });

  it("G37 D36: lead / investor-interest rows lose name, message, notes and consent stamp, not only the address", () => {
    const extra = (t: string, c: string) => NON_FK_EXTRAS.find((x) => x.table === t && x.column === c && x.by === "email");
    const leads = extra("leads", "email");
    expect(leads).toMatchObject({ mode: "anonymise" });
    for (const frag of ["email = {anon_email}", "name = NULL", "notes = NULL", "payload = '{}'::jsonb", "consent_at = NULL", "consent_method = NULL"]) {
      expect(leads!.scrub, frag).toContain(frag);
    }
    // aggregate funnel columns are kept on purpose
    for (const kept of ["topic", "interest", "status", "source"]) expect(leads!.scrub).not.toMatch(new RegExp(`\\b${kept} =`));
    const tbr = extra("tbr_leads", "investor_email");
    expect(tbr).toMatchObject({ mode: "anonymise" });
    for (const frag of ["investor_email = {anon_email}", "investor_name = NULL", "investor_firm = NULL", "investor_role = NULL", "message = NULL"]) {
      expect(tbr!.scrub, frag).toContain(frag);
    }
    expect(extra("contact_unlock_requests", "founder_email")).toMatchObject({ mode: "anonymise", scrub: "founder_email = {anon_email}" });
    // the re-emission refuses to run before 0480 created the scrubbed columns
    expect(sql).toMatch(/0491 requires pending-authority\/0480_g37_leads_followup\.sql first/);
  });

  it("G37 F2-3: guest orders lose the typed description, file name and report — claimed (FK) AND unclaimed (by e-mail)", () => {
    const fk = ERASURE_MAP.find((e) => e.table === "guest_analyses" && e.column === "user_id");
    const byEmail = NON_FK_EXTRAS.find((x) => x.table === "guest_analyses" && x.column === "email" && x.by === "email");
    expect(fk).toMatchObject({ mode: "anonymise", nullRef: true });
    expect(byEmail).toMatchObject({ mode: "anonymise" });
    for (const scrub of [fk!.scrub!, byEmail!.scrub!]) {
      for (const frag of ["email = {anon_email}", "input_value = ''", "input_filename = NULL", "report_data = NULL", "report_pdf_url = NULL", "resume_token = NULL"]) {
        expect(scrub, frag).toContain(frag);
      }
      // the payment facts are the 7-year financial record
      for (const kept of ["stripe_session_id", "stripe_payment_intent", "amount_paid_aud_cents", "paid_amount_aud_cents", "status"]) {
        expect(scrub).not.toMatch(new RegExp(`\\b${kept} =`));
      }
    }
    // input_value is NOT NULL live — never set to NULL
    expect(fk!.scrub).not.toMatch(/input_value = NULL/);
    // the re-emission refuses to run when a scrubbed guest_analyses column is missing
    expect(sql).toMatch(/0491: guest_analyses is missing a column/);
  });
});

describe("G42: visits, submissions and browser ids", () => {
  it("both tables go by account and by address, and visit rows lose the browser id", () => {
    const extras = NON_FK_EXTRAS.filter((x) => ["intake_records", "customer_identities"].includes(x.table));
    expect(extras.map((x) => [x.table, x.by, x.mode])).toEqual([
      ["intake_records", "user_id", "delete"],
      ["intake_records", "email", "delete"],
      ["customer_identities", "user_id", "delete"],
      ["customer_identities", "email", "delete"],
    ]);
    expect(ERASURE_MAP.find((e) => entryKey(e) === "analytics_events.user_id")!.scrub).toContain("params - 'visitor_id'");
  });

  it("rows known only by the person's own browser id go before the links are deleted; a shared browser is left alone", () => {
    const own = sql.indexOf("── 1b · rows known only by the person's own browser id");
    expect(own).toBeGreaterThan(sql.indexOf("END erasure-map"));
    expect(own).toBeLessThan(sql.indexOf("BEGIN non-fk-extras"));
    expect(sql).toMatch(/o\.user_id IS DISTINCT FROM p_user_id/);
  });

  it("0489 creates the two approved tables and nothing else; the rest waits in 0491", () => {
    const tables = readFileSync(path.resolve(path.dirname(MIGRATION), "0489_g42_customer_identities_intake_records.sql"), "utf8").replace(/^--.*$/gm, "");
    expect(tables.match(/CREATE TABLE IF NOT EXISTS public\.\w+/g)).toHaveLength(2);
    expect(tables).not.toMatch(/FUNCTION|TRIGGER/);
    expect(new Set(tables.match(/public\.\w+/g))).toEqual(
      new Set(["public.customer_identities", "public.intake_records"]),
    );
    expect(sql.replace(/^--.*$/gm, "")).not.toMatch(/CREATE TABLE/);
    expect(sql).toMatch(/0491 requires pending-authority\/0489/);
  });

  it("both tables are service-role only and capped at 64 KB of content", () => {
    const sql = readFileSync(path.resolve(path.dirname(MIGRATION), "0489_g42_customer_identities_intake_records.sql"), "utf8");
    for (const t of ["customer_identities", "intake_records"]) {
      expect(sql).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toMatch(new RegExp(`CREATE POLICY ${t}_service ON public\\.${t} FOR ALL TO service_role`));
    }
    expect(sql).toContain("REVOKE ALL ON public.customer_identities, public.intake_records FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("octet_length(content::text) <= 65536");
  });
});

describe("erasure migration ↔ map parity", () => {
  it("carries the three generated VALUES blocks verbatim", () => {
    expect(extractBlock(sql, MAP_BEGIN, MAP_END)).toBe(renderMapBlock());
    expect(extractBlock(sql, DETACH_BEGIN, DETACH_END)).toBe(renderDetachBlock());
    expect(extractBlock(sql, EXTRAS_BEGIN, EXTRAS_END)).toBe(renderExtrasBlock());
  });

  it("the SQL block parses back to the same 153 entries", () => {
    const parsed = parseMapBlock(extractBlock(sql, MAP_BEGIN, MAP_END)!);
    expect(parsed.length).toBe(153);
    const ord = orderedEntries();
    parsed.forEach((p, i) => {
      const e = ord[i];
      expect(`${p.table}.${p.column}`).toBe(entryKey(e));
      expect(p.mode).toBe(e.mode);
      expect(p.order).toBe(e.order);
      expect(p.opts).toBe(e.immutable ? "immutable" : e.nullRef ? "nullref" : null);
      expect(p.scrub).toBe(e.scrub ?? null);
    });
  });

  it("is SECURITY DEFINER, service_role only, one transaction, and tombstones the row", () => {
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.erase_account\(p_user_id uuid, p_dry_run boolean DEFAULT true\)/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = public, pg_temp/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.erase_account\(uuid, boolean\) FROM PUBLIC/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.erase_account\(uuid, boolean\) FROM anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.erase_account\(uuid, boolean\) TO service_role/);
    expect(sql).toMatch(/'service_role'\)\s+THEN\s+RAISE EXCEPTION 'erase_account: service_role only'/);
    expect(sql.trim().startsWith(`-- ${ERASURE_MIGRATION_FILE}`)).toBe(true);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toMatch(/NOTIFY pgrst, 'reload schema'/);
    // tombstone
    expect(sql).toMatch(/'deleted\+' \|\| v_hash \|\| '@erased\.blockid\.au'/);
    expect(sql).toMatch(/display_name\s+= 'Deleted user'/);
    expect(sql).toMatch(/erased_at\s+= now\(\)/);
    for (const col of TOMBSTONE_NULL_COLUMNS) {
      expect(sql, col).toMatch(new RegExp(`^\\s+${col}\\s+= NULL,?$`, "m"));
    }
    // grace-period columns
    for (const col of ["deletion_requested_at", "deletion_reason", "deletion_cancel_token_hash", "deletion_reauth_token_hash", "deletion_reauth_expires_at", "erased_at"]) {
      expect(sql).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS ${col}`));
    }
    // dry-run never writes: every mutating EXECUTE sits under NOT p_dry_run
    const writes = sql.match(/EXECUTE format\('(DELETE|UPDATE)/g) ?? [];
    expect(writes.length).toBeGreaterThanOrEqual(6);
    expect((sql.match(/IF NOT p_dry_run/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });
});
