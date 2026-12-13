# G38 — Australian AI & regulatory compliance review of blockid.au (13/12/2026)

Scope: every public legal surface of blockid.au (Terms, Privacy Policy,
disclaimers, legal index, footer, report views, report PDFs) checked against
Australian law and regulator guidance in force on 13 December 2026, and
against what the platform actually does (server location, AI provider
chain, search provider). Not legal advice. Items marked **COUNSEL** need an
Australian lawyer.

## 1. Regulatory landscape (as at 13/12/2026)

| Instrument | Status | Applies to BlockID? |
|---|---|---|
| No standalone AI Act. National AI Plan (2 Dec 2025) dropped the proposed mandatory high-risk AI guardrails; AI is regulated through existing technology-neutral law | In force (policy) | Yes, through the laws below |
| Guidance for AI Adoption (National AI Centre, 21 Oct 2025): 6 essential practices; replaces the 10-guardrail Voluntary AI Safety Standard | Voluntary | Yes, voluntary; adopted in `/legal/ai` §9 |
| AI Safety Institute (DISR, operational early 2026) | Advisory, not a regulator | No direct obligation |
| Privacy Act 1988, APP 1.7–1.9 automated decision-making transparency (POLA Act 2024); OAIC APP 1 Guidelines v2.0 + fact sheet, 30 Sep 2026 | **In force from 10 Dec 2026** | Yes: Privacy clause 2E (v2.4) widened in v2.5 |
| Statutory tort for serious invasions of privacy | In force from 10 Jun 2025 | Low risk; no change needed |
| Children's Online Privacy Code (OAIC) | Registered 10 Dec 2026; start date to be announced | Adult B2B service; clause 2F added |
| Privacy tranche 2 (exposure draft, 31 Aug 2026: "fair and reasonable" test, 72-hour breach notification) | Draft, not law | Watch |
| OAIC guidance on commercially available AI products (Oct 2024) | Guidance | Yes: provider list, minimum data |
| ACL: misleading or deceptive conduct (s18, s29); ACCC Dec 2025 AI snapshot flags "AI washing" | In force | Claims reviewed; limitations stated |
| ACL unfair contract terms (penalties since 9 Nov 2023) | In force | Terms clause 10/11 rebalanced |
| Competition and Consumer Amendment (Unfair Trading Practices) Act 2026: unfair practices ban, drip pricing, subscription traps (online cancellation, trial and renewal rules) | Passed Jul 2026; **commences 1 Jul 2027** | Prepare: see §4 |
| Corporations Act s766B / s911A (financial product advice and AFSL) | In force | **COUNSEL**: see §4 |
| Spam Act 2003 | In force | Consent + unsubscribe already in place |
| Cyber Security Act 2024: ransomware payment reporting (turnover > A$3M, 72 h) | In force since 30 May 2025 | Below threshold today |
| Scams Prevention Framework (banks, telcos, digital platforms designated) | In force 2026 | Not a designated sector |

