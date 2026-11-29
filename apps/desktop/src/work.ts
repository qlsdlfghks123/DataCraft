/**
 * Counts imports and pipeline runs that are still queued or running, so that
 * closing the window can say they will be interrupted. Any failure counts as
 * none: the question is a courtesy, never a reason to keep the window open.
 */
export type FetchJson = (path: string) => Promise<unknown>;

const ACTIVE = new Set(["queued", "running"]);

function items(value: unknown): unknown[] {
  if (value && typeof value === "object" && Array.isArray((value as { items?: unknown }).items)) {
    return (value as { items: unknown[] }).items;
  }
  return [];
}

function status(value: unknown): string | undefined {
  if (value && typeof value === "object") {
    const candidate = (value as { status?: unknown }).status;
    if (typeof candidate === "string") return candidate;
  }
  return undefined;
}

export async function countActiveWork(fetchJson: FetchJson): Promise<number> {
  const [jobs, runs] = await Promise.all([
    fetchJson("/backend/jobs?limit=50").catch(() => null),
    fetchJson("/backend/pipeline-runs?limit=50").catch(() => null),
  ]);
  const activeJobs = items(jobs).filter((job) => ACTIVE.has(status(job) ?? "")).length;
  const activeRuns = items(runs).filter((entry) => {
    const run = entry && typeof entry === "object" ? (entry as { run?: unknown }).run : undefined;
    return ACTIVE.has(status(run) ?? "");
  }).length;
  return activeJobs + activeRuns;
}
