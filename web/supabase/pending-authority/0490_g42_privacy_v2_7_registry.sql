-- 0490_g42_privacy_v2_7_registry.sql (G42, 2026-12-26) — WRITTEN, NOT APPLIED
-- One consent-registry row, insert-only (same pattern as 0486):
--
--   privacy_au_v2_7 — Privacy v2.7: first-party visit counts, the
--     consent-gated returning-browser cookie, and records of what a visitor
--     submits, with their retention.
--
-- This changes how information is handled, so Privacy clause 10 (14 days'
-- notice of a material change) applies: decide the effective date before
-- applying. If it moves, change it here, in content/legal/privacy-v2.mdx and
-- in DISCLAIMER_VERSIONS.privacy (web/src/lib/legal/versions.ts) together.
--
-- Older rows stay immutable because consent_events reference their hashes.
-- Apply before the deploy that carries v2.7:
--   bash scripts/db/apply-migration.sh web/supabase/pending-authority/0490_g42_privacy_v2_7_registry.sql

do $$
declare
  privacy_body text := 'BlockID.au handles personal information in accordance with the Privacy Act 1988 (Cth) and the Australian Privacy Principles. See our Privacy Policy v2.7 (/legal/privacy) for how we count visits ourselves, the cookie that recognises a returning browser once analytics cookies are accepted, the records we keep of what is submitted through our forms (including submissions that were refused or failed; never passwords, sign-in codes, access tokens or card details), what Money Finder collects and why (eligibility matching only; demographic flags optional), guest purchases, Money Radar emails and how to opt out, startups entered by evaluators and how a founder can claim or ask for removal, investor discoverability, the investor data-room confidentiality acceptance record and engagement telemetry a founder sees, automated decisions and AI analysis (what our programs score or match, the information they may use, and how to ask a person to review or correct a result), children (the service is for adults 18 and over), retention periods per data class, where our records are held (Google Cloud infrastructure in the United States), the AI inference providers that may receive prompts and relevant input data under their business terms, the encyclopedia search service (Wikipedia) that may receive market-research search queries built only from public identifiers, cross-border disclosures, and how to raise a complaint with the OAIC. Our AI Transparency Statement is at /legal/ai. Your data belongs to your startup. We store it so every report builds on your own evidence and the AI reasons on your case. Founder-consented access tiers control who sees what.';
begin
  insert into disclaimer_registry (id, version, jurisdiction, kind, effective_from, body_md, hash)
  values ('privacy_au_v2_7', '2.7', 'AU', 'privacy', timestamptz '2026-12-26 00:00:00+00', privacy_body, encode(digest(privacy_body, 'sha256'), 'hex'))
  on conflict (id) do nothing;
end $$;

notify pgrst, 'reload schema';
