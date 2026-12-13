// G37 review F1-1 — start the guest-order runner in the background, TRACKED.
//
// The Stripe webhook, the reconcile cron and the paid-order sweep all hand a
// paid `guest_analyses` row to `runGuestAnalysis` without awaiting it. A bare
// fire-and-forget promise is invisible to deploy retirement, which could stop
// the origin mid-hand-off (intake done, the `analyses` row never saved): the
// customer paid and nothing runs. `trackOriginWork` registers the run in the
// origin-activity registry so retirement waits for it, the same way the
// ReportV2 / first-analysis jobs are tracked.
//
// If the origin is already draining, admission throws: the row stays `paid`
// and the sweep (report-order-drain → paid-sweep.ts) re-drives it on a live
// origin. Never throws; logs every outcome.

import "server-only";
import { trackOriginWork } from "@/lib/ops/origin-activity";

export type GuestRunnerResult = { success: true } | { success: false; error: string };

export function startGuestAnalysisRunner(guestAnalysisId: string, source: string): Promise<GuestRunnerResult> {
  return trackOriginWork(
    "guest_analysis_runner",
    async () => {
      const { runGuestAnalysis } = await import("./runner");
      return runGuestAnalysis(guestAnalysisId);
    },
    guestAnalysisId,
  )
    .then((result) => {
      if (!result.success) {
        console.warn("[blockid:guest-analysis] runner did not complete", { guestAnalysisId, source, error: result.error });
      }
      return result;
    })
    .catch((err: unknown) => {
      const error = err instanceof Error ? err.message : String(err);
      console.error("[blockid:guest-analysis] runner failed to start", { guestAnalysisId, source, error });
      return { success: false as const, error };
    });
}