## 2. Defects found and fixed (deployed with G38)

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | **P0** | Privacy Policy said the database is in Sydney (`ap-southeast-2`). In fact the app server and the self-hosted Supabase database run on a Google Cloud VM in **us-central1 (Iowa, US)**. This breaches APP 1/APP 8 and is misleading under the ACL | Privacy v2.5 clauses 5 and 6 corrected; the test now pins `us-central1` and rejects `ap-southeast-2` |
| 2 | P1 | The AI provider list did not match the configured chain: Groq, Cerebras and SambaNova were listed first, Cerebras and SambaNova have no key, DeepInfra is actually primary, and Brave Search was missing | Clause 5A lists the real order. Switched-off integrations (Cerebras, SambaNova, OpenAI, self-hosted) are named as receiving no data. Brave Search added |
| 3 | P1 | Clause 10 promised prior versions at `/legal/privacy/history`, which was never built | Replaced with the changelog plus "copy on request" |
| 4 | P1 | APP 1.7 disclosure did not cover grant/program matching or investor-thesis matching, both of which decide what a person sees | Added to 2E (EN + VI). Also states that human review on request does not take a result out of scope (OAIC guidance) |
| 5 | P1 | The "not financial advice" disclaimer said Auschain is "not required to hold" an AFSL *because it gives no personal advice*. That reasoning is wrong: general advice also needs an AFSL. The same text applied an "s949A general advice warning", which describes the output as general advice | `/legal/disclaimers` EN + VI rewritten. The new text says the service is designed to give information and analysis about a business, not a recommendation about a financial product, and that Auschain holds no AFSL |
| 6 | P1 | Paid report web view (`/analyze`, `/analyze/[id]`) carried no "AI-generated", "general information" or "human review" notice (the PDF did) | New `AiReportNotice` on both views. PDFs say "AI-generated" (TBR footer, first-analysis disclaimer page) |
| 7 | P2 | Terms cited the wrong statutes: "ACL s31" (s31 is about employment) and "ASIC RG 205" (RG 205 is about credit licensing) | Removed |
| 8 | P2 | Terms named the mediator as the "Australian Institute of Credit Management", which is not a mediation body | Changed to Australian Disputes Centre or Resolution Institute. Added a right to go to a regulator, the OAIC, small claims or a tribunal |
| 9 | P2 | Unilateral variation (UCT grey-list) | Added a pro-rata refund when a customer cancels over a materially adverse change |
| 10 | P2 | Terms called the index the "Startup **Viability** Index" | Corrected to Startup Value Index (Terms, disclaimers EN/VI) |
| 11 | P2 | There was no public statement of how AI is used (Guidance for AI Adoption, practice 4) | New `/legal/ai` AI Transparency Statement, linked from the legal index, footer, sitemap, Privacy 2G and Terms 1A |

Consent versions: `tos` → v2.4-2026-12-13, `privacy` → v2.5-2026-12-13
(registry rows `tos_au_v2_4`, `privacy_au_v2_5` in
`supabase/pending-authority/0485_g38_legal_registry.sql`). Both versions
only correct references or add rights and disclosures, so they take effect
on publication.

## 3. Ops findings (not content)

- `web/.env.runtime` still holds `ANTHROPIC_PROXY_BASE_URL` and a key for a third-party API reseller. The production origin env does not load it, and `ai_provider_keys` is empty, so no customer data goes there today. However, `scripts/qa-live.sh` sources the file. **Founder:** revoke the key and delete both lines. Any third-party proxy would need its own APP 8 disclosure before use.
- OpenRouter forwards requests to upstream hosts. Terms clause 8 promises "we will not use identifiable Customer Data to train third-party foundation models without your express consent". **Check** that the OpenRouter account's data policy excludes providers that train on prompts, or drop OpenRouter from the report chain.

## 4. Open items for counsel and the founder

1. **COUNSEL — AFSL perimeter (highest risk).** Evaluators (investors) get an Investor Score, verdict labels such as "Worth investigating", and valuation ranges for companies whose shares they may buy. ASIC could treat this as general financial product advice (s766B). The disclaimers cannot fix that on their own. Options: get a written opinion; reframe the labels around evidence quality rather than investment merit; become a corporate authorised representative; or apply for an AFSL. Consent-bound texts (`general_advice_warning` v1.0 "General Advice Warning (Corporations Act s949A)") were deliberately **not** changed, because they need a re-consent decision from counsel.
2. **COUNSEL — data residency.** The policy now tells the truth (US hosting). Decide whether to move the database to an Australian region (GCP `australia-southeast1`). That would be a trust advantage for an evaluator-facing product.
3. **Before 1 July 2027 (UTP Act):** check that trial-to-paid reminders, auto-renewal notices, online cancellation (already self-serve), and the display of any surcharge or fee alongside the headline price meet the subscription rules once ACCC guidance is published. Track this in the G-series backlog.
4. **Children's Code:** check the start date and final scope when the OAIC publishes guidance. A sign-up age attestation (18+) may be worth adding.
5. **Privacy tranche 2:** if the bill is introduced, run a gap analysis against the "fair and reasonable" test and the 72-hour breach notification.
6. Review `/legal/ai` by **13 June 2027** (next review date stated on the page).

