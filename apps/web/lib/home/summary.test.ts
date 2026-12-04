import { describe, expect, it } from "vitest";

import { sparklinePoints, successRate, summarizeRuns } from "@/lib/home/summary";
import { makeRun } from "@/lib/pipeline/fixtures";
import type { PipelineRun } from "@/lib/types/api";

const NOW = new Date(2026, 11, 4, 15, 0);

function at(daysAgo: number, status: PipelineRun["status"], hour = 10) {
  const started = new Date(2026, 11, 4 - daysAgo, hour, 0);
  return { pipeline_name: "p", run: makeRun({ status, started_at: started.toISOString() }) };
}

describe("summarizeRuns", () => {
  it("counts runs and failures per local day for the last seven days", () => {
    const summary = summarizeRuns(
      { items: [at(0, "succeeded"), at(0, "failed"), at(2, "succeeded"), at(6, "cancelled"), at(7, "failed")] },
      NOW,
    );
    expect(summary.days.map((d) => d.day)).toEqual([
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
    ]);
    expect(summary.days.at(-1)).toEqual({ day: "2026-12-04", total: 2, failed: 1 });
    expect(summary.weekTotal).toBe(4);
    expect(summary.weekFailed).toBe(1);
  });

  it("rates finished runs only, newest last in the streak", () => {
    // Newest first, as the API returns them.
    const summary = summarizeRuns(
      { items: [at(0, "running"), at(0, "succeeded"), at(1, "cancelled"), at(1, "interrupted"), at(2, "succeeded")] },
      NOW,
    );
    expect(summary.finished).toBe(3);
    expect(summary.succeeded).toBe(2);
    expect(summary.streak).toEqual([true, false, true]);
    expect(successRate(summary)).toBe(67);
  });

  it("has no rate before anything finished", () => {
    const summary = summarizeRuns({ items: [at(0, "queued")] }, NOW);
    expect(successRate(summary)).toBeNull();
    expect(summary.streak).toEqual([]);
  });
});

describe("sparklinePoints", () => {
  it("spreads the days across the width and puts the busiest day at the top", () => {
    const days = [0, 2, 4].map((total, i) => ({ day: String(i), total, failed: 0 }));
    expect(sparklinePoints(days, 100, 40)).toBe("0,37 50,20 100,3");
  });
});
