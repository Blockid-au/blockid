-- 0480_g37_leads_followup.sql — G37 Lane D (12/12/2026, decision D36).
--
-- P1 fix: `/api/admin/leads` has read and written `leads.status` / `leads.notes`
-- since the CRO sales pipeline shipped, but `leads` (0001) only ever had
-- id, email, source, payload, created_at — so the admin list was always empty
-- and every status save failed. This adds the follow-up columns the contact /
-- demo form and the `/admin/leads` inbox use:
--
--   status        new | contacted | demo_booked | qualified | won | lost | spam
--   notes         admin free text
--   topic         the contact-form topic (demo / sales / legal …)
--   interest      demo | content | report | partnership | other
--   name          the submitter's name (was only inside payload)
--   follow_up_at  when the admin plans the next touch
--   consent_at    express marketing consent ticked on the form (Spam Act 2003)
--   consent_method where it was given (contact_form …); the wording version
--                 stays in payload.consent_version + email_preferences
--   updated_at
--
-- Backfill topic / name / interest from payload. Existing rows (QA / test
-- junk included) are NOT re-labelled: the inbox hides sources / addresses
-- matching the qa/test patterns by default (lib/leads/model.ts isTestLead).
--
-- Additive + idempotent (ADD COLUMN IF NOT EXISTS, constraints re-created by
-- name, backfill only fills NULLs). Service role only, like 0001: RLS on, no
-- policies, anon / authenticated revoked. `name` is new PII on a row that
-- erase_account() already anonymises by email — see the README open item
-- (the erasure map entry is not re-emitted here).
--
-- Code tolerates it missing: /api/lead retries the insert without the new
-- columns on 42703 / PGRST204 and keeps everything in payload; the inbox
-- reads payload when the columns are absent.

BEGIN;

ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS status         text NOT NULL DEFAULT 'new';
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS notes          text;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS topic          text;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS interest       text;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS name           text;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS follow_up_at   timestamptz;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS consent_at     timestamptz;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS consent_method text;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS updated_at     timestamptz DEFAULT now();

-- Backfill from payload before the CHECKs, only where still NULL.
UPDATE public.leads
   SET topic = left(lower(btrim(payload->>'topic')), 32)
 WHERE topic IS NULL
   AND jsonb_typeof(payload->'topic') = 'string'
   AND btrim(payload->>'topic') <> '';

UPDATE public.leads
   SET name = left(btrim(payload->>'name'), 120)
 WHERE name IS NULL
   AND jsonb_typeof(payload->'name') = 'string'
   AND btrim(payload->>'name') <> '';

UPDATE public.leads
   SET interest = CASE
         WHEN lower(payload->>'interest') IN ('demo','content','report','partnership','other')
           THEN lower(payload->>'interest')
         WHEN topic IN ('demo','pilot') THEN 'demo'
         WHEN topic = 'sales'           THEN 'report'
         WHEN topic = 'partnership'     THEN 'partnership'
         WHEN topic = 'press'           THEN 'content'
         ELSE 'other'
       END
 WHERE interest IS NULL
   AND (topic IS NOT NULL OR jsonb_typeof(payload->'interest') = 'string');

UPDATE public.leads SET updated_at = created_at WHERE updated_at IS NULL;

ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_status_check
  CHECK (status IN ('new','contacted','demo_booked','qualified','won','lost','spam'));

ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_interest_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_interest_check
  CHECK (interest IS NULL OR interest IN ('demo','content','report','partnership','other'));

ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_consent_method_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_consent_method_check
  CHECK (consent_method IS NULL OR consent_method ~ '^[a-z][a-z0-9_]{0,39}$');

CREATE INDEX IF NOT EXISTS leads_status_created_idx ON public.leads (status, created_at DESC);

-- Same posture as 0001: the server uses the service role; the browser never
-- reads leads. RLS on with no policies, no anon / authenticated grants.
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.leads FROM anon, authenticated;
GRANT ALL ON public.leads TO service_role;

COMMENT ON COLUMN public.leads.status IS 'Follow-up stage (G37 0480): new|contacted|demo_booked|qualified|won|lost|spam.';
COMMENT ON COLUMN public.leads.consent_at IS 'Express marketing consent ticked on the form (Spam Act 2003). Wording version in payload.consent_version.';

COMMIT;

NOTIFY pgrst, 'reload schema';
