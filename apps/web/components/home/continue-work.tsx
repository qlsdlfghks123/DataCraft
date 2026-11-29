"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Database, Workflow, type LucideIcon } from "lucide-react";

import { RunStatusBadge } from "@/components/pipelines/run-panel";
import { buttonVariants } from "@/components/ui/button";
import { listDatasets } from "@/lib/api/datasets";
import { listRecentRuns } from "@/lib/api/pipelines";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

function Panel({
  icon: Icon,
  kicker,
  status,
  children,
  className,
}: {
  icon: LucideIcon;
  kicker: string;
  status?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={kicker}
      className={cn("flex flex-col gap-3 rounded-xl border border-border bg-card p-5", className)}
    >
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon aria-hidden="true" className="size-4" />
        <span className="flex-1">{kicker}</span>
        {status}
      </p>
      {children}
    </section>
  );
}

function Pending({ error }: { error: { message: string } | null }) {
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {error.message}
    </p>
  ) : (
    <p role="status" className="text-sm text-muted-foreground">
      불러오는 중입니다…
    </p>
  );
}

/** The latest pipeline run, to pick it up again in one step. */
function LatestRun() {
  const runs = useApiQuery("continue-run", (signal) => listRecentRuns(1, signal));
  const latest = runs.data?.items[0] ?? null;

  if (runs.error || runs.data === null) {
    return (
      <Panel icon={Workflow} kicker="파이프라인 · 가장 최근 실행" className="col-span-2">
        <Pending error={runs.error} />
      </Panel>
    );
  }
  if (latest === null) {
    return (
      <Panel icon={Workflow} kicker="파이프라인 · 가장 최근 실행" className="col-span-2">
        <p className="text-sm text-muted-foreground">아직 실행한 파이프라인이 없습니다.</p>
        <Link href="/pipelines" className={buttonVariants({ variant: "outline", className: "w-fit" })}>
          파이프라인 만들기
        </Link>
      </Panel>
    );
  }
  const { pipeline_name: name, run } = latest;
  return (
    <Panel
      icon={Workflow}
      kicker="파이프라인 · 가장 최근 실행"
      status={<RunStatusBadge run={run} />}
      className="col-span-2"
    >
      <div>
        <h3 className="truncate text-xl font-semibold">{name}</h3>
        <p className="mt-1 text-sm text-muted-foreground tabular-nums">
          {formatDateTime(run.started_at)}
          {run.row_count !== null ? ` · ${formatNumber(run.row_count)}행` : ""}
        </p>
      </div>
      <div className="mt-auto flex gap-2">
        <Link
          href={`/pipelines/${run.pipeline_id}`}
          aria-label={`${name} 파이프라인 열기`}
          className={buttonVariants({ className: "w-fit" })}
        >
          파이프라인 열기
          <ArrowRight aria-hidden="true" data-icon="inline-end" />
        </Link>
        {run.output_dataset_id ? (
          <Link
            href={`/datasets/${run.output_dataset_id}`}
            className={buttonVariants({ variant: "outline", className: "w-fit" })}
          >
            결과 데이터셋 보기
          </Link>
        ) : null}
      </div>
    </Panel>
  );
}

/** The newest dataset, to open it again in one step. */
function LatestDataset() {
  const datasets = useApiQuery("continue-dataset", (signal) => listDatasets({ limit: 1 }, signal));
  const latest = datasets.data?.items[0] ?? null;

  if (datasets.error || datasets.data === null) {
    return (
      <Panel icon={Database} kicker="데이터셋 · 가장 최근 불러옴">
        <Pending error={datasets.error} />
      </Panel>
    );
  }
  if (latest === null) {
    return (
      <Panel icon={Database} kicker="데이터셋 · 가장 최근 불러옴">
        <p className="text-sm text-muted-foreground">아직 불러온 데이터셋이 없습니다.</p>
        <Link href="/datasets" className={buttonVariants({ variant: "outline", className: "w-fit" })}>
          파일 불러오기
        </Link>
      </Panel>
    );
  }
  const version = latest.latest_version;
  return (
    <Panel icon={Database} kicker="데이터셋 · 가장 최근 불러옴">
      <div>
        <h3 className="truncate text-base font-semibold">{latest.name}</h3>
        {version ? (
          <p className="mt-1 text-sm text-muted-foreground tabular-nums">
            버전 {version.version_number} · {formatNumber(version.row_count)}행
          </p>
        ) : null}
      </div>
      <Link
        href={`/datasets/${latest.id}`}
        aria-label={`${latest.name} 데이터셋 열기`}
        className={buttonVariants({ variant: "outline", className: "mt-auto w-fit" })}
      >
        데이터셋 열기
        <ArrowRight aria-hidden="true" data-icon="inline-end" />
      </Link>
    </Panel>
  );
}

/**
 * "이어서 작업하기": the latest run and the newest dataset, from the same
 * lists the home screen shows below (no API of its own).
 */
export function ContinueWork() {
  return (
    <section aria-labelledby="continue-heading" className="flex flex-col gap-3">
      <h2 id="continue-heading" className="text-base font-semibold">
        이어서 작업하기
      </h2>
      <div className="grid grid-cols-3 gap-4">
        <LatestRun />
        <LatestDataset />
      </div>
    </section>
  );
}
