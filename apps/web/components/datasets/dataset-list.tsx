"use client";

import Link from "next/link";
import { Database } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { ErrorNotice } from "@/components/error-notice";
import { Pager } from "@/components/pager";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ApiQuery } from "@/lib/api/use-api-query";
import { FORMAT_LABELS, formatDateTime, formatNumber } from "@/lib/format";
import type { DatasetList as DatasetListData } from "@/lib/types/api";

type DatasetListProps = {
  query: ApiQuery<DatasetListData>;
  onPageChange: (offset: number) => void;
};

export function DatasetList({ query, onPageChange }: DatasetListProps) {
  if (query.error) {
    return (
      <ErrorNotice
        title="데이터셋 목록을 불러오지 못했습니다"
        error={query.error}
        onRetry={query.reload}
      />
    );
  }
  if (query.data === null) {
    return (
      <p role="status" className="py-8 text-center text-sm text-muted-foreground">
        데이터셋 목록을 불러오는 중입니다…
      </p>
    );
  }
  if (query.data.total === 0) {
    return (
      <EmptyState
        icon={Database}
        title="데이터셋이 없습니다"
        description="위에서 파일을 불러오면 이곳에 데이터셋이 표시됩니다."
      />
    );
  }

  const { items, offset, limit, total } = query.data;
  return (
    <div className="flex flex-col gap-3" aria-busy={query.isLoading}>
      <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card">
        <Table>
          <caption className="sr-only">데이터셋 목록</caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">이름</TableHead>
              <TableHead scope="col">형식</TableHead>
              <TableHead scope="col" className="text-right">
                행
              </TableHead>
              <TableHead scope="col" className="text-right">
                열
              </TableHead>
              <TableHead scope="col" className="text-right">
                버전
              </TableHead>
              <TableHead scope="col">만든 날짜</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              const latest = item.latest_version;
              const format = latest?.source_file?.format;
              return (
                <TableRow key={item.id}>
                  <TableCell className="max-w-96 truncate font-medium">
                    <Link
                      href={`/datasets/${item.id}`}
                      className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {item.name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {format ? (FORMAT_LABELS[format] ?? format) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {latest ? formatNumber(latest.row_count) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {latest ? formatNumber(latest.column_count) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatNumber(item.version_count)}
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {formatDateTime(item.created_at)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <Pager
        offset={offset}
        limit={limit}
        total={total}
        unit="개"
        disabled={query.isLoading}
        onChange={onPageChange}
      />
    </div>
  );
}
