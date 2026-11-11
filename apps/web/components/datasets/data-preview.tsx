"use client";

import { useState } from "react";

import { PreviewTable } from "@/components/datasets/preview-table";
import { ErrorNotice } from "@/components/error-notice";
import { Pager } from "@/components/pager";
import { getPreview } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";
import type { Cell } from "@/lib/types/api";

type DataPreviewProps = {
  datasetId: string;
  versionId: string;
  pageSize: number;
};

/** Paged preview of one dataset version. The server caps the page size. */
export function DataPreview({
  datasetId,
  versionId,
  pageSize,
}: DataPreviewProps) {
  const [offset, setOffset] = useState(0);
  const preview = useApiQuery(
    `preview:${datasetId}:${versionId}:${offset}:${pageSize}`,
    (signal) =>
      getPreview(datasetId, versionId, { offset, limit: pageSize }, signal),
  );

  if (preview.error) {
    return (
      <ErrorNotice
        title="미리보기를 불러오지 못했습니다"
        error={preview.error}
        onRetry={preview.reload}
      />
    );
  }
  if (preview.data === null) {
    return (
      <p role="status" className="py-8 text-center text-sm text-muted-foreground">
        미리보기를 불러오는 중입니다…
      </p>
    );
  }

  const { columns, rows, total_rows: totalRows, limit } = preview.data;
  return (
    <div className="flex flex-col gap-3" aria-busy={preview.isLoading}>
      <PreviewTable
        columns={columns}
        rows={rows as Cell[][]}
        offset={preview.data.offset}
        caption="데이터 미리보기"
      />
      <Pager
        offset={preview.data.offset}
        limit={limit}
        total={totalRows}
        unit="행"
        disabled={preview.isLoading}
        onChange={setOffset}
      />
    </div>
  );
}
