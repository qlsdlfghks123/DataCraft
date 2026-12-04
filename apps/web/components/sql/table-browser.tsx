"use client";

import { ChevronRight, RefreshCw } from "lucide-react";
import { cn } from "cn";

import { TypeBadge } from "@/components/datasets/type-badge";
import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import type { ApiQuery } from "@/lib/api/use-api-query";
import { formatNumber } from "@/lib/format";
import { quoteIdentifier, starterQuery } from "@/lib/sql/model";
import type { SqlTables } from "@/lib/types/api";

type TableBrowserProps = {
  tables: ApiQuery<SqlTables>;
  /** True when the editor holds no text, so an example may be written into it. */
  editorEmpty: boolean;
  /** Puts text at the editor's cursor. */
  onInsert: (text: string) => void;
  /** Replaces the (empty) editor text. */
  onWrite: (text: string) => void;
  /** Layout classes for the list of datasets (for example a height limit). */
  listClassName?: string;
};

/**
 * The datasets a query may read and their columns. A name always means the
 * latest version of the dataset; the buttons write names into the editor with
 * the quoting they need.
 */
export function TableBrowser({
  tables,
  editorEmpty,
  onInsert,
  onWrite,
  listClassName,
}: TableBrowserProps) {
  return (
    <section
      aria-labelledby="sql-tables-heading"
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="sql-tables-heading" className="text-sm font-semibold">
          사용할 수 있는 데이터셋
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="데이터셋 목록 새로 고침"
          disabled={tables.isLoading}
          onClick={tables.reload}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      </div>
      {tables.error ? (
        <ErrorNotice
          title="데이터셋 목록을 불러오지 못했습니다"
          error={tables.error}
          onRetry={tables.reload}
        />
      ) : tables.data === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          데이터셋 목록을 불러오는 중입니다…
        </p>
      ) : tables.data.tables.length === 0 ? (
        <p className="rounded-xl border border-border bg-muted/50 px-3 py-6 text-center text-sm text-muted-foreground">
          아직 데이터셋이 없습니다. 데이터셋 화면에서 파일을 먼저 불러와 주세요.
        </p>
      ) : (
        <ul
          className={cn(
            "flex flex-col divide-y divide-border overflow-hidden rounded-2xl border border-border/60 bg-card",
            listClassName,
          )}
        >
          {tables.data.tables.map((table) => (
            <li key={table.dataset_id}>
              <details className="group">
                <summary className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-sm outline-none select-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
                  <ChevronRight
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium" title={table.name}>
                    {table.name}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    v{table.version_number} · {formatNumber(table.row_count)}행
                  </span>
                </summary>
                <div className="flex flex-col gap-2 border-t border-border bg-muted/30 px-3 py-2">
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      aria-label={`${table.name} 이름을 쿼리에 넣기`}
                      onClick={() => onInsert(quoteIdentifier(table.name))}
                    >
                      이름 넣기
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      aria-label={`${table.name} 예시 쿼리 쓰기`}
                      disabled={!editorEmpty}
                      title={
                        editorEmpty
                          ? undefined
                          : "편집기가 비어 있을 때 쓸 수 있습니다."
                      }
                      onClick={() => onWrite(starterQuery(table.name))}
                    >
                      예시 쿼리
                    </Button>
                  </div>
                  <ul
                    aria-label={`${table.name}의 열`}
                    className="flex flex-col gap-0.5"
                  >
                    {table.columns.map((column) => (
                      <li key={column.name}>
                        <button
                          type="button"
                          aria-label={`${column.name} 열 이름을 쿼리에 넣기`}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                          onClick={() => onInsert(quoteIdentifier(column.name))}
                        >
                          <span className="min-w-0 truncate font-mono text-xs">
                            {column.name}
                          </span>
                          <TypeBadge type={column.type} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
