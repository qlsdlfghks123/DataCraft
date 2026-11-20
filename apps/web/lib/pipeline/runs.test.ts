import { describe, expect, it } from "vitest";

import { makeRun } from "@/lib/pipeline/fixtures";
import {
  activeRun,
  isActiveRun,
  isRetryableRun,
  isStoring,
  progressText,
  RUN_STATUS_LABELS,
  runDuration,
  runStatusLabel,
} from "@/lib/pipeline/runs";
import type { RunStatus } from "@/lib/types/api";

const STATUSES: RunStatus[] = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "cancelled",
];

describe("run states", () => {
  it("treats queued and running runs as unfinished", () => {
    expect(STATUSES.filter((status) => isActiveRun({ status }))).toEqual([
      "queued",
      "running",
    ]);
  });

  it("allows a retry only for runs that ended without a result", () => {
    expect(STATUSES.filter((status) => isRetryableRun({ status }))).toEqual([
      "failed",
      "interrupted",
      "cancelled",
    ]);
  });

  it("knows when a run is storing its result and can no longer be cancelled", () => {
    const at = (stage: "reading" | "computing" | "storing") => ({
      stage,
      completed_steps: 1,
      total_steps: 3,
      percent: 33,
    });

    expect(isStoring(makeRun({ status: "running", progress: at("storing") }))).toBe(true);
    expect(isStoring(makeRun({ status: "running", progress: at("computing") }))).toBe(false);
    expect(isStoring(makeRun({ status: "succeeded", progress: at("storing") }))).toBe(false);
  });

  it("finds the unfinished run of a list", () => {
    const running = makeRun({ id: "b", status: "running" });

    expect(activeRun([makeRun({ id: "a" }), running])).toBe(running);
    expect(activeRun([makeRun()])).toBeNull();
    expect(activeRun([])).toBeNull();
  });
});

describe("runDuration", () => {
  it.each([
    ["2026-11-13T01:00:00.200Z", "1초 미만"],
    ["2026-11-13T01:00:03Z", "3초"],
    ["2026-11-13T01:00:59.6Z", "1분 0초"],
    ["2026-11-13T01:02:05Z", "2분 5초"],
  ])("ended at %s -> %s", (endedAt, expected) => {
    expect(runDuration({ started_at: "2026-11-13T01:00:00Z", ended_at: endedAt })).toBe(
      expected,
    );
  });

  it("has no duration for an unfinished or inconsistent run", () => {
    expect(runDuration({ started_at: "2026-11-13T01:00:00Z", ended_at: null })).toBeNull();
    expect(
      runDuration({ started_at: "2026-11-13T01:00:05Z", ended_at: "2026-11-13T01:00:00Z" }),
    ).toBeNull();
    expect(runDuration({ started_at: "x", ended_at: "y" })).toBeNull();
  });
});

describe("progressText", () => {
  it("names the stage and the steps done", () => {
    const run = makeRun({
      status: "running",
      progress: { stage: "computing", completed_steps: 2, total_steps: 5, percent: 40 },
    });

    expect(progressText(run)).toBe("변환을 계산하는 중 (2/5단계)");
  });

  it("says that a cancellation is under way", () => {
    expect(progressText(makeRun({ status: "running", cancel_requested: true }))).toBe(
      "취소하는 중입니다…",
    );
  });

  it("falls back to the status when there is no progress", () => {
    expect(progressText(makeRun({ status: "queued", progress: null }))).toBe("대기 중");
  });
});

describe("runStatusLabel", () => {
  it("uses the same names as the run list for every status", () => {
    expect(STATUSES.map(runStatusLabel)).toEqual(
      STATUSES.map((status) => RUN_STATUS_LABELS[status]),
    );
    expect(runStatusLabel("queued")).toBe("대기 중");
  });

  it("shows an unknown or inherited key as it is", () => {
    expect(runStatusLabel("paused")).toBe("paused");
    expect(runStatusLabel("constructor")).toBe("constructor");
  });
});
