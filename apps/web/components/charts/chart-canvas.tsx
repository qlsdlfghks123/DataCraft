"use client";

import { useEffect, useRef } from "react";
import { BarChart, LineChart, ScatterChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import {
  init,
  use as registerComponents,
  type EChartsCoreOption,
  type EChartsType,
} from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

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

type ChartCanvasProps = {
  option: EChartsCoreOption;
  /** What the chart shows, read by assistive technology in place of the drawing. */
  label: string;
  className?: string;
};

/**
 * Draws an ECharts option as SVG and keeps it sized to its container. The
 * numbers are also available as a table next to every chart (`ChartView`).
 */
export function ChartCanvas({ option, label, className }: ChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsType | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    const chart = init(container, null, { renderer: "svg" });
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(container);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    // Replace, not merge: a new chart type must not inherit the old axes.
    chartRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={label}
      className={className ?? "h-80 w-full"}
    />
  );
}
