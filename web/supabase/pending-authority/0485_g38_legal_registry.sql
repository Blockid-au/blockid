-- 0485_g38_legal_registry.sql (G38 AU regulatory sweep, 2026-12-13)
-- Two consent-registry rows, insert-only (same pattern as 0471 / 0483):
--
--   tos_au_v2_4 — Terms v2.4: index named correctly; clause 1 says outputs
--     are not financial product advice of any kind and Auschain holds no
--     AFSL; new clause 1A (AI-generated outputs, human review, /legal/ai);
--     clause 3 drops two wrong statutory references; clause 10 corrects the
--     mediation bodies and adds the regulator / tribunal right; clause 11
--     adds a pro-rata refund on a materially adverse change. Only corrects
--     references and adds rights, so it takes effect immediately.
--
--   privacy_au_v2_5 — Privacy v2.5: hosting corrected to Google Cloud in
--     the United States (the policy had said Sydney); AI provider list
--     matches the configured chain + Brave Search; clause 2E adds grant and
--     investor matching; clause 2F children; clause 2G AI transparency.
--     Describes existing handling (no change in practice), so it takes
--     effect on publication.
--
-- Older rows stay immutable because consent_events reference their hashes.
-- DISCLAIMER_VERSIONS.tos / .privacy (web/src/lib/legal/versions.ts) point
-- at these (id, version) tuples. Apply:
--   bash scripts/db/apply-migration.sh web/supabase/pending-authority/0485_g38_legal_registry.sql

do $$
declare
  tos_body text := 'Use of BlockID.au is governed by our Terms of Service v2.4 (/legal/terms), which include Australian Consumer Law non-excludable guarantees, a limitation of liability capped at the fees paid in the prior 12 months, and one refund policy (/legal/terms#refunds): a 7-day money-back guarantee on your first monthly subscription payment, no questions asked; a pro-rata refund on annual plans within 14 days of the charge; one-off reports (at the price shown on the review step before you pay), the Startup Package and credit packs are non-refundable once delivered except where the Australian Consumer Law requires; a report bought one at a time that our system cannot produce after its automatic retries is refunded in full automatically, without a request, and credits spent on it are returned; a report that includes a review by the BlockID team, where we offer one, is refunded in full on request while it is still in review; and in all cases your Australian Consumer Law guarantees are not excluded. Reports, scores and valuation ranges are AI-generated general information about a business, not financial product advice of any kind; Auschain PTY LTD does not hold an AFSL; any automated result can be reviewed by a person on request (/legal/ai). You can always complain to a regulator or go to a small-claims court or tribunal, and if you cancel because of a materially adverse change to the Terms you receive a pro-rata refund of prepaid fees. Paid plans start with the free trial published on /pricing (7 days for founder and evaluator plans, 14 days for Cohort plans) and cancelling at any time before the trial ends stops the charge.';
  privacy_body text := 'BlockID.au handles personal information in accordance with the Privacy Act 1988 (Cth) and the Australian Privacy Principles. See our Privacy Policy v2.5 (/legal/privacy) for what Money Finder collects and why (eligibility matching only; demographic flags optional), guest purchases, Money Radar emails and how to opt out, startups entered by evaluators and how a founder can claim or ask for removal, investor discoverability, the investor data-room confidentiality acceptance record and engagement telemetry a founder sees, automated decisions and AI analysis (what our programs score or match, the information they may use, and how to ask a person to review or correct a result), children (the service is for adults 18 and over), retention periods per data class, where our records are held (Google Cloud infrastructure in the United States), the AI inference providers and the web-search provider that may receive prompts, search queries and relevant input data under their business terms, cross-border disclosures, and how to raise a complaint with the OAIC. Our AI Transparency Statement is at /legal/ai. Your data belongs to your startup. We store it so every report builds on your own evidence and the AI reasons on your case. Founder-consented access tiers control who sees what.';
begin
  insert into disclaimer_registry (id, version, jurisdiction, kind, effective_from, body_md, hash)
  values ('tos_au_v2_4', '2.4', 'AU', 'tos', timestamptz '2026-12-13 00:00:00+00', tos_body, encode(digest(tos_body, 'sha256'), 'hex'))
  on conflict (id) do nothing;
  insert into disclaimer_registry (id, version, jurisdiction, kind, effective_from, body_md, hash)
  values ('privacy_au_v2_5', '2.5', 'AU', 'privacy', timestamptz '2026-12-13 00:00:00+00', privacy_body, encode(digest(privacy_body, 'sha256'), 'hex'))
  on conflict (id) do nothing;
end $$;

notify pgrst, 'reload schema';
