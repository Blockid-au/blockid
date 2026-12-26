// Colocated test for /legal/[doc] — pins what T0275 made true of the ONE
// privacy policy: it renders from content/legal/privacy-v2.mdx, lists the
// AI provider chain the platform actually runs, carries the founder-approved
// data principle verbatim, says nothing about model training, and exposes
// the `#security` anchor the site footer deep-links.
//
// The marketing shell mounts NavV2 → LocaleSwitcher → useRouter(), which
// throws outside an app-router context, so it is mocked to a pass-through.

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/components/marketing/marketing-shell", () => ({
  MarketingShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import LegalDocPage, { generateMetadata } from "./page";

async function render(doc: string): Promise<string> {
  const el = await LegalDocPage({ params: Promise.resolve({ doc }) });
  return renderToStaticMarkup(el);
}

const DATA_PRINCIPLE =
  "Your data belongs to your startup. We store it so every report builds on your own evidence and the AI reasons on your case. Founder-consented access tiers control who sees what.";

describe("/legal/privacy — the one privacy policy (T0275)", () => {
  it("renders version 2.7, published 26 December 2026 and effective 17 January 2027", async () => {
    const html = await render("privacy");
    expect(html).toContain("This version 2.7 takes effect on");
    expect(html).toContain("Last updated: 26 December 2026");
    expect(html).toContain("17 January 2027");
    expect(html).not.toContain("This version 2.6 takes effect on");
    expect(html).not.toContain("This version 2.5 takes effect on");
    expect(html).not.toContain("This version 2.4 takes effect on");
    expect(html).not.toContain("This version 2.3 takes effect on");
    expect(html).not.toContain("This version 2.2 takes effect on");
    expect(html).not.toContain("This version 2.1 takes effect on");
  });

  it("v2.3 (S21-A review): lists the investor data-room NDA acceptance + engagement records with their retention rows", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/Investor data-room records/);
    expect(html).toMatch(/data_room_nda_acceptances/);
    expect(html).toMatch(/data_room_engagement/);
    expect(html).toMatch(/Life of the data room \+ <strong[^>]*>7 years<\/strong>/);
    expect(html).toMatch(/<strong[^>]*>12 months<\/strong> from the event/);
    expect(html).toContain("v2.3 — effective 12 September 2026");
  });

  it("keeps the Auschain entity line (legal/billing entity — not the marketing brand)", async () => {
    const html = await render("privacy");
    expect(html).toContain("Auschain PTY LTD");
    expect(html).toContain("ACN 659 615 111");
    expect(html).toContain("ABN 79 659 615 111");
    expect(html).not.toContain("PhD");
  });

  it("lists the configured AI providers in the order ai-client.ts REPORT_PROVIDER_ORDER tries them (G38)", async () => {
    const html = await render("privacy");
    const clause5A = html.slice(html.indexOf('id="ai-providers"'), html.indexOf("6. Overseas disclosure"));
    const order = ["DeepInfra, Inc.", "Google LLC", "Anthropic, PBC", "Groq, Inc.", "OpenRouter, Inc."];
    const idx = order.map((name) => clause5A.indexOf(name));
    for (const i of idx) expect(i).toBeGreaterThan(-1);
    for (let i = 1; i < idx.length; i += 1) {
      expect(idx[i]!, `${order[i]} after ${order[i - 1]}`).toBeGreaterThan(idx[i - 1]!);
    }
  });

  it("says prompts and relevant input data may be transmitted to those providers under their business terms", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/prompts and the relevant input\s+data/);
    expect(html).toMatch(/under their business\s+terms/);
  });

  it("carries the founder-approved data principle verbatim", async () => {
    const html = await render("privacy");
    // The renderer escapes `'` as &#39;.
    expect(html).toContain(DATA_PRINCIPLE.replace(/'/g, "&#39;"));
  });

  it("says nothing about model training either way", async () => {
    const html = await render("privacy");
    expect(html).not.toMatch(/\btrain(ing|ed|s)?\b/i);
  });

  it("no longer lists Vercel and states the real hosting: Google Cloud in the United States, not Sydney (G38)", async () => {
    const html = await render("privacy");
    expect(html).not.toContain("Vercel");
    expect(html).not.toContain("ap-southeast-2");
    expect(html).toContain("us-central1");
    expect(html).toMatch(/Google Cloud infrastructure in the <strong[^>]*>United\s+States<\/strong>/);
  });

  it("v2.5 (G38) / v2.6 (G39): switched-off providers receive no data, Wikimedia replaces Brave, clauses 2F/2G exist", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/Those connections are switched\s+off today and receive no data/);
    expect(html).toContain("Wikimedia Foundation, Inc.");
    // Brave is named only where its removal is recorded (intro + changelog) — never as a recipient.
    expect(html).not.toMatch(/<strong>Brave/);
    expect(html).toContain("v2.6 — effective 14 December 2026");
    expect(html).toContain('id="children"');
    expect(html).toContain("Children&#39;s Online Privacy Code");
    expect(html).toContain('id="ai-transparency"');
    expect(html).toContain('<a href="/legal/ai"');
    expect(html).toMatch(/grant and program matches/);
    expect(html).toMatch(/investor matches/);
    // Only the v2.5 changelog may name the never-published history page.
    expect(html.slice(0, html.indexOf('id="changelog"'))).not.toContain("/legal/privacy/history");
    expect(html).toContain("v2.5 — effective 13 December 2026");
  });

  it("v2.7 (G42): says what a visit row holds, when the returning-browser cookie is set, and what a submission record keeps", async () => {
    const html = await render("privacy");
    expect(html).toContain('id="cookies"');
    // The before / after table: the page is cached, so its text names the day and holds on both sides of it.
    expect(html).toContain('id="v2-7"');
    expect(html).toMatch(/until 17 January\s+2027, version 2\.6 applies/);
    expect(html).toMatch(/Until the new practices start<\/th>.*Once they start \(17 January 2027 at the earliest\)<\/th>/);
    expect(html).toContain('href="/legal/privacy#v2-7"');
    expect(html).toContain("blockid_vid");
    expect(html).toContain("We set no analytics cookie");
    expect(html).toContain("Global Privacy Control");
    expect(html).toMatch(/record what you type but do not send/);
    expect(html).toMatch(/never hold\s+passwords, sign-in codes, access tokens, or card details/);
    expect(html).toContain("Download my data");
    expect(html).not.toMatch(/Account → Export/);
  });

  it("exposes the #security anchor the site footer links to, and the other named anchors", async () => {
    const html = await render("privacy");
    expect(html).toContain('id="security"');
    expect(html).toContain('id="ai-providers"');
    expect(html).toContain('id="your-data"');
    // The `{#anchor}` suffix never leaks into visible text.
    expect(html).not.toContain("{#");
  });

  it("is canonical at /legal/privacy", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ doc: "privacy" }) });
    expect(meta.alternates?.canonical).toBe("https://blockid.au/legal/privacy");
  });
});

