"use client";

import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { BarChart, LineChart, ScatterChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import {
  init,
  use as registerComponents,
  type EChartsCoreOption,
  type EChartsType,
} from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

import { svgToPng } from "@/lib/charts/image";
import { chartTheme, themedOption } from "@/lib/charts/option";
import { currentTheme } from "@/lib/theme";
import { useResolvedTheme } from "@/lib/use-theme";

// Only the pieces the four chart types need are bundled. ECharts ships with
// the app; nothing is loaded from the network.
registerComponents([
  BarChart,
  LineChart,
  ScatterChart,
  GridComponent,
  TooltipComponent,
  SVGRenderer,
]);

/** What a drawn chart can do besides being looked at (T44). */
export type ChartImageHandle = {
  /** The chart as drawn now, as a PNG file. */
  toPng: () => Promise<Blob>;
};

type ChartCanvasProps = {
  option: EChartsCoreOption;
  /** What the chart shows, read by assistive technology in place of the drawing. */
  label: string;
  className?: string;
  ref?: Ref<ChartImageHandle>;
};

/**
 * Draws an ECharts option as SVG and keeps it sized to its container. The
 * numbers are also available as a table next to every chart (`ChartView`).
 */
export function ChartCanvas({ option, label, className, ref }: ChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const theme = useResolvedTheme();

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    const chart = init(container, null, { renderer: "svg" });
    chartRef.current = chart;
    // ECharts draws its SVG at a fixed pixel size without a viewBox. With one,
    // the print styles can scale the drawing to the tile on paper, where the
    // page is laid out again without a resize being drawn first (T44).
    chart.on("rendered", () => {
      const viewBox = `0 0 ${chart.getWidth()} ${chart.getHeight()}`;
      const svg = container.querySelector("svg");
      if (svg !== null && svg.getAttribute("viewBox") !== viewBox) {
        svg.setAttribute("viewBox", viewBox);
      }
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(container);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      toPng: async () => {
        const chart = chartRef.current;
        if (chart === null) {
          throw new Error("차트가 아직 그려지지 않았습니다.");
        }
        return svgToPng(chart.renderToSVGString(), chart.getWidth(), chart.getHeight(), {
          // The PNG keeps the background the chart is drawn on.
          background: chartTheme(currentTheme()).surface,
        });
      },
    }),
    [],
  );

  useEffect(() => {
    // Replace, not merge: a new chart type must not inherit the old axes.
    chartRef.current?.setOption(themedOption(option, theme), { notMerge: true });
  }, [option, theme]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={label}
      // Print styles scale the drawing to the tile (globals.css, T44).
      data-chart-canvas=""
      className={className ?? "h-80 w-full"}
    />
  );
}
