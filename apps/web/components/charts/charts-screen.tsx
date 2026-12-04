"use client";

import { useState } from "react";
import Link from "next/link";
import { ChartColumn, Plus } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { ErrorNotice } from "@/components/error-notice";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { deleteChart, listCharts } from "@/lib/api/charts";
import { ApiError, toApiError } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/use-api-query";
import { ChartTypeIcon } from "@/lib/charts/icons";
import { CHART_TYPE_LABELS, describeChart } from "@/lib/charts/model";
import { formatDateTime } from "@/lib/format";
import type { Chart } from "@/lib/types/api";

function DeleteControl({
  chart,
  busy,
  confirming,
  onAsk,
  onCancel,
  onDelete,
}: {
  chart: Chart;
  busy: boolean;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  if (!confirming) {
    return (
      <Button
        variant="ghost"
        size="sm"
        aria-label={`${chart.name} 삭제`}
        disabled={busy}
        onClick={onAsk}
      >
        삭제
      </Button>
    );
  }
  return (
    <span className="flex items-center justify-end gap-1.5">
      <span className="text-xs text-muted-foreground">삭제할까요?</span>
      <Button
        variant="destructive"
        size="sm"
        aria-label={`${chart.name} 삭제 확인`}
        disabled={busy}
        onClick={onDelete}
      >
        삭제
      </Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={onCancel}>
        취소
      </Button>
    </span>
  );
}

/** `/charts`: the saved charts, with a way to make a new one. */
export function ChartsScreen() {
  const charts = useApiQuery("charts", listCharts);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<ApiError | null>(null);

  async function remove(chart: Chart) {
    setDeletingId(chart.id);
    setDeleteError(null);
    try {
      await deleteChart(chart.id);
      charts.reload();
    } catch (error) {
      setDeleteError(toApiError(error));
    }
    setDeletingId(null);
    setConfirmingId(null);
  }

  const newChartLink = (
    <Link href="/charts/new" className={buttonVariants({ className: "w-fit" })}>
      <Plus aria-hidden="true" />
      새 차트 만들기
    </Link>
  );

  if (charts.error) {
    return (
      <ErrorNotice
        title="차트 목록을 불러오지 못했습니다"
        error={charts.error}
        onRetry={charts.reload}
      />
    );
  }
  if (charts.data === null) {
    return (
      <p role="status" className="py-8 text-center text-sm text-muted-foreground">
        차트 목록을 불러오는 중입니다…
      </p>
    );
  }
  if (charts.data.total === 0) {
    return (
      <EmptyState
        icon={ChartColumn}
        title="저장한 차트가 없습니다"
        description="데이터셋의 열을 골라 막대, 선, 산점도, 히스토그램 차트를 만들고 저장할 수 있습니다."
      >
        {newChartLink}
      </EmptyState>
    );
  }

  return (
    <section aria-labelledby="chart-list-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <h2 id="chart-list-heading" className="text-base font-semibold">
          저장한 차트
        </h2>
        {newChartLink}
      </div>
      {deleteError ? (
        <ErrorNotice title="차트를 삭제하지 못했습니다" error={deleteError} />
      ) : null}
      <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card">
        <Table>
          <caption className="sr-only">저장한 차트 목록</caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">이름</TableHead>
              <TableHead scope="col">종류</TableHead>
              <TableHead scope="col">내용</TableHead>
              <TableHead scope="col">데이터셋</TableHead>
              <TableHead scope="col">수정한 날짜</TableHead>
              <TableHead scope="col" className="text-right">
                <span className="sr-only">작업</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {charts.data.items.map((chart) => (
              <TableRow key={chart.id}>
                <TableCell className="max-w-64 truncate font-medium">
                  <Link
                    href={`/charts/${chart.id}`}
                    className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {chart.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-1.5">
                    <ChartTypeIcon
                      type={chart.chart_type}
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    {CHART_TYPE_LABELS[chart.chart_type]}
                  </span>
                </TableCell>
                <TableCell className="max-w-64 truncate text-muted-foreground">
                  {describeChart(chart.config)}
                </TableCell>
                <TableCell className="max-w-64">
                  <span className="flex items-center gap-2">
                    <span className="truncate">
                      {chart.source.dataset_name} v{chart.source.version_number}
                    </span>
                    {chart.source.latest_version_id !== chart.source.version_id ? (
                      <Badge variant="outline" className="font-normal">
                        새 버전 있음
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="text-muted-foreground tabular-nums">
                  {formatDateTime(chart.updated_at)}
                </TableCell>
                <TableCell className="text-right">
                  <DeleteControl
                    chart={chart}
                    busy={deletingId !== null}
                    confirming={confirmingId === chart.id}
                    onAsk={() => setConfirmingId(chart.id)}
                    onCancel={() => setConfirmingId(null)}
                    onDelete={() => void remove(chart)}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
