-- 0487_g38_terms_v2_5_registry.sql (G38 subscription readiness, 2026-12-13)
-- Terms of Service v2.5: clause 3 becomes one table of subscription key
-- terms, ready for the subscription rules the Unfair Trading Practices Act
-- 2026 adds to the ACL (ss 48B–48F, in force 1 July 2027): that every paid
-- plan is a subscription, trial length, what you pay and when, renewal, no
-- minimum term or notice period, price-change notice, reminders (72 h /
-- 24 h / ~6 h before a trial ends), online cancellation with an optional
-- reason, what cancelling does, refunds (clause 3A). Adds rights only, so it
-- takes effect immediately. Same pattern as 0471 / 0483 / 0485: insert-only.
-- (0486 is G39's privacy v2.6 row.) DISCLAIMER_VERSIONS.tos points here.
-- Apply:
--   bash scripts/db/apply-migration.sh web/supabase/pending-authority/0487_g38_terms_v2_5_registry.sql

do $$
declare
  tos_body text := 'Use of BlockID.au is governed by our Terms of Service v2.5 (/legal/terms). This is a subscription: every paid plan renews automatically each month or year until you cancel, at the price shown on the review step before you start (in Australian dollars, including GST), with no minimum term and no notice period; self-serve plans start with the free trial published on /pricing (7 days for founder and evaluator plans, 14 days for Intake and Cohort plans), and we e-mail you 3 days, 24 hours and about 6 hours before a trial ends. Cancel online any time from Account → Billing — a reason is optional — and cancelling before the trial ends means nothing is charged; after that you keep access to the end of the paid period. One refund policy (/legal/terms#refunds): a 7-day money-back guarantee on your first monthly subscription payment, no questions asked; a pro-rata refund on annual plans within 14 days of the charge; one-off reports (at the price shown on the review step before you pay), the Startup Package and credit packs are non-refundable once delivered except where the Australian Consumer Law requires; a report bought one at a time that our system cannot produce after its automatic retries is refunded in full automatically; a report that includes a review by the BlockID team, where we offer one, is refunded in full on request while it is still in review; and in all cases your Australian Consumer Law guarantees are not excluded. Reports, scores and valuation ranges are AI-generated general information about a business, not financial product advice of any kind; Auschain PTY LTD does not hold an AFSL; any automated result can be reviewed by a person on request (/legal/ai). Liability is capped at the fees paid in the prior 12 months; you can always complain to a regulator or go to a small-claims court or tribunal; and if you cancel because of a materially adverse change to the Terms you receive a pro-rata refund of prepaid fees.';
begin
  insert into disclaimer_registry (id, version, jurisdiction, kind, effective_from, body_md, hash)
  values ('tos_au_v2_5', '2.5', 'AU', 'tos', timestamptz '2026-12-13 00:00:00+00', tos_body, encode(digest(tos_body, 'sha256'), 'hex'))
  on conflict (id) do nothing;
end $$;

notify pgrst, 'reload schema';
