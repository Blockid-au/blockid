-- 0489_g42_customer_identities_intake_records.sql (G42 § 5, 2026-12-26)
-- WRITTEN, NOT APPLIED. The founder approved exactly these two tables on
-- 26/12/2026 (docs/plans/g42-real-traffic-full-review-2026-12-25.md § 5); back
-- up first. This file creates them and nothing else: the analytics_events
-- index and the erase_account() change are in 0491, awaiting approval.
--
-- 1. customer_identities — which account / e-mail a consented browser id
--    (cookie blockid_vid) belongs to. One row per (visitor, account, e-mail).
-- 2. intake_records — every submission at an entry point, including refused
--    and failed ones, with the fields the visitor submitted (content, at most
--    64 KB). A successful run points at analyses / guest_analyses instead.
--
-- Neither table has an FK on purpose: a customer's submission must never fail,
-- or be lost, because of a race with a deleted account. RLS on, service_role
-- only. The app writes nothing here until G42_IDENTITY_CAPTURE=on, and never
-- before 17 January 2027 (lib/analytics/identity.ts identityCaptureOn); it
-- works unchanged without the tables.
-- Retention: lib/privacy/retention.ts (24 months; identities from last_seen_at).
-- Erasure: lib/privacy/erase-visitor-records.ts, with or without 0491.
--
-- Apply (a session with prod DB write):
--   bash scripts/db/apply-migration.sh web/supabase/pending-authority/0489_g42_customer_identities_intake_records.sql
-- Verify: SELECT relname, relrowsecurity FROM pg_class
--           WHERE relname IN ('customer_identities', 'intake_records');  -- both t
-- Rollback: DROP TABLE public.intake_records, public.customer_identities;

BEGIN;

-- ─── tables ──────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.customer_identities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id    uuid NOT NULL,
  user_id       uuid,
  email         text CHECK (email = lower(email) AND length(email) <= 254),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_identities_link_uq UNIQUE NULLS NOT DISTINCT (visitor_id, user_id, email)
);
CREATE INDEX IF NOT EXISTS customer_identities_user_idx ON public.customer_identities (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_identities_email_idx ON public.customer_identities (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_identities_last_seen_idx ON public.customer_identities (last_seen_at);

CREATE TABLE IF NOT EXISTS public.intake_records (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  surface           text NOT NULL,
  input_kind        text NOT NULL,
  outcome           text NOT NULL CHECK (outcome IN ('started', 'submitted', 'rejected', 'failed', 'completed')),
  reason            text,
  visitor_id        uuid,
  user_id           uuid,
  email             text CHECK (email = lower(email) AND length(email) <= 254),
  session_id        text,
  content           jsonb CHECK (octet_length(content::text) <= 65536),
  analysis_id       uuid,
  guest_analysis_id uuid,
  traffic           text NOT NULL CHECK (traffic IN ('human', 'bot', 'internal'))
);
CREATE INDEX IF NOT EXISTS intake_records_created_idx ON public.intake_records (created_at DESC);
CREATE INDEX IF NOT EXISTS intake_records_user_idx ON public.intake_records (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS intake_records_email_idx ON public.intake_records (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS intake_records_visitor_idx ON public.intake_records (visitor_id) WHERE visitor_id IS NOT NULL;

ALTER TABLE public.customer_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intake_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_identities, public.intake_records FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_identities, public.intake_records TO service_role;

DROP POLICY IF EXISTS customer_identities_service ON public.customer_identities;
CREATE POLICY customer_identities_service ON public.customer_identities FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS intake_records_service ON public.intake_records;
CREATE POLICY intake_records_service ON public.intake_records FOR ALL TO service_role USING (true) WITH CHECK (true);

COMMENT ON TABLE public.customer_identities IS 'G42: consented browser id (cookie blockid_vid) linked to an account / submitted e-mail. An e-mail here is as typed, not verified. Service role only; 24 months since last_seen_at.';
COMMENT ON TABLE public.intake_records IS 'G42: what a visitor submitted at each entry point, including refused and failed tries. Service role only; 24 months. Opening content in admin writes audit_events.';
COMMENT ON COLUMN public.intake_records.content IS 'Submitted fields only (description, URL, file name, extracted deck text, form fields). Never passwords, sign-in codes, tokens or card data (lib/analytics/intake-records.ts). NULL when a successful run points at analyses / guest_analyses.';

COMMIT;

NOTIFY pgrst, 'reload schema';
