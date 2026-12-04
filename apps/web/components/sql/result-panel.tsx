"use client";

import { Info, LoaderCircle, TriangleAlert } from "lucide-react";

import { PreviewTable } from "@/components/datasets/preview-table";
import { SqlExportControls } from "@/components/sql/sql-export";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { describeSqlError } from "@/lib/sql/model";
import type { Cell, SqlResult } from "@/lib/types/api";

export type RunState =
  | { status: "idle" }
  | { status: "running"; queryId: string; cancelling: boolean }
  /** `sql` and `queryId` are those of the run that produced `result`. */
  | { status: "done"; result: SqlResult; sql: string; queryId: string }
  | { status: "failed"; error: ApiError };

type ResultPanelProps = {
  run: RunState;
  /** Seconds after which the server stops a query, when known. */
  timeoutSeconds: number | null;
  /** The largest row limit the server allows, when known. */
  maxRows: number | null;
  /** Limits of result files (T33), when known. */
  exportLimits?: { maxRows: number; timeoutSeconds: number } | null;
  onCancel: () => void;
};

function Problem({ error }: { error: ApiError }) {
  const problem = describeSqlError(error);
  const isNotice = problem.tone === "notice";
  return (
    <Alert variant={isNotice ? "default" : "destructive"}>
      {isNotice ? <Info aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
      <AlertTitle>{problem.title}</AlertTitle>
      <AlertDescription>
        <p>{problem.message}</p>
        {problem.reason ? (
          <p className="mt-1">거부 사유: {problem.reason}</p>
        ) : null}
        {problem.engineMessage ? (
          <p className="mt-1">
            엔진 메시지:{" "}
            <code className="font-mono text-xs break-words">
              {problem.engineMessage}
            </code>
          </p>
        ) : null}
        {!isNotice && problem.requestId ? (
          <p className="mt-1 text-xs opacity-80">요청 ID: {problem.requestId}</p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function Result({ result, maxRows }: { result: SqlResult; maxRows: number | null }) {
  const tables = result.tables
    .map((table) => `${table.name} v${table.version_number}`)
    .join(", ");
  const canRaise = maxRows !== null && result.row_limit < maxRows;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground tabular-nums">
        {formatNumber(result.row_count)}행 · {formatNumber(result.duration_ms)}ms
        {tables ? ` · 읽은 데이터셋: ${tables}` : ""}
      </p>
      {result.truncated ? (
        <Alert role="status">
          <Info aria-hidden="true" />
          <AlertTitle>결과가 잘렸습니다</AlertTitle>
          <AlertDescription>
            쿼리 결과가 더 있지만 처음 {formatNumber(result.row_limit)}행만
            표시했습니다.{" "}
            {canRaise
              ? `최대 행 수를 올리거나(최대 ${formatNumber(maxRows)}행) 조건을 좁혀 주세요.`
              : "조건을 좁히거나 집계해서 행 수를 줄여 주세요."}
          </AlertDescription>
        </Alert>
      ) : null}
      <PreviewTable
        columns={result.columns}
        rows={result.rows as Cell[][]}
        offset={0}
        caption="쿼리 결과"
      />
      {result.row_count === 0 ? (
        <p className="text-center text-sm text-muted-foreground">
          조건에 맞는 행이 없습니다.
        </p>
      ) : null}
    </div>
  );
}

/** What the last run produced: rows, a refusal, a failure, or nothing yet. */
export function ResultPanel({
  run,
  timeoutSeconds,
  maxRows,
  exportLimits = null,
  onCancel,
}: ResultPanelProps) {
  return (
    <section aria-labelledby="sql-result-heading" className="flex flex-col gap-3">
      <h2 id="sql-result-heading" className="text-base font-semibold">
        결과
      </h2>
      <div aria-live="polite" className="flex flex-col gap-3">
        {run.status === "idle" ? (
          <p className="rounded-xl border border-border bg-muted/50 px-4 py-10 text-center text-sm text-muted-foreground">
            쿼리를 실행하면 결과가 여기에 표시됩니다.
          </p>
        ) : run.status === "running" ? (
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-border/60 bg-card px-4 py-3">
            <p role="status" className="flex items-start gap-2 text-sm">
              <LoaderCircle
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none"
              />
              <span>
              {run.cancelling
                ? "쿼리를 중단하는 중입니다…"
                : "쿼리를 실행하는 중입니다…"}
              {timeoutSeconds !== null && !run.cancelling ? (
                <span className="text-muted-foreground">
                  {" "}
                  {formatNumber(timeoutSeconds)}초 안에 끝나지 않으면 자동으로
                  중단됩니다.
                </span>
              ) : null}
              </span>
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={run.cancelling}
              onClick={onCancel}
            >
              실행 취소
            </Button>
          </div>
        ) : run.status === "failed" ? (
          <Problem error={run.error} />
        ) : (
          <>
            <Result result={run.result} maxRows={maxRows} />
            {/* Keyed by the run: a new run starts with no export of its own. */}
            <SqlExportControls
              key={run.queryId}
              sql={run.sql}
              maxRows={exportLimits?.maxRows ?? null}
              timeoutSeconds={exportLimits?.timeoutSeconds ?? null}
            />
          </>
        )}
      </div>
    </section>
  );
}