describe("/legal/privacy v2.2 — Money Finder + Evaluator data (S14-A)", () => {
  it("exposes the three new clause anchors and the changelog", async () => {
    const html = await render("privacy");
    for (const id of ["money-finder", "evaluator-data", "investor-discoverability", "changelog"]) {
      expect(html, id).toContain(`id="${id}"`);
    }
    expect(html).toContain("2B. Money Finder");
    expect(html).toContain("2C. Startups entered by evaluators");
    expect(html).toContain("2D. Investor discoverability");
  });

  it("says demographic flags are optional and used only for eligibility", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/Demographic flags are optional and are used only for\s+eligibility/);
    expect(html).toMatch(/women-led, First Nations-owned, regional/);
    expect(html).toMatch(/never shown to an investor or\s+evaluator/);
  });

  it("covers guest purchases (price-neutral since G35): email + Stripe, no card number, tokenised link", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/Money Finder report \(at the price shown\s+before you pay\) without an account/);
    expect(html).not.toMatch(/report for A\$3 without an\s+account/);
    expect(html).toMatch(/do <strong[^>]*>not<\/strong> store your card number/);
    expect(html).toMatch(/random access token/);
  });

  it("names the Money Radar email category and both opt-out routes", async () => {
    const html = await render("privacy");
    expect(html).toContain('<strong class="font-semibold text-primary">Money Radar</strong>');
    expect(html).toMatch(/Workspace → Notifications → Preferences/);
    expect(html).toMatch(/unsubscribe link in any Radar email/);
    expect(html).toMatch(/30, 14, or 3 days away/);
  });

  it("explains the calendar-feed token and how to rotate it", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/feed URL contains a secret token/);
    expect(html).toMatch(/mint a new token/);
  });

  it("covers evaluator-entered startups: indirect collection, claim, consent tiers, removal route", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/APP 3\.6, APP 5\.2/);
    expect(html).toMatch(/one-time claim link/);
    expect(html).toContain("<em>attributed only</em>");
    expect(html).toContain("<em>reports shared</em>");
    expect(html).toContain("<em>full mentor</em>");
    expect(html).toMatch(/whether or not you have a BlockID\s+account/);
    expect(html).toContain("privacy&#64;blockid.au");
    expect(html).toContain("/contact?topic=legal");
    expect(html).toMatch(/tell the evaluator that\s+we have done so/);
  });

  it("covers investor discoverability: opt-in, off by default, email never shown", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/<strong[^>]*>off by default<\/strong>/);
    expect(html).toMatch(/Your email address is never shown to founders/);
  });

  it("adds a retention row for every new table, each with an 'or on request' fallback", async () => {
    const html = await render("privacy");
    for (const cell of [
      "project_grant_profiles",
      "funding_matches",
      "email_drips",
      "Startups entered by evaluators, evaluation reports, and batches",
      "Evaluator invitation and claim tokens",
      "Investor preferences and discoverability flag",
      "Calendar-feed token",
      "Dashboard layout and notification preferences",
      "Money Finder reports (guest purchase)",
    ]) {
      expect(html, cell).toContain(cell);
    }
    expect((html.match(/or on request/g) ?? []).length).toBeGreaterThanOrEqual(7);
  });

  it("keeps the provider chain untouched and names the new inputs that may reach it", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/including any demographic flag you have ticked/);
    expect(html).toMatch(/notes the\s+evaluator entered together with public information/);
    expect(html).toMatch(/sends no personal information anywhere/);
  });

  it("changelog lists the v2.2 changes and keeps v2.1 / v2.0 history", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/v2\.2 — effective 11 September 2026/);
    expect(html).toMatch(/v2\.1 — effective 10 September 2026/);
    expect(html).toMatch(/v2\.0 — effective 30 July 2026/);
  });

  it("renders the retention table as a real <table>, not a run-on paragraph", async () => {
    const html = await render("privacy");
    expect(html).toContain('<th scope="col"');
    expect(html).toContain("<td");
    expect(html).not.toContain("|---|");
    expect(html).not.toMatch(/<p[^>]*>\| Data class/);
  });

  it("joins wrapped list items so bold spans that cross a line break still close", async () => {
    const html = await render("privacy");
    expect(html).toMatch(
      /<li[^>]*>Export a machine-readable copy of your account data — [^<]* from <strong[^>]*>Workspace → Settings → Download my data<\/strong>/,
    );
    // No raw markdown survives into visible text.
    const visible = html.replace(/<[^>]+>/g, " ");
    expect(visible).not.toMatch(/\*\*|\|/);
  });
});

