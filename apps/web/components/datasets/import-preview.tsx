"use client";

import { useId } from "react";

import { PreviewTable } from "@/components/datasets/preview-table";
import { SchemaTable } from "@/components/datasets/schema-table";
import { formatNumber } from "@/lib/format";
import type { Cell, CsvEncoding, ImportPreview } from "@/lib/types/api";

const ENCODING_NAMES: Record<CsvEncoding, string> = {
  "utf-8": "UTF-8",
  cp949: "CP949",
};

/** "3행 · 2열 · UTF-8 (파일 내용으로 고름)" — what the file was read as. */
export function previewSummary(preview: ImportPreview): string {
  const parts = [
    `${formatNumber(preview.row_count)}행`,
    `${formatNumber(preview.column_count)}열`,
  ];
  if (preview.encoding) {
    const detected = preview.encoding_detected ? " (파일 내용으로 고름)" : "";
    parts.push(`${ENCODING_NAMES[preview.encoding]}${detected}`);
  }
  if (preview.sheet !== null) {
    parts.push(`‘${preview.sheet}’ 시트`);
  }
  return parts.join(" · ");
}

/**
 * What importing a file would give, read by the server with the import's own
 * rules (T32). Nothing is stored until the user presses "불러오기".
 */
export function ImportPreviewView({ preview }: { preview: ImportPreview }) {
  const headingId = useId();
  const rows = preview.rows as Cell[][];
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <div>
        <h3 id={headingId} className="font-semibold">
          불러오기 전 미리보기
        </h3>
        <p className="text-sm text-muted-foreground">
          {previewSummary(preview)}. 아직 저장하지 않았습니다. 확인한 뒤
          “불러오기”를 누르세요.
        </p>
      </div>
      {preview.warnings.length > 0 ? (
        <div>
          <h4 className="text-sm font-medium">확인할 점</h4>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {preview.warnings.map((warning) => (
              <li key={warning.code}>{warning.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <h4 className="text-sm font-medium">열 이름과 자료형</h4>
        <SchemaTable columns={preview.columns} rowCount={preview.row_count} />
      </div>
      <div className="flex flex-col gap-1.5">
        <h4 className="text-sm font-medium">
          처음 {formatNumber(rows.length)}행
        </h4>
        <PreviewTable
          columns={preview.columns}
          rows={rows}
          offset={0}
          caption={`불러오기 전 처음 ${rows.length}행`}
        />
      </div>
    </section>
  );
}
