"use client";

import Link from "next/link";
import { Ban, CircleCheck, LoaderCircle, TriangleAlert } from "lucide-react";

import { ErrorNotice } from "@/components/error-notice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { StatusBadge } from "@/components/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ApiError } from "@/lib/api/client";
import type { ApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber } from "@/lib/format";
import {
  RUN_STATUS_LABELS,
  isActiveRun,
  isRetryableRun,
  isStoring,
  progressText,
  runDuration,
} from "@/lib/pipeline/runs";
import type { PipelineRun } from "@/lib/types/api";

type RunPanelProps = {
  runs: ApiQuery<{ items: PipelineRun[] }>;
  /** The run started or retried on this screen; it is shown in full. */
  focusRunId: string | null;
  /** True while a start, cancel or retry request is on its way. */
  busy: boolean;
  actionError: ApiError | null;
  onCancel: (runId: string) => void;
  onRetry: (runId: string) => void;
};

const ENDED_TITLES: Record<"failed" | "interrupted" | "cancelled", string> = {
  failed: "실행에 실패했습니다",
  interrupted: "실행이 중단되었습니다",
  cancelled: "실행을 취소했습니다",
};

export function RunStatusBadge({ run }: { run: PipelineRun }) {
  const label = RUN_STATUS_LABELS[run.status];
  if (isActiveRun(run)) {
    return <StatusBadge tone="running">{label}</StatusBadge>;
  }
  if (run.status === "succeeded") {
    return <StatusBadge tone="success">{label}</StatusBadge>;
  }
  if (run.status === "cancelled") {
    return (
      <StatusBadge tone="muted" icon={Ban}>
        {label}
      </StatusBadge>
    );
  }
  return <StatusBadge tone="destructive">{label}</StatusBadge>;
}

function resultHref(run: PipelineRun): string | null {
  return run.output_dataset_id ? `/datasets/${run.output_dataset_id}` : null;
}