// QA-3 commercial audit (2026-09-12): ONE Terms of Service, ONE refund
// policy. The legacy short-form /terms page (cooling-off + unused-credit
// refund) is deleted and 301s here; the pricing FAQ promise ("7-day
// money-back, no questions asked") is now the Terms clause 3A.
describe("/legal/terms v2.5 — the one refund policy (QA-3, Pricing v5 G35, G37, G38)", () => {
  it("renders version 2.6, effective 13 December 2026, and retires /terms", async () => {
    const html = await render("terms");
    expect(html).toContain("This version 2.6 takes effect on");
    expect(html).toContain("13 December 2026");
    expect(html).not.toContain("This version 2.5 takes effect on");
    expect(html).not.toContain("This version 2.2 takes effect on");
    expect(html).not.toContain("This version 2.1 takes effect on");
    expect(html).not.toContain("This version 2.0 replaces");
    expect(html).toMatch(/previously\s+published at <code[^>]*>\/terms<\/code>/);
  });

  it("exposes the #refunds, #trial and #changelog anchors the footer and FAQ deep-link", async () => {
    const html = await render("terms");
    expect(html).toContain('id="refunds"');
    expect(html).toContain('id="trial"');
    expect(html).toContain('id="changelog"');
    expect(html).not.toContain("{#");
  });

  it("clause 3A states the customer-favourable, ACL-compliant policy the FAQ promises", async () => {
    const html = await render("terms");
    expect(html).toContain("3A. Cancellation and refunds");
    expect(html).toMatch(/7-day money-back, no questions\s+asked/);
    expect(html).toMatch(/within 3 business days/);
    expect(html).toMatch(/Annual plans — pro-rata within 14\s+days/);
    expect(html).toMatch(/non-refundable once\s+delivered/);
    expect(html).toMatch(/except where the ACL requires/);
    expect(html).toMatch(/Australian Consumer Law guarantees are never excluded/);
    // v2.2 (G35): flag-neutral — no fixed one-off price, and a reviewed
    // (Verified) report still in review is refunded in full on request.
    expect(html).toMatch(/price shown on the review step before you\s+pay/);
    expect(html).toMatch(/full refund at any time while that report is still in review/);
    // v2.3 (G37 D31): a paid report that cannot be produced is refunded automatically.
    expect(html).toMatch(/A paid report we cannot produce — automatic full refund/);
    expect(html).toMatch(/refund the full amount to your original payment method\s+automatically/);
    const clause3A = html.slice(html.indexOf("3A. Cancellation and refunds"), html.indexOf('id="changelog"'));
    expect(clause3A).not.toContain("A$3");
    // The v2.0 "refunds only where the ACL requires" sentence is gone.
    expect(html).not.toMatch(/provided only where required\s+by the non-excludable/);
  });

  it("clause 3 trial copy matches plans.csv: 7 days founder/evaluator, 14 days Intake/Cohort, nothing charged if cancelled before the trial ends", async () => {
    const html = await render("terms");
    expect(html).toMatch(/<strong[^>]*>7 days<\/strong> on founder and evaluator plans/);
    expect(html).toMatch(/<strong[^>]*>14 days<\/strong> on Intake and Cohort plans/);
    expect(html).toMatch(/Before the trial ends: the subscription stops and nothing is charged/);
    expect(html).not.toMatch(/end of day 7/);
  });

  it("G38 v2.5: clause 3 is a table of subscription key terms (ACL ss 48D–48F readiness)", async () => {
    const html = await render("terms");
    const clause3 = html.slice(html.indexOf("3. Subscriptions: key terms"), html.indexOf("3A. Cancellation and refunds"));
    expect(clause3).toMatch(/<table/);
    for (const s of [
      "is a subscription",
      "Minimum term and notice",
      "None. You do not have to give notice to cancel",
      "3 days, 24 hours, and about 6 hours before a trial ends",
      "A short question about why you are leaving is optional",
      "Stripe Billing Portal",
      "At least 30 days&#39; notice",
    ]) expect(clause3, s).toContain(s);
    // v2.6: renewal reminders are promised now that the cron sends.
    expect(clause3).toContain("Annual plans: by e-mail about 30 days before each renewal");
    expect(clause3).toContain("Monthly plans: by e-mail at least every 6 months");
    expect(clause3).toContain("nothing has been or will be charged");
    expect(clause3).toContain("The Index API and plans sold by quote");
    expect(html).toContain("v2.6 — effective 13 December 2026");
    expect(html).toContain("v2.5 — effective 13 December 2026");
  });

  it("keeps the Auschain entity line and the changelog history", async () => {
    const html = await render("terms");
    expect(html).toContain("Auschain PTY LTD");
    expect(html).toContain("ABN 79 659 615 111");
    expect(html).toMatch(/v2\.2 — effective 20 October 2026/);
    expect(html).toMatch(/v2\.1 — effective 12 September 2026/);
    expect(html).toMatch(/v2\.0 — effective 30 July 2026/);
  });

  it("is canonical at /legal/terms", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ doc: "terms" }) });
    expect(meta.alternates?.canonical).toBe("https://blockid.au/legal/terms");
  });
});

