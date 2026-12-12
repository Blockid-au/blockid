-- 0481_guest_analyses_description_input.sql (G37 Lane A item 3, 12/12/2026)
--
-- The one-off Full Business Report (A$9.99, payg_enabled) can be bought from a
-- TYPED DESCRIPTION, not only a pitch deck or a website URL
-- (docs/plans/g37-one-time-full-report-2026-12-12.md). POST
-- /api/guest-analysis/create-order stores the validated text in
-- `input_value` (TEXT, unbounded) with `input_type = 'description'`; the
-- runner hands it to the same `analyzeInput` → ReportV2 job as /api/intake.
--
-- Additive only: widens the 20260825 CHECK from ('pitch_file','website_url')
-- to include 'description'. Every existing row satisfies the new CHECK, and a
-- release without G37 never writes the new value, so it is safe for every
-- retained release. Idempotent (DROP IF EXISTS + ADD).
--
-- Code tolerates it missing: create-order answers a typed-description order
-- with 503 `description_unavailable` on the CHECK violation (23514) and the
-- deck / website paths are untouched.
--
-- Apply (founder / main session):
--   bash scripts/db/apply-migration.sh web/supabase/pending-authority/0481_guest_analyses_description_input.sql
-- Renumber if 0481 is taken by a parallel lane.

begin;

alter table public.guest_analyses
  drop constraint if exists guest_analyses_input_type_check;

alter table public.guest_analyses
  add constraint guest_analyses_input_type_check
  check (input_type in ('pitch_file', 'website_url', 'description'));

comment on column public.guest_analyses.input_value is
  'URL (website_url), storage path (pitch_file) or the typed description (description, G37 — max 20,000 chars, validated by lib/guest-analysis/description.ts).';

commit;

notify pgrst, 'reload schema';
