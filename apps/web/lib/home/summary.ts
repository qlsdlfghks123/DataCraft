import type { PipelineRun, RecentRunList } from "@/lib/types/api";

/** How many recent runs the home screen asks for to describe the last week. */
export const SUMMARY_RUN_LIMIT = 200;
/** Finished runs the success rate looks back over. */
export const SUCCESS_WINDOW = 30;

export type DayCount = { day: string; total: number; failed: number };

export type RunSummary = {
  /** The last seven local days, oldest first; the last entry is today. */
  days: DayCount[];
  weekTotal: number;
  weekFailed: number;
  /** Finished runs (succeeded, failed or interrupted) the rate is based on. */
  finished: number;
  succeeded: number;
  /** Newest last, for the streak bars: true for a successful run. */
  streak: boolean[];
};

const FINISHED: ReadonlySet<PipelineRun["status"]> = new Set(["succeeded", "failed", "interrupted"]);

function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Turns the newest runs into the home screen's numbers: runs per day for the
 * last seven days and the share of recent finished runs that succeeded. A
 * cancelled run was the person's choice, so it counts toward the day but not
 * toward the success rate.
 */
export function summarizeRuns(list: RecentRunList, now: Date = new Date()): RunSummary {
  const days: DayCount[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    days.push({ day: localDay(date), total: 0, failed: 0 });
  }
  const byDay = new Map(days.map((entry) => [entry.day, entry]));

  const finishedRuns: PipelineRun[] = [];
  for (const { run } of list.items) {
    const entry = byDay.get(localDay(new Date(run.started_at)));
    if (entry) {
      entry.total += 1;
      if (run.status === "failed") {
        entry.failed += 1;
      }
    }
    if (FINISHED.has(run.status) && finishedRuns.length < SUCCESS_WINDOW) {
      finishedRuns.push(run);
    }
  }

  const streak = finishedRuns.map((run) => run.status === "succeeded").reverse();
  return {
    days,
    weekTotal: days.reduce((sum, entry) => sum + entry.total, 0),
    weekFailed: days.reduce((sum, entry) => sum + entry.failed, 0),
    finished: finishedRuns.length,
    succeeded: streak.filter(Boolean).length,
    streak,
  };
}

/** Whole-percent success rate, or null when nothing has finished yet. */
export function successRate(summary: RunSummary): number | null {
  return summary.finished === 0 ? null : Math.round((summary.succeeded / summary.finished) * 100);
}

/** SVG polyline points for the daily totals inside a width × height box. */
export function sparklinePoints(days: DayCount[], width: number, height: number): string {
  const max = Math.max(1, ...days.map((entry) => entry.total));
  const step = days.length > 1 ? width / (days.length - 1) : 0;
  // Leave room for the stroke at the top and bottom.
  const pad = 3;
  return days
    .map((entry, index) => {
      const x = Math.round(index * step * 10) / 10;
      const y = Math.round((height - pad - (entry.total / max) * (height - pad * 2)) * 10) / 10;
      return `${x},${y}`;
    })
    .join(" ");
}