// Release QA-1 #16 (2026-09-12): /legal/disclaimers rendered six <h1>s and
// /legal/privacy + /legal/terms two each — the MarketingHero title plus every
// `# Title` in the MDX. The renderer now demotes a document's own `#` to h2.
describe("/legal/* — exactly one <h1> per page (release QA-1 #16)", () => {
  for (const doc of ["terms", "privacy", "ai", "disclaimers", "mentor-access-policy"] as const) {
    it(`/legal/${doc} has one <h1> (the hero) and the document title(s) render as <h2>`, async () => {
      const html = await render(doc);
      const h1s = html.match(/<h1\b/g) ?? [];
      expect(h1s.length, `${doc} h1 count`).toBe(1);
      // The MDX `# …` line is still present as a heading, one level down.
      expect(html).toMatch(/<h2[^>]*class="mt-6 text-3xl font-bold tracking-tight text-primary sm:text-4xl"/);
    });
  }

  it("disclaimers: every concatenated document title is an h2 (five -en.mdx files today)", async () => {
    const html = await render("disclaimers");
    const docTitles = html.match(/<h2[^>]*class="mt-6 text-3xl[^"]*"/g) ?? [];
    const files = readdirSync(join(process.cwd(), "content", "legal", "disclaimers")).filter((f) => f.endsWith("-en.mdx"));
    expect(files.length).toBeGreaterThanOrEqual(5);
    expect(docTitles.length).toBe(files.length);
  });
});

