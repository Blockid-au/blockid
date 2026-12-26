import type { SourceNote } from "@/lib/admin/customers/load";

/** Says which parts of the picture are missing, so a gap is never read as "did nothing". */
export function SourceNotes({ notes, trackingStarted }: { notes: SourceNote[]; trackingStarted: boolean }) {
  const lines = notes.map((x) => (x.state === "not_enabled" ? `${x.source}: not enabled yet.` : `${x.source}: unavailable (${x.error ?? "read failed"}).`));
  if (!trackingStarted && !notes.some((x) => x.source.startsWith("Page views"))) lines.unshift("Page views: not enabled yet. Accounts, analyses, orders and sign-ins below are from existing records.");
  if (lines.length === 0) return null;
  return (
    <ul role="status" className="list-disc space-y-1 rounded-lg border border-surface-300 bg-white py-2 pl-8 pr-3 text-sm text-ink-800" data-testid="source-notes">
      {lines.map((l) => <li key={l}>{l}</li>)}
    </ul>
  );
}
