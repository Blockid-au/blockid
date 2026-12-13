import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AiReportNotice } from "./ai-report-notice";

describe("AiReportNotice (G38)", () => {
  const html = renderToStaticMarkup(<AiReportNotice />);

  it("labels the report AI-generated, general information, not financial product advice, no AFSL", () => {
    expect(html).toContain("AI-generated report.");
    expect(html).toContain("not financial product advice");
    expect(html).toContain("Auschain PTY LTD does not hold an Australian");
    expect(html).toContain("can contain errors");
  });

  it("offers human review and links the AI statement and disclaimers", () => {
    expect(html).toContain("reviewed by a person");
    for (const href of ["/contact?topic=legal", "/legal/ai", "/legal/disclaimers"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain('data-testid="ai-report-notice"');
  });
});
