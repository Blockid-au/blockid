# Privacy v2.7 notice — e-mail draft

**Status: DRAFT, not sent. The founder approves the text and the send.**

- Why: Privacy clause 10 promises at least 14 days' notice of a material
  change, by in-product notice **and** e-mail.
- Send by: **27 December 2026, 00:00 Sydney (26 December, 13:00 UTC)** for the
  10 January 2027 start. The deploy that shows the in-product notice and the
  policy page has the same deadline. If either is later, move
  `PRIVACY_V2_7_EFFECTIVE_AT` (`web/src/lib/legal/privacy-effective.ts`) to at
  least 14 days after the later of the two; `privacy-effective.test.ts` lists
  the texts that move with it.
- To: every account that is not erased. This is a service notice, not
  marketing: it goes to people who opted out of marketing too, and carries no
  offer.
- Send only after the policy page is live, because the links point to it.

---

**Subject:** Our Privacy Policy changes on 10 January 2027

Hi,

We are updating the BlockID Privacy Policy. Version 2.7 takes effect on
10 January 2027. Until then, version 2.6 applies.

What changes from 10 January 2027:

- **What you submit.** We will keep a record of what you send through our
  forms, including a submission that was refused or failed, so we can support
  you and improve the product. We do not record what you type but do not send.
  These records never hold passwords, sign-in codes, access tokens or card
  details. We keep them for 24 months.
- **Visits while you are signed in** will be recorded against your account. We
  keep visit statistics for 180 days.
- **Returning browsers.** If you accept analytics cookies, a cookie will let
  us recognise your browser for up to 13 months and link it to your account or
  email address. If you do not accept them, we do not set it.

Your choices:

- Change your cookie choice with the "Cookie prefs" button on our public pages.
- Download your data or delete your account in Workspace → Settings:
  https://blockid.au/workspace/settings

Read the policy and the before-and-after table:
https://blockid.au/legal/privacy#v2-7

Questions? Write to privacy@blockid.au.

BlockID.au
{{LEGAL_ENTITY.statutoryLine}}