describe("/legal/privacy v2.4 — automated decisions and AI analysis (APP 1.7, G34)", () => {
  it("has the clause 2E heading in English and Vietnamese, with anchors and a changelog entry", async () => {
    const html = await render("privacy");
    expect(html).toContain('id="automated-decisions"');
    expect(html).toContain('id="automated-decisions-vi"');
    expect(html).toContain("2E. Automated decisions and AI analysis");
    expect(html).toContain("2E (Tiếng Việt). Quyết định tự động và phân tích AI");
    expect(html).toContain("v2.4 — effective 26 September 2026");
  });

  it("names what is scored automatically and the personal information it may use", async () => {
    const html = await render("privacy");
    for (const s of ["Startup Value Index (SVI)", "Investor Score", "evidence confidence", "meeting labels and verdict bands", "valuation range"]) {
      expect(html, s).toContain(s);
    }
    expect(html).toMatch(/Founder and team details\s+supplied by you/);
    expect(html).toMatch(/the documents you upload/);
    expect(html).toMatch(/sources you choose to connect/);
  });

  it("says outputs are general information evaluators may rely on — not advice", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/general information only/);
    expect(html).toMatch(/not financial,\s+investment, legal, or tax advice/);
    expect(html).toMatch(/may\s+rely on these results/);
  });

  it("links methodology, calibration, corrections and contact as real same-site links", async () => {
    const html = await render("privacy");
    for (const href of ["/methodology", "/methodology/calibration", "/vi/methodology", "/vi/methodology/calibration", "/workspace/evidence/corrections", "/contact?topic=legal"]) {
      expect(html, href).toContain(`<a href="${href}"`);
    }
    // No markdown link syntax leaks into the visible text.
    expect(html).not.toMatch(/\]\(\//);
  });

  it("routes human review through the corrections workflow and the entity's privacy contact", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/reviewed by a person/);
    expect(html).toMatch(/A member of our team reviews every correction/);
    expect(html).toContain("privacy&#64;blockid.au");
    expect(html).toMatch(/responsible for these\s+decisions is Auschain PTY LTD \(ABN 79 659 615 111\)/);
    expect(html).not.toContain("{{LEGAL_ENTITY");
  });

  it("carries the approved Vietnamese data-principle sentence in the Vietnamese twin", async () => {
    const html = await render("privacy");
    expect(html).toMatch(/Dữ liệu của bạn thuộc về\s+startup của bạn/);
  });
});

