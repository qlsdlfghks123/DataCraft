"use client";

import { useMemo, useRef, useState } from "react";
import { ChevronRight, ImageDown } from "lucide-react";

import { ChartCanvas, type ChartImageHandle } from "@/components/charts/chart-canvas";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { imageFileName, saveFile } from "@/lib/charts/image";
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
  /**
   * Name of the saved image. With a name, an "이미지로 저장" button saves the
   * chart as drawn as a PNG file (T44).
   */
  imageName?: string;
};

/**
 * A chart with everything needed to read it without seeing it: a text
 * description, notes about what was cut off or left out, and the same numbers
 * as a table.
 */
export function ChartView({ config, data, canvasClassName, imageName }: ChartViewProps) {
  const option = useMemo(() => buildOption(config, data), [config, data]);
  const canvas = useRef<ChartImageHandle>(null);
  const [saving, setSaving] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const empty = isEmptyData(data);
  const notes = dataNotes(data);
  const summary = describeChart(config);
  const label = `${CHART_TYPE_LABELS[config.chart_type]} 차트: ${summary}`;

  async function saveImage() {
    const handle = canvas.current;
    if (handle === null || imageName === undefined) {
      return;
    }
    setSaving(true);
    setImageError(null);
    try {
      saveFile(await handle.toPng(), imageFileName(imageName));
    } catch (error) {
      setImageError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {empty ? (
        <p className="flex flex-1 items-center justify-center rounded-lg bg-muted/50 px-4 py-10 text-center text-sm text-muted-foreground">
          표시할 값이 없습니다. 선택한 열에 값이 있는지 확인해 주세요.
        </p>
      ) : (
        <ChartCanvas ref={canvas} option={option} label={label} className={canvasClassName} />
      )}
      {notes.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-start gap-2 print:hidden">
        <details className="group min-w-0 flex-1 text-sm">
          <summary className="flex w-fit cursor-pointer items-center gap-1 rounded-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 transition-transform group-open:rotate-90"
            />
            표로 보기
          </summary>
          <ChartDataTable config={config} data={data} className="mt-2 max-h-72" />
        </details>
        {imageName !== undefined && !empty ? (
          <Button
            variant="ghost"
            size="xs"
            aria-label={`${imageName} 이미지로 저장`}
            disabled={saving}
            onClick={() => void saveImage()}
          >
            <ImageDown aria-hidden="true" />
            {saving ? "만드는 중…" : "이미지로 저장"}
          </Button>
        ) : null}
      </div>
      {imageError ? (
        <p role="alert" className="text-xs text-destructive">
          이미지를 저장하지 못했습니다. {imageError}
        </p>
      ) : null}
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
