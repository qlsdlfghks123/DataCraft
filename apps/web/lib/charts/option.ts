/**
 * Turns chart data from the API into an ECharts option, a plain table and the
 * notes that say what was cut off or left out. Pure functions, no DOM.
 *
 * Marks follow one spec for every chart: a single series in one color, thin
 * bars with a rounded data end, 2px lines, hairline solid gridlines, and
 * axis text in muted ink. Tooltips are drawn as chart text (`richText`), so
 * values from a dataset are never inserted as HTML.
 */
import type { EChartsCoreOption } from "echarts/core";

import {
  CHART_AXIS,
  COLOR_TOKENS,
  DARK_CHART_AXIS,
  DARK_COLOR_TOKENS,
} from "@/lib/design/tokens";
import type { ResolvedTheme } from "@/lib/theme";
import { describeDimension, describeMeasure } from "@/lib/charts/model";
import { formatNumber } from "@/lib/format";
import type {
  BinsData,
  ChartConfig,
  ChartData,
  PointsData,
  SeriesData,
} from "@/lib/types/api";

/** Chart colors, all taken from the app tokens (lib/design/tokens.ts, ADR-025). */
export const CHART_THEME = {
  series: COLOR_TOKENS["chart-1"].hex,
  surface: COLOR_TOKENS.card.hex,
  textPrimary: COLOR_TOKENS.foreground.hex,
  textSecondary: COLOR_TOKENS["muted-foreground"].hex,
  textMuted: COLOR_TOKENS["muted-foreground"].hex,
  axis: CHART_AXIS.hex,
  grid: COLOR_TOKENS.border.hex,
} as const;

/** The same roles in the dark theme (ADR-041). */
export const DARK_CHART_THEME: Record<keyof typeof CHART_THEME, string> = {
  series: DARK_COLOR_TOKENS["chart-1"].hex,
  surface: DARK_COLOR_TOKENS.card.hex,
  textPrimary: DARK_COLOR_TOKENS.foreground.hex,
  textSecondary: DARK_COLOR_TOKENS["muted-foreground"].hex,
  textMuted: DARK_COLOR_TOKENS["muted-foreground"].hex,
  axis: DARK_CHART_AXIS.hex,
  grid: DARK_COLOR_TOKENS.border.hex,
};

/** The chart colors of a theme. */
export function chartTheme(theme: ResolvedTheme): Record<keyof typeof CHART_THEME, string> {
  return theme === "dark" ? DARK_CHART_THEME : CHART_THEME;
}

const DARK_SWAP = new Map<string, string>(
  (Object.keys(CHART_THEME) as (keyof typeof CHART_THEME)[]).map((role) => [
    CHART_THEME[role],
    DARK_CHART_THEME[role],
  ]),
);

function swapColors(value: unknown): unknown {
  if (typeof value === "string") {
    return DARK_SWAP.get(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map(swapColors);
  }
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      // `data` holds the dataset's own values, which may look like a color.
      Object.entries(value).map(([key, item]) => [key, key === "data" ? item : swapColors(item)]),
    );
  }
  return value;
}

/**
 * The option drawn in a theme. `buildOption` always uses the light colors; in
 * the dark theme each of them is swapped for its dark counterpart. Only plain
 * objects and arrays are copied, so functions (formatters) stay as they are,
 * and `data` arrays (values from the dataset) are left alone.
 */
export function themedOption(option: EChartsCoreOption, theme: ResolvedTheme): EChartsCoreOption {
  return theme === "dark" ? (swapColors(option) as EChartsCoreOption) : option;
}

/** The label shown for an empty (null) group. */
export const EMPTY_LABEL = "(빈 값)";

const compactFormat = new Intl.NumberFormat("ko-KR", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const valueFormat = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 4 });

/** A value as text: full under 10,000 on axes, compact above. */
export function formatAxisValue(value: number): string {
  return Math.abs(value) >= 10_000 ? compactFormat.format(value) : valueFormat.format(value);
}

export function formatValue(value: number | null): string {
  return value === null ? "–" : valueFormat.format(value);
}

const EXACT_NUMBER = /^(-?)(\d+)(\.\d+)?$/;

/**
 * Exact decimal text from the server with digit grouping and every digit
 * kept ("12345678901234567.89" → "12,345,678,901,234,567.89"). It is never
 * turned into a JavaScript number, which would round it.
 */