## 5. Sources

- National AI Plan / existing-laws approach: https://www.abc.net.au/news/2025-12-02/national-artificial-intelligence-plan-growth-existing-laws/106086474
- Guidance for AI Adoption: https://www.industry.gov.au/publications/guidance-for-ai-adoption
- OAIC ADM transparency resources: https://www.oaic.gov.au/news/media-centre/new-resources-on-transparency-for-use-of-ai-and-automated-decision-making
- OAIC commercial AI products guidance: https://www.oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/guidance-on-privacy-and-the-use-of-commercially-available-ai-products
- Children's Online Privacy Code: https://www.oaic.gov.au/privacy/privacy-registers/privacy-codes/childrens-online-privacy-code
- Statutory privacy tort: https://www.oaic.gov.au/privacy/your-privacy-rights/more-privacy-rights/statutory-tort-for-serious-invasions-of-privacy
- UTP Act commencement 1 Jul 2027: https://mccullough.com.au/2026/07/03/unfair-trading-practices-laws-australia-2027/ ; Bills Digest: https://www.aph.gov.au/Parliamentary_Business/Bills_Legislation/bd/bd2526/26bd058
- Privacy tranche 2 exposure draft: https://www.gtlaw.com.au/insights/one-giant-leap-tranche-2-of-privacy-act-reform
- AI washing risk (ACCC snapshot): https://www.minterellison.com/articles/contentious-ai-the-legal-risk-of-ai-washing
- Ransomware payment reporting: https://www.cyber.gov.au/srp/ransomware-payment
- Scams Prevention Framework: https://www.asic.gov.au/regulatory-resources/scams/scams-prevention-framework

## 6. Subscription-law readiness (ACL ss 48B–48F, from 1 July 2027) — added 13/12/2026