describe("G38 (2026-12-13) — AU regulatory sweep: Terms v2.4 and the AI Transparency Statement", () => {
  it("terms: correct index name, AI clause 1A, no wrong statutory references, regulator + tribunal right, adverse-change refund", async () => {
    const html = await render("terms");
    expect(html).not.toContain("Viability");
    expect(html).toContain("Startup Value Index (SVI)");
    expect(html).toContain('id="ai"');
    expect(html).toMatch(/1A\. AI-generated outputs/);
    // The v2.4 changelog names what was removed; the clauses themselves must not.
    const body = html.slice(0, html.indexOf('id="changelog"'));
    expect(body).not.toMatch(/ACL s31/);
    expect(body).not.toMatch(/RG 205/);
    expect(body).not.toMatch(/Credit\s+Management/);
    expect(html).toMatch(/Resolution Institute/);
    expect(html).toMatch(/small-claims court/);
    expect(html).toMatch(/materially adverse/);
    expect(html).toMatch(/does not hold an Australian Financial Services\s+Licence/);
  });

  it("/legal/ai renders the statement: accountability, limits, human review, the six practices and the law table", async () => {
    const html = await render("ai");
    expect(html).toContain("AI Transparency Statement");
    expect(html).toContain("Auschain PTY LTD");
    expect(html).not.toContain("{{LEGAL_ENTITY");
    for (const s of [
      "1. Who is accountable",
      "3. What the AI does not do",
      "4. Human oversight and how to challenge a result",
      "6. Known limitations",
      "Guidance for AI Adoption",
      "APP 1.7–1.9",
      "Children&#39;s Online Privacy Code",
      "Maintain human control",
    ]) expect(html, s).toContain(s);
    for (const href of ["/legal/privacy", "/legal/privacy#ai-providers", "/methodology", "/methodology/calibration", "/workspace/evidence/corrections", "/contact?topic=legal"]) {
      expect(html, href).toContain(`<a href="${href}"`);
    }
    expect(html).toMatch(/<table/);
    expect(html).not.toMatch(/\]\(\//);
  });

  it("/legal/ai is canonical and indexable", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ doc: "ai" }) });
    expect(meta.alternates?.canonical).toBe("https://blockid.au/legal/ai");
  });

  it("disclaimers: no longer claims an AFSL is 'not required' nor self-applies the s949A warning", async () => {
    const html = await render("disclaimers");
    expect(html).not.toMatch(/not required to\s+hold/);
    expect(html).not.toMatch(/s949A general advice warning/);
    expect(html).not.toContain("Viability");
  });
});