export function formatExact(text: string): string {
  const match = EXACT_NUMBER.exec(text);
  if (!match) {
    return text;
  }
  const [, sign = "", whole = "", fraction = ""] = match;
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction}`;
}

/** A value as shown in a tooltip or the table: the exact text when there is one. */
export function displayValue(value: number | null, exact: string | null | undefined): string {
  return exact === null || exact === undefined ? formatValue(value) : formatExact(exact);
}

function seriesText(data: SeriesData, index: number): string {
  return displayValue(data.values[index] ?? null, data.exact_values[index]);
}

function pointText(data: PointsData, index: number): [string, string] {
  const [x, y] = data.points[index] ?? [null, null];
  const [exactX, exactY] = data.exact_points[index] ?? [null, null];
  return [displayValue(x, exactX), displayValue(y, exactY)];
}

export function categoryLabel(category: unknown): string {
  if (category === null || category === undefined) {
    return EMPTY_LABEL;
  }
  if (typeof category === "boolean") {
    return category ? "true" : "false";
  }
  return String(category);
}

type XAxisKind = "category" | "value" | "time";

const ISO_DATE = /^\d{4}(-\d{2}(-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?)?)?$/;

/**
 * How a line's x values are laid out: numbers on a value axis, dates on a
 * time axis (so gaps in time stay visible), anything else as categories.
 */
export function lineAxisKind(categories: readonly unknown[]): XAxisKind {
  if (categories.length === 0) {
    return "category";
  }
  if (categories.every((item) => typeof item === "number")) {
    return "value";
  }
  if (categories.every((item) => typeof item === "string" && ISO_DATE.test(item))) {
    return "time";
  }
  return "category";
}

const TEXT_STYLE = { color: CHART_THEME.textMuted, fontSize: 12 };
/** Tick labels of a time axis, by the unit ECharts chose for the tick. */
export const TIME_LABELS = {
  year: "{yyyy}년",
  month: "{M}월",
  day: "{M}/{d}",
  hour: "{HH}:{mm}",
  minute: "{HH}:{mm}",
  second: "{HH}:{mm}:{ss}",
  millisecond: "{HH}:{mm}:{ss}",
} as const;

function valueAxis(name: string, wholeNumbers = false) {
  return {
    type: "value" as const,
    // A count has no half steps.
    ...(wholeNumbers ? { minInterval: 1 } : {}),
    name,
    nameLocation: "end" as const,
    nameGap: 12,
    nameTextStyle: { ...TEXT_STYLE, align: "left" as const },
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { ...TEXT_STYLE, formatter: (value: number) => formatAxisValue(value) },
    splitLine: { lineStyle: { color: CHART_THEME.grid, width: 1, type: "solid" as const } },
  };
}

function baseAxis(extra: Record<string, unknown>) {
  return {
    axisLine: { lineStyle: { color: CHART_THEME.axis, width: 1 } },
    axisTick: { show: false },
    splitLine: { show: false },
    ...extra,
  };
}

function categoryAxis(labels: string[], name: string) {
  return baseAxis({
    type: "category",
    data: labels,
    name,
    nameLocation: "middle",
    nameGap: 30,
    nameTextStyle: TEXT_STYLE,
    axisLabel: { ...TEXT_STYLE, hideOverlap: true, width: 96, overflow: "truncate" },
  });
}

function tooltip(trigger: "item" | "axis") {
  return {
    trigger,
    // Drawn inside the chart as text: dataset values never become HTML.
    renderMode: "richText" as const,
    confine: true,
    backgroundColor: CHART_THEME.surface,
    borderColor: CHART_THEME.axis,
    borderWidth: 1,
    textStyle: { color: CHART_THEME.textPrimary, fontSize: 12 },
    axisPointer: {
      type: "line" as const,
      lineStyle: { color: CHART_THEME.axis, width: 1, type: "solid" as const },
    },
  };
}

function countsRows(config: ChartConfig): boolean {
  return (
    (config.chart_type === "bar" || config.chart_type === "line") &&
    config.y.function === "count"
  );
}

const GRID = { left: 12, right: 20, top: 36, bottom: 40, containLabel: true };

function barOption(config: ChartConfig, data: SeriesData): EChartsCoreOption {
  const labels = data.categories.map(categoryLabel);
  const measure = describeMeasure(config);
  return {
    animation: false,
    grid: GRID,
    tooltip: {
      ...tooltip("item"),
      formatter: (item: { dataIndex: number }) =>
        `${labels[item.dataIndex]}\n${measure}: ${seriesText(data, item.dataIndex)}`,
    },
    xAxis: categoryAxis(labels, describeDimension(config)),
    yAxis: valueAxis(measure, countsRows(config)),
    series: [
      {
        type: "bar",
        name: measure,
        // The rounded end is the data end: the top of a positive bar, the
        // bottom of a negative one. The end on the baseline stays square.
        data: data.values.map((value) =>
          value !== null && value < 0
            ? { value, itemStyle: { borderRadius: [0, 0, 4, 4] } }
            : value,
        ),
        barMaxWidth: 24,
        itemStyle: { color: CHART_THEME.series, borderRadius: [4, 4, 0, 0] },
        emphasis: { itemStyle: { color: CHART_THEME.series, opacity: 0.8 } },
      },
    ],
  };
}

function lineOption(config: ChartConfig, data: SeriesData): EChartsCoreOption {
  const kind = lineAxisKind(data.categories);
  const labels = data.categories.map(categoryLabel);
  const measure = describeMeasure(config);
  const dimension = describeDimension(config);
  const xAxis =
    kind === "category"
      ? { ...categoryAxis(labels, dimension), boundaryGap: false }
      : baseAxis({
          type: kind,
          name: dimension,
          nameLocation: "middle",
          nameGap: 30,
          nameTextStyle: TEXT_STYLE,
          scale: true,
          axisLabel: {
            ...TEXT_STYLE,
            hideOverlap: true,
            // Numeric date parts only, so tick labels do not depend on a locale table.
            ...(kind === "time" ? { formatter: TIME_LABELS } : {}),
          },
        });
  return {
    animation: false,
    grid: GRID,
    tooltip: {
      ...tooltip("axis"),
      formatter: (items: { dataIndex: number }[]) => {
        const index = items[0]?.dataIndex ?? 0;
        return `${labels[index]}\n${measure}: ${seriesText(data, index)}`;
      },
    },
    xAxis,
    yAxis: valueAxis(measure, countsRows(config)),
    series: [
      {
        type: "line",
        name: measure,
        data:
          kind === "category"
            ? data.values
            : data.categories.map((category, index) => [category, data.values[index]]),
        // A missing value is a gap, not a line drawn through zero.
        connectNulls: false,
        symbol: "circle",
        symbolSize: 8,
        showSymbol: data.values.length <= 60,
        lineStyle: { color: CHART_THEME.series, width: 2, join: "round", cap: "round" },
        itemStyle: {
          color: CHART_THEME.series,
          borderColor: CHART_THEME.surface,
          borderWidth: 2,
        },
      },
    ],
  };
}

function scatterOption(config: ChartConfig, data: PointsData): EChartsCoreOption {
  const [xName, yName] = config.chart_type === "scatter" ? [config.x, config.y] : ["", ""];
  return {
    animation: false,
    grid: GRID,
    tooltip: {
      ...tooltip("item"),
      formatter: (item: { dataIndex: number }) => {
        const [x, y] = pointText(data, item.dataIndex);
        return `${xName}: ${x}\n${yName}: ${y}`;
      },
    },
    xAxis: {
      ...valueAxis(xName),
      nameLocation: "middle",
      nameGap: 30,
      nameTextStyle: TEXT_STYLE,
      scale: true,
      axisLine: { show: true, lineStyle: { color: CHART_THEME.axis, width: 1 } },
      splitLine: { show: false },
    },
    yAxis: { ...valueAxis(yName), scale: true },
    series: [
      {
        type: "scatter",
        data: data.points,
        symbolSize: 8,
        itemStyle: {
          color: CHART_THEME.series,
          opacity: 0.8,
          borderColor: CHART_THEME.surface,
          borderWidth: 1,
        },
      },
    ],
  };
}

/** "10 – 20": one histogram range. */
export function binLabel(bin: { start: number; end: number }): string {
  return `${valueFormat.format(bin.start)} – ${valueFormat.format(bin.end)}`;
}

function histogramOption(config: ChartConfig, data: BinsData): EChartsCoreOption {
  const column = config.chart_type === "histogram" ? config.column : "";
  const labels = data.bins.map(binLabel);
  return {
    animation: false,
    grid: GRID,
    tooltip: {
      ...tooltip("item"),
      formatter: (item: { dataIndex: number }) =>
        `${labels[item.dataIndex]}\n행 수: ${formatNumber(data.bins[item.dataIndex]?.count ?? 0)}`,
    },
    xAxis: categoryAxis(labels, column),
    yAxis: valueAxis("행 수", true),
    series: [
      {
        type: "bar",
        name: "행 수",
        data: data.bins.map((bin) => bin.count),
        // Neighbouring ranges touch, separated only by a thin surface gap.
        barCategoryGap: "6%",
        itemStyle: { color: CHART_THEME.series, borderRadius: [2, 2, 0, 0] },
        emphasis: { itemStyle: { color: CHART_THEME.series, opacity: 0.8 } },
      },
    ],
  };
}

export function buildOption(config: ChartConfig, data: ChartData): EChartsCoreOption {
  if (data.kind === "points") {
    return scatterOption(config, data);
  }
  if (data.kind === "bins") {
    return histogramOption(config, data);
  }
  return config.chart_type === "line" ? lineOption(config, data) : barOption(config, data);
}

/** True when there is nothing to draw. */
export function isEmptyData(data: ChartData): boolean {
  if (data.kind === "series") {
    return data.values.every((value) => value === null);
  }
  return data.kind === "points" ? data.points.length === 0 : data.bins.length === 0;
}

export type ChartTable = { headers: string[]; rows: string[][] };

/** The same numbers the chart draws, as text: its non-visual alternative. */
export function buildTable(config: ChartConfig, data: ChartData): ChartTable {
  if (data.kind === "series") {
    return {
      headers: [describeDimension(config) || "범주", describeMeasure(config) || "값"],
      rows: data.categories.map((category, index) => [
        categoryLabel(category),
        seriesText(data, index),
      ]),
    };
  }
  if (data.kind === "points") {
    const [xName, yName] = config.chart_type === "scatter" ? [config.x, config.y] : ["x", "y"];
    return {
      headers: [xName, yName],
      rows: data.points.map((_point, index) => pointText(data, index)),
    };
  }
  return {
    headers: ["구간", "행 수"],
    rows: data.bins.map((bin) => [binLabel(bin), formatNumber(bin.count)]),
  };
}

/** Said when a drawn value is a float approximation of the stored value (ADR-017). */
export const APPROXIMATE_NOTE =
  "차트의 막대·선·점 위치는 실수 근삿값입니다. 정확한 값은 툴팁과 ‘표로 보기’에서 확인하세요.";
export const APPROXIMATE_BINS_NOTE =
  "구간 경계는 실수로 계산한 근삿값입니다. 이 열에는 실수로 정확히 나타낼 수 없는 값이 있습니다.";

/** What the chart does not show: cut-off groups, sampling, rows left out, approximations. */
export function dataNotes(data: ChartData): string[] {
  const notes: string[] = [];
  if (data.approximate) {
    notes.push(data.kind === "bins" ? APPROXIMATE_BINS_NOTE : APPROXIMATE_NOTE);
  }
  if (data.kind === "series") {
    if (data.truncated) {
      notes.push(
        `그룹 ${formatNumber(data.total_groups)}개 중 ${formatNumber(data.categories.length)}개만 표시했습니다.`,
      );
    }
    if (data.excluded_rows > 0) {
      notes.push(`가로축 값이 비어 있는 ${formatNumber(data.excluded_rows)}행은 제외했습니다.`);
    }
    return notes;
  }
  if (data.kind === "points" && data.sampled) {
    notes.push(
      `값이 있는 ${formatNumber(data.valid_rows)}행 중 고르게 뽑은 ${formatNumber(data.points.length)}개 점만 표시했습니다.`,
    );
  }
  const excluded = data.row_count - data.valid_rows;
  if (excluded > 0) {
    notes.push(`값이 비어 있거나 숫자가 아닌 ${formatNumber(excluded)}행은 제외했습니다.`);
  }
  return notes;
}
