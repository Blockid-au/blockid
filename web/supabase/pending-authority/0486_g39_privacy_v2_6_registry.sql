-- 0486_g39_privacy_v2_6_registry.sql (G39, 2026-12-14)
-- One consent-registry row, insert-only (same pattern as 0471 / 0483 / 0485):
--
--   privacy_au_v2_6 — Privacy v2.6: Brave Search removed as a recipient;
--     market research now lets a DeepInfra model choose the public pages to
--     read and may search Wikipedia (Wikimedia Foundation, United States)
--     with public identifiers only (company name, website, sector, country,
--     likely competitors). Removes a recipient and narrows what is sent, so
--     it takes effect on publication.
--
-- Older rows stay immutable because consent_events reference their hashes.
-- DISCLAIMER_VERSIONS.privacy (web/src/lib/legal/versions.ts) points at
-- this (id, version) tuple. Apply:
--   bash scripts/db/apply-migration.sh web/supabase/pending-authority/0486_g39_privacy_v2_6_registry.sql

do $$
declare
  privacy_body text := 'BlockID.au handles personal information in accordance with the Privacy Act 1988 (Cth) and the Australian Privacy Principles. See our Privacy Policy v2.6 (/legal/privacy) for what Money Finder collects and why (eligibility matching only; demographic flags optional), guest purchases, Money Radar emails and how to opt out, startups entered by evaluators and how a founder can claim or ask for removal, investor discoverability, the investor data-room confidentiality acceptance record and engagement telemetry a founder sees, automated decisions and AI analysis (what our programs score or match, the information they may use, and how to ask a person to review or correct a result), children (the service is for adults 18 and over), retention periods per data class, where our records are held (Google Cloud infrastructure in the United States), the AI inference providers that may receive prompts and relevant input data under their business terms, the encyclopedia search service (Wikipedia) that may receive market-research search queries built only from public identifiers, cross-border disclosures, and how to raise a complaint with the OAIC. Our AI Transparency Statement is at /legal/ai. Your data belongs to your startup. We store it so every report builds on your own evidence and the AI reasons on your case. Founder-consented access tiers control who sees what.';
begin
  insert into disclaimer_registry (id, version, jurisdiction, kind, effective_from, body_md, hash)
  values ('privacy_au_v2_6', '2.6', 'AU', 'privacy', timestamptz '2026-12-14 00:00:00+00', privacy_body, encode(digest(privacy_body, 'sha256'), 'hex'))
  on conflict (id) do nothing;
end $$;

notify pgrst, 'reload schema';
