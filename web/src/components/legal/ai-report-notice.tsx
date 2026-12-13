// AiReportNotice — G38 (2026-12-13, AU regulatory sweep). One compact
// notice under every AI-generated report view on the web (/analyze live
// flow and /analyze/[id]): the report is AI-generated, is general
// information (not financial product advice; no AFSL), and any result can
// be reviewed by a person. The PDFs already carry the same statement; the
// web view had none. Display only — records no consent.
//
// Server-safe (no hooks), so it renders inside client and server trees.

import Link from "next/link";
import { LEGAL_ENTITY } from "@/lib/site/legal-entity";
import { cn } from "@/lib/utils";

export interface AiReportNoticeProps {
  className?: string;
}

export function AiReportNotice({ className }: AiReportNoticeProps) {
  return (
    <aside
      aria-label="About this AI-generated report"
      data-testid="ai-report-notice"
      className={cn(
        "rounded-xl border border-line-subtle bg-surface-sunken px-4 py-3 text-xs leading-relaxed text-secondary",
        className,
      )}
    >
      <p>
        <strong className="font-semibold text-primary">AI-generated report.</strong>{" "}
        Scores, labels, findings and any valuation range were produced by automated scoring and AI
        models from the evidence provided and public information, and can contain errors. They are
        general information about a business — not financial product advice, not a recommendation to
        invest, and not legal or tax advice. {LEGAL_ENTITY.operator} does not hold an Australian
        Financial Services Licence (AFSL).
      </p>
      <p className="mt-1.5">
        You can ask for any result to be reviewed by a person, free of charge:{" "}
        <Link href="/contact?topic=legal" className="font-medium text-action underline underline-offset-2">
          request a review
        </Link>
        {" · "}
        <Link href="/legal/ai" className="font-medium text-action underline underline-offset-2">
          how we use AI
        </Link>
        {" · "}
        <Link href="/legal/disclaimers" className="font-medium text-action underline underline-offset-2">
          disclaimers
        </Link>
      </p>
    </aside>
  );
}
