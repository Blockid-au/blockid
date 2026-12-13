// G37 F1-1 — the guest runner is started inside trackOriginWork so deploy
// retirement waits for it; a refused admission (draining origin) never throws.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const track = vi.hoisted(() => vi.fn(async (_kind: string, work: () => Promise<unknown>, _jobId?: string) => work()));
vi.mock("@/lib/ops/origin-activity", () => ({ trackOriginWork: track }));
const run = vi.hoisted(() => vi.fn(async (_id: string) => ({ success: true as const })));
vi.mock("./runner", () => ({ runGuestAnalysis: run }));

import { startGuestAnalysisRunner } from "./start-runner";

beforeEach(() => {
  track.mockClear();
  run.mockClear();
});

describe("startGuestAnalysisRunner", () => {
  it("runs the runner inside a tracked origin scope keyed by the order", async () => {
    expect(await startGuestAnalysisRunner("g-1", "test")).toEqual({ success: true });
    expect(track).toHaveBeenCalledWith("guest_analysis_runner", expect.any(Function), "g-1");
    expect(run).toHaveBeenCalledWith("g-1");
  });

  it("a draining origin refuses admission → resolves with the error, runner never ran", async () => {
    track.mockRejectedValueOnce(new Error("origin_draining"));
    expect(await startGuestAnalysisRunner("g-2", "test")).toEqual({ success: false, error: "origin_draining" });
    expect(run).not.toHaveBeenCalled();
  });
});
