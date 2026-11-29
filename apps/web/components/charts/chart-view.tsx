"use client";

import { useMemo } from "react";
import { ChevronRight } from "lucide-react";

import { ChartCanvas } from "@/components/charts/chart-canvas";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CHART_TYPE_LABELS, describeChart } from "@/lib/charts/model";
import { buildOption, buildTable, dataNotes, isEmptyData } from "@/lib/charts/option";
import { formatNumber } from "@/lib/format";
import type { ChartConfig, ChartData } from "@/lib/types/api";
import { cn } from "@/lib/utils";

/** Rows of the table view shown at once; the chart itself is not affected. */
const TABLE_ROWS = 200;

type ChartViewProps = {
  config: ChartConfig;
  data: ChartData;
  /** Size of the drawing area. Defaults to a fixed height. */
  canvasClassName?: string;
};

/**
 * A chart with everything needed to read it without seeing it: a text
 * description, notes about what was cut off or left out, and the same numbers
 * as a table.
 */
export function ChartView({ config, data, canvasClassName }: ChartViewProps) {
  const option = useMemo(() => buildOption(config, data), [config, data]);
  const notes = dataNotes(data);
  const summary = describeChart(config);
  const label = `${CHART_TYPE_LABELS[config.chart_type]} 차트: ${summary}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {isEmptyData(data) ? (
        <p className="flex flex-1 items-center justify-center rounded-lg bg-muted/50 px-4 py-10 text-center text-sm text-muted-foreground">
          표시할 값이 없습니다. 선택한 열에 값이 있는지 확인해 주세요.
        </p>
      ) : (
        <ChartCanvas option={option} label={label} className={canvasClassName} />
      )}
      {notes.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      <details className="group text-sm">
        <summary className="flex w-fit cursor-pointer items-center gap-1 rounded-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 transition-transform group-open:rotate-90"
          />
          표로 보기
        </summary>
        <ChartDataTable config={config} data={data} className="mt-2 max-h-72" />
      </details>
    </div>
  );
}

/**
 * The numbers of a chart as a table: the table view under a chart, and a
 * dashboard widget shown as a table (T43).
 */
export function ChartDataTable({
  config,
  data,
  className,
}: {
  config: ChartConfig;
  data: ChartData;
  className?: string;
}) {
  const table = useMemo(() => buildTable(config, data), [config, data]);
  const summary = describeChart(config);
  const shownRows = table.rows.slice(0, TABLE_ROWS);
  return (
    <>
      <div className={cn("overflow-auto rounded-lg border border-border", className)}>
        <Table>
          <caption className="sr-only">{summary} 값 표</caption>
          <TableHeader>
            <TableRow>
              {table.headers.map((header, index) => (
                <TableHead key={index} scope="col" className={index > 0 ? "text-right" : undefined}>
                  {header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shownRows.map((row, rowIndex) => (
              <TableRow key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <TableCell
                    key={cellIndex}
                    className={cellIndex > 0 ? "text-right tabular-nums" : "max-w-80 truncate"}
                  >
                    {cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {table.rows.length > shownRows.length ? (
        <p className="mt-1 text-xs text-muted-foreground">
          표에는 {formatNumber(table.rows.length)}개 중 처음 {formatNumber(shownRows.length)}개만
          표시했습니다.
        </p>
      ) : null}
    </>
  );
}
