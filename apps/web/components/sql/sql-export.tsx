"use client";

import { useRef, useState } from "react";
import { Download, Info } from "lucide-react";

import { ErrorNotice } from "@/components/error-notice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { type ApiError, toApiError } from "@/lib/api/client";
import { cancelSql, exportSqlResult, sqlExportDownloadUrl } from "@/lib/api/sql";
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format";
import { newQueryId } from "@/lib/sql/model";
import type { ExportFormat, SqlExport } from "@/lib/types/api";

type ExportState =
  | { status: "idle" }
  | { status: "exporting"; format: ExportFormat; queryId: string; cancelling: boolean }
  | { status: "done"; result: SqlExport }
  | { status: "cancelled" }
  | { status: "failed"; error: ApiError };

const FORMAT_LABELS: Record<ExportFormat, string> = { csv: "CSV", parquet: "Parquet" };

type SqlExportControlsProps = {
  /** The query that produced the result on screen (not the editor's current text). */
  sql: string;
  /** The export row limit, when known. */
  maxRows: number | null;
  /** The export time limit in seconds, when known. */
  timeoutSeconds: number | null;
};

/**
 * Writes the whole result of the last run to a file (T33). The server runs the
 * query again through the same gate, with the export row limit; the file can
 * be downloaded for an hour.
 */
export function SqlExportControls({ sql, maxRows, timeoutSeconds }: SqlExportControlsProps) {
  const [state, setState] = useState<ExportState>({ status: "idle" });
  /** The export whose answer is still wanted. */
  const active = useRef<string | null>(null);
  const exporting = state.status === "exporting";

  async function start(format: ExportFormat) {
    if (exporting) {
      return;
    }
    const queryId = newQueryId();
    active.current = queryId;
    setState({ status: "exporting", format, queryId, cancelling: false });
    let next: ExportState;
    try {
      next = { status: "done", result: await exportSqlResult({ sql, queryId, format }) };
    } catch (error) {
      const failure = toApiError(error);
      next =
        failure.code === "CANCELLED" ? { status: "cancelled" } : { status: "failed", error: failure };
    }
    if (active.current === queryId) {
      active.current = null;
      setState(next);
    }
  }

  async function cancel() {
    if (state.status !== "exporting" || state.cancelling) {
      return;
    }
    setState({ ...state, cancelling: true });
    try {
      await cancelSql(state.queryId);
    } catch {
      // The export request reports how it ended.
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border/60 bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm">
          전체 결과를 파일로 받기
          <span className="block text-xs text-muted-foreground">
            마지막으로 실행한 쿼리를 다시 실행해 화면의 행 수 제한 없이 만듭니다
            {maxRows !== null ? `(최대 ${formatNumber(maxRows)}행)` : ""}.
          </span>
        </p>
        {(["csv", "parquet"] as const).map((format) => (
          <Button
            key={format}
            type="button"
            variant="outline"
            size="sm"
            disabled={exporting}
            onClick={() => void start(format)}
          >
            <Download aria-hidden="true" />
            {FORMAT_LABELS[format]}로 내보내기
          </Button>
        ))}
      </div>
      <div aria-live="polite">
        {state.status === "exporting" ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-sm">
              {state.cancelling
                ? "내보내기를 멈추는 중입니다…"
                : `${FORMAT_LABELS[state.format]} 파일을 만드는 중입니다…`}
              {timeoutSeconds !== null && !state.cancelling ? (
                <span className="text-muted-foreground">
                  {" "}
                  {formatNumber(timeoutSeconds)}초 안에 끝나지 않으면 자동으로 멈춥니다.
                </span>
              ) : null}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={state.cancelling}
              onClick={() => void cancel()}
            >
              내보내기 취소
            </Button>
          </div>
        ) : state.status === "cancelled" ? (
          <p role="status" className="text-sm text-muted-foreground">
            내보내기를 취소했습니다. 만들던 파일은 지웠습니다.
          </p>
        ) : state.status === "failed" ? (
          <ErrorNotice title="결과를 내보내지 못했습니다" error={state.error} />
        ) : state.status === "done" ? (
          <Alert role="status">
            <Info aria-hidden="true" />
            <AlertTitle>
              {FORMAT_LABELS[state.result.format]} 파일을 만들었습니다
            </AlertTitle>
            <AlertDescription>
              <p>
                {formatNumber(state.result.row_count)}행 ·{" "}
                {formatNumber(state.result.column_count)}열 ·{" "}
                {formatBytes(state.result.size_bytes)}
                {state.result.guarded_cells > 0
                  ? ` · 수식으로 읽힐 수 있는 글자 ${formatNumber(state.result.guarded_cells)}칸 앞에 작은따옴표(')를 붙였습니다`
                  : ""}
              </p>
              <p className="mt-1 text-xs">
                {formatDateTime(state.result.expires_at)}까지 받을 수 있습니다. 그 뒤에는 다시
                내보내 주세요.
              </p>
              <a
                href={sqlExportDownloadUrl(state.result.id)}
                className={`${buttonVariants({ variant: "outline", size: "sm" })} mt-2`}
              >
                <Download aria-hidden="true" />
                파일 받기 ({state.result.file_name})
              </a>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </div>
  );
}
