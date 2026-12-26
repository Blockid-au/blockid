# Privacy v2.7 notice — e-mail draft

**Status: DRAFT, not sent. The founder approves the text and the send.**

- Why: Privacy clause 10 promises at least 14 days' notice of a material
  change, by in-product notice **and** e-mail.
- Send by: **3 January 2027, 00:00 Sydney (2 January, 13:00 UTC)** to start on
  17 January 2027. The policy page and the in-product notice must be live first.
- Sending late does not break the promise, because nothing starts by itself.
  If it goes out later, put a day at least 14 days after sending in the
  subject and in "What changes from" below. The policy says "at the earliest"
  and stays true.
- After sending, and not before the day the e-mail names: set
  `G42_IDENTITY_CAPTURE=on` in `web/.env` and restart. The code refuses to start
  before 17 January 2027 but **cannot know whether the e-mail was sent**.
- The in-product notice disappears 30 days after 17 January 2027. If the
  e-mail goes out after that, extend `NOTICE_ENDS_MS`
  (`web/src/components/legal/privacy-update-notice.tsx`) and deploy first. Do
  not move the policy date once it has passed: v2.7 would stop being current.
- To: every account that is not erased. This is a service notice, not
  marketing: it goes to people who opted out of marketing too, and carries no
  offer.
- Send only after the policy page is live, because the links point to it.

---

**Subject:** Our Privacy Policy changes on 17 January 2027

Hi,

We are updating the BlockID Privacy Policy. Version 2.7 takes effect on
17 January 2027. Until then, version 2.6 applies.

What changes from 17 January 2027:

- **What you submit.** We will keep a record of what you send through our
  forms, including a submission that was refused or failed, so we can support
  you and improve the product. We do not record what you type but do not send.
  These records never hold passwords, sign-in codes, access tokens or card
  details. We keep them for 24 months.
- **Visits while you are signed in** will be recorded against your account. We
  keep visit statistics for 180 days.
- **Returning browsers.** If you accept it, a cookie will let us recognise your
  browser for up to 13 months and link it to your account or email address. If
  you accepted analytics cookies before our banner mentioned this, we will ask
  you first.

Your choices:

- Change your cookie choice with the "Cookie prefs" button on our public pages.
- Download your data or delete your account in Workspace → Settings:
  https://blockid.au/workspace/settings

Read the policy and the before-and-after table:
https://blockid.au/legal/privacy#v2-7

Questions? Write to privacy@blockid.au.

BlockID.au
{{LEGAL_ENTITY.statutoryLine}}
