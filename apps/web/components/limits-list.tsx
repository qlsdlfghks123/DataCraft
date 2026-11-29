"use client";

import { ErrorNotice } from "@/components/error-notice";
import { getLimits } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatBytes, formatNumber } from "@/lib/format";

/** Limits currently enforced by the server (not just documented defaults). */
export function LimitsList() {
  const limits = useApiQuery("limits", getLimits);

  if (limits.error) {
    return (
      <ErrorNotice
        title="사용 제한을 불러오지 못했습니다"
        error={limits.error}
        onRetry={limits.reload}
      />
    );
  }
  if (limits.data === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        사용 제한을 불러오는 중입니다…
      </p>
    );
  }

  const data = limits.data;
  const rows = [
    ["CSV · JSON · JSONL · XLSX 최대 파일 크기", formatBytes(data.max_upload_bytes)],
    ["Parquet 최대 파일 크기", formatBytes(data.max_parquet_upload_bytes)],
    ["데이터셋 최대 행 수", `${formatNumber(data.max_import_rows)}행`],
    ["데이터셋 최대 열 수", `${formatNumber(data.max_import_columns)}열`],
    ["파일 불러오기 최대 처리 시간", `${formatNumber(data.import_timeout_seconds)}초`],
    ["동시에 불러올 수 있는 파일 수", `${formatNumber(data.import_max_concurrent)}개`],
    ["미리보기 한 번에 표시하는 최대 행 수", `${formatNumber(data.preview_max_rows)}행`],
    ["파이프라인 최대 실행 시간", `${formatNumber(data.pipeline_timeout_seconds)}초`],
    ["파이프라인 결합 결과 최대 행 수", `${formatNumber(data.pipeline_max_join_rows)}행`],
    [
      "SQL 결과 행 수",
      `기본 ${formatNumber(data.sql_default_rows)}행, 최대 ${formatNumber(data.sql_max_rows)}행`,
    ],
    ["SQL 최대 실행 시간", `${formatNumber(data.sql_timeout_seconds)}초`],
    ["동시에 실행할 수 있는 SQL 쿼리 수", `${formatNumber(data.sql_max_concurrent)}개`],
    ["분석 엔진 메모리 한도", `${formatNumber(data.sql_memory_limit_mb)} MiB`],
    ["품질 진단 최대 계산 시간", `${formatNumber(data.quality_timeout_seconds)}초`],
    ["내보내기 최대 파일 크기", formatBytes(data.max_export_bytes)],
    ["내보내기 최대 작성 시간", `${formatNumber(data.export_timeout_seconds)}초`],
    ["SQL 결과 파일 최대 행 수", `${formatNumber(data.sql_export_max_rows)}행`],
  ] as const;

  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-8 gap-y-2 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
