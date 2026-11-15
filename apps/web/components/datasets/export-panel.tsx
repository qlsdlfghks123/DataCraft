"use client";

import { useState } from "react";
import { Download } from "lucide-react";

import { ErrorNotice } from "@/components/error-notice";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ApiError, toApiError } from "@/lib/api/client";
import { createExport, exportDownloadUrl, listExports } from "@/lib/api/exports";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format";
import type { ExportFile, ExportFormat } from "@/lib/types/api";
import { cn } from "cn";

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  csv: "CSV (UTF-8, 엑셀에서 열기)",
  parquet: "Parquet (자료형 그대로)",
};

type ExportPanelProps = {
  datasetId: string;
  versionId: string;
  /** Server limits, shown next to the button. */
  maxBytes?: number;
  timeoutSeconds?: number;
};

/** What the screen says about a file that was just made. */
export function describeCreated(file: ExportFile): string {
  const head = file.reused
    ? `이미 만든 ‘${file.file_name}’ 파일이 있어 그대로 씁니다.`
    : `‘${file.file_name}’ 파일을 만들었습니다.`;
  if (file.format === "csv" && file.guarded_cells > 0) {
    return `${head} 수식으로 읽힐 수 있는 글자 칸 ${formatNumber(file.guarded_cells)}개 앞에 작은따옴표(')를 붙였습니다.`;
  }
  return head;
}

/**
 * Writes the shown version to a CSV or Parquet file on the server and lists
 * the files made from it. Downloads are plain same-origin links.
 */
export function ExportPanel({ datasetId, versionId, maxBytes, timeoutSeconds }: ExportPanelProps) {
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [created, setCreated] = useState<ExportFile | null>(null);
  const files = useApiQuery(`exports:${versionId}`, (signal) => listExports(versionId, signal));

  async function create() {
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const file = await createExport(datasetId, versionId, format);
      setCreated(file);
      files.reload();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  }

  const items = files.data?.items ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>내보내기</h2>
        </CardTitle>
        <CardDescription>
          이 버전 전체를 파일로 만듭니다. 파일 이름과 저장 위치는 서버가 정하고, 원본 데이터는
          바뀌지 않습니다. CSV에서는 스프레드시트가 수식으로 읽을 수 있는 글자(=, +, -, @, 탭으로
          시작) 앞에 작은따옴표(&apos;)를 붙입니다. 값을 그대로 옮기려면 Parquet을 고르세요.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-sm font-medium">파일 형식</legend>
            {(Object.keys(EXPORT_FORMAT_LABELS) as ExportFormat[]).map((value) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={`export-format-${versionId}`}
                  value={value}
                  checked={format === value}
                  onChange={() => setFormat(value)}
                  className="size-4 accent-primary"
                />
                {EXPORT_FORMAT_LABELS[value]}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "파일을 만드는 중…" : "파일 만들기"}
            </Button>
            {maxBytes || timeoutSeconds ? (
              <p className="text-xs text-muted-foreground">
                {maxBytes ? `최대 ${formatBytes(maxBytes)}` : null}
                {maxBytes && timeoutSeconds ? ", " : null}
                {timeoutSeconds ? `${formatNumber(timeoutSeconds)}초 안에 만들지 못하면 중단합니다.` : null}
              </p>
            ) : null}
          </div>
        </form>

        {busy ? (
          <p role="status" className="text-sm text-muted-foreground">
            파일을 만드는 중입니다…
          </p>
        ) : null}
        {created ? (
          <p role="status" className="text-sm">
            {describeCreated(created)}
          </p>
        ) : null}
        {error ? <ErrorNotice title="파일을 만들지 못했습니다" error={error} /> : null}
        {files.error ? (
          <ErrorNotice
            title="내보낸 파일 목록을 불러오지 못했습니다"
            error={files.error}
            onRetry={files.reload}
          />
        ) : null}

        {items.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">이 버전에서 만든 파일</h3>
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {items.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{item.file_name}</span>
                    <span className="text-xs text-muted-foreground">
                      {item.format === "csv" ? "CSV" : "Parquet"} · {formatBytes(item.size_bytes)}{" "}
                      · {formatNumber(item.row_count)}행 · {formatDateTime(item.created_at)}
                      {item.format === "csv" && item.guarded_cells > 0
                        ? ` · 작은따옴표를 붙인 칸 ${formatNumber(item.guarded_cells)}개`
                        : ""}
                    </span>
                  </div>
                  <a
                    href={exportDownloadUrl(item.id)}
                    download={item.file_name}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                  >
                    <Download aria-hidden="true" className="size-4" />
                    {item.file_name} 내려받기
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