Source: Competition and Consumer Amendment (Unfair Trading Practices) Act 2026 (passed July 2026, commences 1 July 2027). The subscription rules protect consumers **and small businesses** (fewer than 100 employees and/or under A$10M turnover, standard-form contracts), which covers almost every BlockID customer. Penalties: the greater of A$100M, 3× the benefit, or 30% of turnover. Sources: [DLA Piper](https://www.dlapiper.com/en/insights/publications/2026/07/australia-introduces-new-unfair-trading-practices-laws), [Allens](https://www.allens.com.au/insights-news/insights/2026/07/australias-new-unfair-trading-practices-regime-what-businesses-need-to-know/), [McCullough (draft bill)](https://mccullough.com.au/2026/02/23/competition-and-consumer-law-unfair-trading-practices-bill/).

| Requirement | Before | Now (shipped) |
|---|---|---|
| s48D pre-contract disclosure: it is a subscription, what you pay, period, renewal, notice period, how to end; legible, prominent and close to where the customer agrees | Review step had price, trial, renewal and cancel lines, but said "at the same price" (wrong given 30-day price notice). Stripe Checkout, where the customer actually agrees, showed nothing | Review step, sign-up form and onboarding say "This is a subscription", no minimum term or notice period, then-current price, cancel online with no reason needed. **Stripe Checkout `custom_text.submit`** carries the key terms next to the Subscribe button (`lib/billing/subscription-key-terms.ts`). `/pricing` names auto-renewal. Terms clause 3 is a key-terms table (v2.5, registry 0487) |
| s48E ongoing notices (regulations not yet made; the draft said before each fixed-term renewal and every 6 months) | Only a T-3d trial e-mail, which showed annual subscribers the monthly price. Terms promised T-1d and day-of reminders that were never sent | Trial reminders at 72 h, 24 h and about 6 h, each using **the exact amount Stripe will charge** (`lib/billing/subscription-charge.ts`); none sent if already cancelling. **Prepared, DRY-RUN:** `/api/cron/subscription-renewal-reminder` (annual about 30 days before renewal; monthly every 182 days) |
| s48F cancellation: easy to find, straightforward, only the steps reasonably necessary; online if sign-up was online | Self-serve and online, but the **exit survey was mandatory** (the EM names mandatory feedback as unlikely to be reasonably necessary). Cancel copy said "no refund", contradicting Terms 3A | Reason **optional** (button enabled from the start, "(optional — you can cancel without answering)"). Copy states the refund policy. No retention offer is shown; buttons are neutral (no confirm-shaming) |
| s28B dark patterns (no misleading urgency, no obstruction) | Trial banner told card-on-file trials to "add a payment method" | Banner now says when the card is charged and that cancelling before then costs nothing. No countdown or scarcity copy on `/pricing` (the Founding-50 countdown component is unused) |
| Trial disclaimer (`/legal/disclaimers`) | Cited "ACL s31" (wrong), said 7 days only, "no refund", and gave a non-existent billing@ mailbox | Rewritten in EN and VI as the subscription key terms; support@ used |

**Founder decisions — resolved 13/12/2026 (founder: "do what you recommend")**
1. **Renewal reminders ON.** `/api/cron/subscription-renewal-reminder` now sends by default (kill switch `SUBSCRIPTION_RENEWAL_REMINDERS=off`), daily `15 23 * * *` (09:15 AEST) in `scripts/crontab.production`, installed. Annual plans get a reminder about 30 days before each renewal with the date and amount; monthly plans get one every 182 days. A dry run on 13/12 found 0 subscribers due. Terms v2.6 (registry 0488) promises it.
2. **s48E regulations are not made yet** (checked 13/12/2026: [Norton Rose Fulbright](https://www.nortonrosefulbright.com/en/knowledge/publications/c7265c0a/fair-warning-new-unfair-trading-practices-laws-to-commence-1-july-2027) and the [Bills Digest](https://www.aph.gov.au/Parliamentary_Business/Bills_Legislation/bd/bd2526/26bd058) say content and timing will be set by regulation). Re-check by 1 April 2027 and align `lib/billing/subscription-reminders.ts` once they are made.
3. **Trial cancellation e-mail.** A trial cancellation already triggered the generic "Your Subscription Has Ended" e-mail (webhook `customer.subscription.deleted`). It now says "Your BlockID free trial is cancelled — no charge" when the subscription ended before `trial_end`. Terms v2.6 clause 3: every cancellation is confirmed by e-mail.
4. **Promotion codes stay on.** Reseller and partner codes use them. The Checkout key terms now say the price is "inc. GST, before any discount shown above", so the stated price is never wrong when a code applies.
5. **Index API checkout** now shows the key terms next to Subscribe, with the amount read from the Stripe price. If the price cannot be read, the session still opens and the review step has shown the same terms. Terms clause 3 lists the Index API correctly as having no trial. Tax settings now match the plan checkout: `automatic_tax`, `tax_id_collection` (ABN) and `billing_address_collection: required`. The Index API prices are `tax_behavior=inclusive`, so the amount does not change.
6. **Price-change notice built.** `lib/billing/price-change-notice.ts` and the manual `/api/cron/price-change-notice` (POST JSON `{planId, newPriceCents, effectiveFrom, send}`). It is dry-run unless `send: true`, refuses an effective date less than 30 days away, and e-mails each subscriber once per change. Runbook: change the Stripe price for new sign-ups → run the dry run → check `sample_subject` and `due` → run with `send: true` → migrate existing subscriptions on or after the effective date. Terms clause 4 also promises an in-product notice: add a billing-page banner for the period before the first price change.
