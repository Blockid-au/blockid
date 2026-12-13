// G38 (2026-12-13): cancelling must not require a reason (ACL s48F from
// 1 July 2027 — only steps reasonably necessary to end the contract).
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ExitSurvey } from "./exit-survey";

describe("ExitSurvey — the reason is optional", () => {
  const html = renderToStaticMarkup(<ExitSurvey onSubmit={() => {}} onCancel={() => {}} />);

  it("says the question is optional", () => {
    expect(html).toContain("optional — you can cancel without answering");
  });

  it("'Cancel my plan' is enabled before any reason is picked", () => {
    const submit = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";
    // The class list carries "disabled:opacity-60"; check the attribute itself.
    expect(submit).not.toMatch(/\sdisabled(=""|\s|>)/);
  });

  it("uses neutral wording — no confirm-shaming", () => {
    expect(html).toContain("Never mind — keep my plan");
    expect(html).toContain("Cancel my plan");
  });
});
