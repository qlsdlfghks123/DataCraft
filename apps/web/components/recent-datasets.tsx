"use client";

import Link from "next/link";

import { listDatasets } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatNumber } from "@/lib/format";

const RECENT_COUNT = 5;

/** The newest datasets, for the home screen. */
export function RecentDatasets() {
  const datasets = useApiQuery("recent-datasets", (signal) =>
    listDatasets({ limit: RECENT_COUNT }, signal),
  );

  if (datasets.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {datasets.error.message}
      </p>
    );
  }
  if (datasets.data === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        불러오는 중입니다…
      </p>
    );
  }
  if (datasets.data.items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        아직 불러온 데이터셋이 없습니다.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card text-sm">
      {datasets.data.items.map((item) => (
        <li key={item.id} className="flex items-baseline justify-between gap-3 px-4 py-2.5">
          <Link
            href={`/datasets/${item.id}`}
            className="truncate rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {item.name}
          </Link>
          {item.latest_version ? (
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {formatNumber(item.latest_version.row_count)}행
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