/** The run the user just started: what it is doing, or how it ended. */
function FocusRun({
  run,
  busy,
  onCancel,
  onRetry,
}: {
  run: PipelineRun;
  busy: boolean;
  onCancel: (runId: string) => void;
  onRetry: (runId: string) => void;
}) {
  if (isActiveRun(run)) {
    const percent = run.progress?.percent ?? 0;
    const storing = isStoring(run);
    return (
      <Alert role="status">
        <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
        <AlertTitle>
          {run.status === "queued" ? "실행을 기다리는 중입니다" : "실행 중입니다"}
        </AlertTitle>
        <AlertDescription>
          <Progress value={percent} aria-label="실행 진행률" className="mt-1" />
          <p className="mt-2">
            {progressText(run)} · {percent}%
          </p>
          {storing ? (
            // Once the result is being stored the run finishes: a half-stored
            // version is never published (ADR-008, ADR-019).
            <p className="mt-2 text-sm">
              결과를 저장하는 중이라 지금은 취소할 수 없습니다. 저장이 끝나면 실행도 끝납니다.
            </p>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              disabled={busy || run.cancel_requested}
              onClick={() => onCancel(run.id)}
            >
              {run.cancel_requested ? "취소하는 중…" : "실행 취소"}
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  if (run.status === "succeeded") {
    const href = resultHref(run);
    return (
      <Alert role="status">
        <CircleCheck aria-hidden="true" />
        <AlertTitle>실행을 마쳤습니다</AlertTitle>
        <AlertDescription>
          <p>
            결과 {formatNumber(run.row_count ?? 0)}행 · 리비전 {run.revision_number}
            {run.reused_existing_version
              ? " · 이전 결과와 같아 새 버전을 만들지 않았습니다"
              : " · 새 버전으로 저장했습니다"}
          </p>
          {run.warnings.length > 0 ? (
            <ul aria-label="확인할 점" className="mt-2 flex flex-col gap-1">
              {run.warnings.map((warning, index) => (
                <li key={index} className="flex items-start gap-1.5">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {href ? (
            <Link
              href={href}
              className={`${buttonVariants({ variant: "outline", size: "sm" })} mt-2`}
            >
              결과 데이터셋 열기
            </Link>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }

  const cancelled = run.status === "cancelled";
  return (
    <Alert variant={cancelled ? "default" : "destructive"} role={cancelled ? "status" : "alert"}>
      {cancelled ? <Ban aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
      <AlertTitle>{ENDED_TITLES[run.status as keyof typeof ENDED_TITLES]}</AlertTitle>
      <AlertDescription>
        {run.error_message ? <p>{run.error_message}</p> : null}
        <p className="mt-1 text-xs opacity-80">
          저장된 결과는 없습니다. 원본 데이터셋은 그대로입니다.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={busy}
          onClick={() => onRetry(run.id)}
        >
          다시 시도
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function OutcomeCell({ run }: { run: PipelineRun }) {
  if (isActiveRun(run)) {
    return <span className="text-muted-foreground">{progressText(run)}</span>;
  }
  if (run.status === "succeeded") {
    return (
      <span>
        {formatNumber(run.row_count ?? 0)}행
        {run.reused_existing_version ? (
          <span className="ml-2 text-muted-foreground">이전 결과와 같음</span>
        ) : null}
        {run.warnings.length > 0 ? (
          <span className="ml-2 text-muted-foreground">확인할 점 {run.warnings.length}개</span>
        ) : null}
      </span>
    );
  }
  return <span>{run.error_message ?? "—"}</span>;
}

/** Recent runs of the pipeline, with the controls to stop or repeat one. */
export function RunPanel({
  runs,
  focusRunId,
  busy,
  actionError,
  onCancel,
  onRetry,
}: RunPanelProps) {
  const items = runs.data?.items ?? [];
  const focus = items.find((run) => run.id === focusRunId) ?? null;

  return (
    <section aria-labelledby="runs-heading" className="flex flex-col gap-3">
      <h2 id="runs-heading" className="text-sm font-semibold">
        실행 기록
      </h2>
      <p className="text-xs leading-relaxed text-muted-foreground">
        실행은 한 번에 하나씩 차례대로 처리합니다. 자동으로 다시 실행하지는 않으며,
        실패했거나 중단·취소된 실행은 ‘다시 시도’로 같은 리비전을 다시 실행할 수
        있습니다.
      </p>

      {actionError ? (
        <ErrorNotice title="실행 요청을 처리하지 못했습니다" error={actionError} />
      ) : null}
      {runs.error ? (
        <ErrorNotice
          title="실행 기록을 불러오지 못했습니다"
          error={runs.error}
          onRetry={runs.reload}
        />
      ) : null}

      {focus ? (
        <FocusRun run={focus} busy={busy} onCancel={onCancel} onRetry={onRetry} />
      ) : null}

      {items.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <caption className="sr-only">
              최근 실행 기록. 시작한 시각, 리비전, 상태, 결과, 걸린 시간을 보여 줍니다.
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">시작한 시각</TableHead>
                <TableHead scope="col" className="text-right">
                  리비전
                </TableHead>
                <TableHead scope="col">상태</TableHead>
                <TableHead scope="col">결과</TableHead>
                <TableHead scope="col">걸린 시간</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">동작</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((run) => {
                const href = resultHref(run);
                return (
                  <TableRow key={run.id}>
                    <TableCell className="text-muted-foreground">
                      {formatDateTime(run.started_at)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {run.revision_number}
                    </TableCell>
                    <TableCell>
                      <RunStatusBadge run={run} />
                    </TableCell>
                    <TableCell className="max-w-md whitespace-normal">
                      <OutcomeCell run={run} />
                    </TableCell>
                    <TableCell className="text-muted-foreground tabular-nums">
                      {runDuration(run) ?? "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {isActiveRun(run) ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy || run.cancel_requested || isStoring(run)}
                          title={isStoring(run) ? "결과를 저장하는 중에는 취소할 수 없습니다" : undefined}
                          onClick={() => onCancel(run.id)}
                        >
                          취소
                        </Button>
                      ) : isRetryableRun(run) ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => onRetry(run.id)}
                        >
                          다시 시도
                        </Button>
                      ) : href ? (
                        <Link
                          href={href}
                          className={buttonVariants({ variant: "ghost", size: "sm" })}
                        >
                          결과 열기
                        </Link>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : runs.data !== null ? (
        <p className="text-sm text-muted-foreground">아직 실행한 적이 없습니다.</p>
      ) : null}
    </section>
  );
}
