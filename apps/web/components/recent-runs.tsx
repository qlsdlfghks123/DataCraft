"use client";

import Link from "next/link";

import { RunStatusBadge } from "@/components/pipelines/run-panel";
import { listRecentRuns } from "@/lib/api/pipelines";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber } from "@/lib/format";

const RECENT_COUNT = 5;

/** The newest runs of every pipeline that is not archived, for the home screen. */
export function RecentRuns() {
  const runs = useApiQuery("recent-runs", (signal) => listRecentRuns(RECENT_COUNT, signal));

  if (runs.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {runs.error.message}
      </p>
    );
  }
  if (runs.data === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        불러오는 중입니다…
      </p>
    );
  }
  if (runs.data.items.length === 0) {
    return <p className="text-sm text-muted-foreground">아직 실행한 파이프라인이 없습니다.</p>;
  }
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card text-sm">
      {runs.data.items.map(({ pipeline_name: name, run }) => (
        <li key={run.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
          <span className="flex min-w-0 flex-col">
            <Link
              href={`/pipelines/${run.pipeline_id}`}
              className="truncate rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {name}
            </Link>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatDateTime(run.started_at)}
              {run.row_count !== null ? ` · ${formatNumber(run.row_count)}행` : ""}
            </span>
          </span>
          <span className="shrink-0">
            <RunStatusBadge run={run} />
          </span>
        </li>
      ))}
    </ul>
  );
}
