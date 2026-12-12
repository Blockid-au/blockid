-- 0483_terms_v2_3_registry.sql (G37 Lane A, D31, 2026-12-12)
-- Terms of Service v2.3 — clause 3A only (docs/plans/g37-one-time-full-report-2026-12-12.md):
--   * NEW right: where we sell a report one at a time (the Full Business
--     Report) and it cannot be produced after the automatic retries, the
--     full amount is refunded to the original payment method automatically,
--     without a request (lib/guest-analysis/full-settle.ts), and credits
--     spent on such a run are returned;
--   * everything in v2.2 is kept (price shown on the review step,
--     non-refundable once delivered except where the ACL requires, reviewed
--     report refundable while in review "where we offer one");
--   * ACL non-excludable guarantees (clause 5) are never excluded.
-- Every other clause, the entity line and the liability cap are unchanged.
-- v2.3 only adds rights, so (like v2.1 / v2.2) it takes effect immediately.
--
-- Same pattern as 0346 / 0471 / 0477: insert-only, DO NOTHING on conflict.
-- Older rows (tos_au_v1, tos_au_v2_1, tos_au_v2_2) stay immutable because
-- consent_events rows reference their hashes. DISCLAIMER_VERSIONS.tos
-- (web/src/lib/legal/versions.ts) points at this (id, version) tuple.
--
-- NOT APPLIED. Kept in pending-authority/ (schemaDigest rule); the main
-- session applies it before the G37 deploy:
--   bash scripts/db/apply-migration.sh web/supabase/pending-authority/0483_terms_v2_3_registry.sql
-- (or: docker exec -i supabase-db psql -U postgres -d postgres < this file)

do $$
declare
  body text := 'Use of BlockID.au is governed by our Terms of Service v2.3 (/legal/terms), which include Australian Consumer Law non-excludable guarantees, a limitation of liability capped at the fees paid in the prior 12 months, and one refund policy (/legal/terms#refunds): a 7-day money-back guarantee on your first monthly subscription payment, no questions asked; a pro-rata refund on annual plans within 14 days of the charge; one-off reports (at the price shown on the review step before you pay), the Startup Package and credit packs are non-refundable once delivered except where the Australian Consumer Law requires; a report bought one at a time that our system cannot produce after its automatic retries is refunded in full automatically, without a request, and credits spent on it are returned; a report that includes a review by the BlockID team, where we offer one, is refunded in full on request while it is still in review; and in all cases your Australian Consumer Law guarantees are not excluded. Paid plans start with the free trial published on /pricing (7 days for founder and evaluator plans, 14 days for Cohort plans) and cancelling at any time before the trial ends stops the charge.';
begin
  insert into disclaimer_registry (id, version, jurisdiction, kind, effective_from, body_md, hash)
  values (
    'tos_au_v2_3',
    '2.3',
    'AU',
    'tos',
    timestamptz '2026-12-12 00:00:00+00',
    body,
    encode(digest(body, 'sha256'), 'hex')
  )
  on conflict (id) do nothing;
end $$;

notify pgrst, 'reload schema';
