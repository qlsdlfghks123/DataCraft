import { describe, expect, it } from "vitest";

import {
  CHART_THEME,
  EMPTY_LABEL,
  DARK_CHART_THEME,
  binLabel,
  buildOption,
  buildTable,
  categoryLabel,
  APPROXIMATE_BINS_NOTE,
  APPROXIMATE_NOTE,
  dataNotes,
  formatAxisValue,
  formatExact,
  isEmptyData,
  lineAxisKind,
  themedOption,
} from "@/lib/charts/option";
import type {
  BinsData,
  ChartConfig,
  PointsData,
  SeriesData,
} from "@/lib/types/api";

const BAR: ChartConfig = {
  chart_type: "bar",
  x: "region",
  y: { function: "sum", column: "amount" },
  time_bucket: "none",
  sort: "value_desc",
  limit: 20,
};
const LINE: ChartConfig = {
  chart_type: "line",
  x: "sold_on",
  y: { function: "count" },
  time_bucket: "month",
  limit: 500,
};
const SCATTER: ChartConfig = { chart_type: "scatter", x: "amount", y: "price", max_points: 100 };
const HISTOGRAM: ChartConfig = { chart_type: "histogram", column: "price", bins: 2 };

function series(overrides: Partial<SeriesData> = {}): SeriesData {
  const values = overrides.values ?? [1500, 1250, null];
  return {
    kind: "series",
    categories: ["서울", "부산", null],
    values,
    // Floating point values: no exact text, the drawn value is the value.
    exact_values: values.map(() => null),
    approximate: false,
    total_groups: 3,
    truncated: false,
    excluded_rows: 0,
    row_count: 6,
    ...overrides,
  };
}

const POINTS: PointsData = {
  kind: "points",
  points: [
    [1200, 1.5],
    [800, 2.5],
  ],
  exact_points: [
    ["1200", null],
    ["800", null],
  ],
  approximate: false,
  valid_rows: 2,
  sampled: false,
  row_count: 2,
};
const BINS: BinsData = {
  kind: "bins",
  bins: [
    { start: 1.5, end: 2.75, count: 3 },
    { start: 2.75, end: 4, count: 2 },
  ],
  valid_rows: 5,
  row_count: 6,
  approximate: false,
};

type Option = {
  xAxis: Record<string, unknown>;
  yAxis: Record<string, unknown>;
  series: Record<string, unknown>[];
  tooltip: { renderMode: string; formatter: (item: unknown) => string };
};

const option = (config: ChartConfig, data: Parameters<typeof buildOption>[1]) =>
  buildOption(config, data) as unknown as Option;

describe("buildOption", () => {
  it("draws a bar chart as one thin series with labelled groups", () => {
    const built = option(BAR, series());

    expect(built.series).toHaveLength(1);
    expect(built.series[0]).toMatchObject({
      type: "bar",
      data: [1500, 1250, null],
      barMaxWidth: 24,
      itemStyle: { color: CHART_THEME.series },
    });
    expect(built.xAxis).toMatchObject({
      type: "category",
      data: ["서울", "부산", EMPTY_LABEL],
      name: "region",
    });
    expect(built.yAxis).toMatchObject({ type: "value", name: "amount 합계" });
  });

  it("uses whole-number steps on an axis that counts rows", () => {
    const counted = { ...BAR, y: { function: "count" } } as ChartConfig;

    expect(option(counted, series()).yAxis.minInterval).toBe(1);
    expect(option(LINE, series()).yAxis.minInterval).toBe(1);
    expect(option(HISTOGRAM, BINS).yAxis.minInterval).toBe(1);
    expect(option(BAR, series()).yAxis).not.toHaveProperty("minInterval");
  });

  it("rounds the data end of a bar, also when the value is negative", () => {
    const built = option(BAR, series({ categories: ["a", "b"], values: [5, -50] }));

    expect(built.series[0].data).toEqual([
      5,
      { value: -50, itemStyle: { borderRadius: [0, 0, 4, 4] } },
    ]);
    expect(built.series[0]).toMatchObject({ itemStyle: { borderRadius: [4, 4, 0, 0] } });
  });

  it("never renders dataset values as HTML in a tooltip", () => {
    const hostile = series({ categories: ["<img src=x onerror=alert(1)>"], values: [1] });

    for (const built of [
      option(BAR, hostile),
      option(LINE, hostile),
      option(SCATTER, POINTS),
      option(HISTOGRAM, BINS),
    ]) {
      expect(built.tooltip.renderMode).toBe("richText");
    }
    expect(option(BAR, hostile).tooltip.formatter({ dataIndex: 0 })).toBe(
      "<img src=x onerror=alert(1)>\namount 합계: 1",
    );
  });

  it("puts dates of a line on a time axis and keeps gaps as gaps", () => {
    const built = option(
      LINE,
      series({ categories: ["2026-01", "2026-02", "2027-03"], values: [2, null, 1] }),
    );

    expect(built.xAxis).toMatchObject({
      type: "time",
      name: "sold_on (월별)",
      axisLabel: { formatter: { year: "{yyyy}년", month: "{M}월", day: "{M}/{d}" } },
    });
    expect(built.series[0]).toMatchObject({
      type: "line",
      connectNulls: false,
      data: [
        ["2026-01", 2],
        ["2026-02", null],
        ["2027-03", 1],
      ],
      lineStyle: { width: 2 },
    });
  });

  it("puts numbers of a line on a value axis and other values on categories", () => {
    const numbers = option(LINE, series({ categories: [1, 2, 10], values: [5, 6, 7] }));
    const times = option(
      LINE,
      series({ categories: ["09:00:00", "10:30:00"], values: [1, 2] }),
    );

    expect(numbers.xAxis.type).toBe("value");
    expect(times.xAxis).toMatchObject({ type: "category", data: ["09:00:00", "10:30:00"] });
    expect(times.series[0].data).toEqual([1, 2]);
  });

  it("hides point markers on a long line", () => {
    const long = series({
      categories: Array.from({ length: 61 }, (_, index) => index),
      values: Array.from({ length: 61 }, (_, index) => index),
    });

    expect(option(LINE, long).series[0].showSymbol).toBe(false);
    expect(option(LINE, series()).series[0].showSymbol).toBe(true);
  });

  it("draws points on two value axes", () => {
    const built = option(SCATTER, POINTS);

    expect(built.series[0]).toMatchObject({ type: "scatter", data: POINTS.points });
    expect(built.xAxis).toMatchObject({ type: "value", name: "amount" });
    expect(built.yAxis).toMatchObject({ type: "value", name: "price" });
    expect(built.tooltip.formatter({ dataIndex: 0, value: [1200, 1.5] })).toBe(
      "amount: 1,200\nprice: 1.5",
    );
  });

  it("draws a histogram as touching bars labelled with their ranges", () => {
    const built = option(HISTOGRAM, BINS);

    expect(built.series[0]).toMatchObject({ type: "bar", data: [3, 2] });
    expect(built.series[0]).not.toHaveProperty("barMaxWidth");
    expect(built.xAxis).toMatchObject({
      type: "category",
      data: ["1.5 – 2.75", "2.75 – 4"],
      name: "price",
    });
    expect(built.tooltip.formatter({ dataIndex: 0 })).toBe("1.5 – 2.75\n행 수: 3");
  });
});

describe("lineAxisKind", () => {
  it("recognises numbers, ISO dates and everything else", () => {
    expect(lineAxisKind([1, 2.5])).toBe("value");
    expect(lineAxisKind(["2026", "2027"])).toBe("time");
    expect(lineAxisKind(["2026-01-03", "2026-01-04"])).toBe("time");
    expect(lineAxisKind(["2026-01-03 10:00:00", "2026-01-03 11:30:00.5"])).toBe("time");
    expect(lineAxisKind(["09:00:00"])).toBe("category");
    expect(lineAxisKind(["2026-01-03", "미정"])).toBe("category");
    expect(lineAxisKind([1, "2"])).toBe("category");
    expect(lineAxisKind([])).toBe("category");
  });
});

describe("labels", () => {
  it("names empty groups and booleans", () => {
    expect(categoryLabel(null)).toBe(EMPTY_LABEL);
    expect(categoryLabel(true)).toBe("true");
    expect(categoryLabel(12)).toBe("12");
    expect(categoryLabel("서울")).toBe("서울");
  });

  it("writes small axis values in full and large ones compactly", () => {
    expect(formatAxisValue(0)).toBe("0");
    expect(formatAxisValue(9500)).toBe("9,500");
    expect(formatAxisValue(12500)).toBe("1.3만");
    expect(formatAxisValue(-2_000_000)).toBe("-200만");
    expect(binLabel({ start: -1.5, end: 1000 })).toBe("-1.5 – 1,000");
  });
});

describe("isEmptyData", () => {
  it("is true when nothing can be drawn", () => {
    expect(isEmptyData(series({ categories: [], values: [] }))).toBe(true);
    expect(isEmptyData(series({ categories: ["a"], values: [null] }))).toBe(true);
    expect(isEmptyData(series())).toBe(false);
    expect(isEmptyData({ ...POINTS, points: [] })).toBe(true);
    expect(isEmptyData(POINTS)).toBe(false);
    expect(isEmptyData({ ...BINS, bins: [] })).toBe(true);
    expect(isEmptyData(BINS)).toBe(false);
  });
});

describe("buildTable", () => {
  it("lists the same numbers the chart draws", () => {
    expect(buildTable(BAR, series())).toEqual({
      headers: ["region", "amount 합계"],
      rows: [
        ["서울", "1,500"],
        ["부산", "1,250"],
        [EMPTY_LABEL, "–"],
      ],
    });
    expect(buildTable(SCATTER, POINTS)).toEqual({
      headers: ["amount", "price"],
      rows: [
        ["1,200", "1.5"],
        ["800", "2.5"],
      ],
    });
    expect(buildTable(HISTOGRAM, BINS)).toEqual({
      headers: ["구간", "행 수"],
      rows: [
        ["1.5 – 2.75", "3"],
        ["2.75 – 4", "2"],
      ],
    });
  });
});

describe("exact values", () => {
  // Review cases (2026-11-16): the table showed the rounded float.
  const exact = series({
    categories: ["서울", "부산"],
    values: [9007199254740992, 12345678901234568],
    exact_values: ["9007199254740993", "12345678901234567.89"],
    approximate: true,
  });

  it("groups digits without rounding", () => {
    expect(formatExact("9007199254740993")).toBe("9,007,199,254,740,993");
    expect(formatExact("-12345678901234567.89")).toBe("-12,345,678,901,234,567.89");
    expect(formatExact("0.0000001")).toBe("0.0000001");
    expect(formatExact("not a number")).toBe("not a number");
  });

  it("shows the exact value in the table and the tooltip, not the drawn float", () => {
    expect(buildTable(BAR, exact).rows).toEqual([
      ["서울", "9,007,199,254,740,993"],
      ["부산", "12,345,678,901,234,567.89"],
    ]);
    const tooltip = option(BAR, exact).tooltip.formatter({ dataIndex: 1 });
    expect(tooltip).toBe("부산\namount 합계: 12,345,678,901,234,567.89");
  });

  it("shows exact scatter values and says the positions are approximate", () => {
    const points: PointsData = {
      ...POINTS,
      points: [[9007199254740992, 1.5]],
      exact_points: [["9007199254740993", null]],
      approximate: true,
    };

    expect(buildTable(SCATTER, points).rows).toEqual([["9,007,199,254,740,993", "1.5"]]);
    expect(option(SCATTER, points).tooltip.formatter({ dataIndex: 0 })).toBe(
      "amount: 9,007,199,254,740,993\nprice: 1.5",
    );
    expect(dataNotes(points)[0]).toBe(APPROXIMATE_NOTE);
  });

  it("says so when a drawn value is an approximation", () => {
    expect(dataNotes(exact)).toEqual([APPROXIMATE_NOTE]);
    expect(dataNotes({ ...BINS, approximate: true })[0]).toBe(APPROXIMATE_BINS_NOTE);
  });
});

describe("dataNotes", () => {
  it("is silent when the chart shows everything", () => {
    expect(dataNotes(series())).toEqual([]);
    expect(dataNotes(POINTS)).toEqual([]);
  });

  it("says how many groups were cut off and how many rows had no x value", () => {
    expect(
      dataNotes(series({ truncated: true, total_groups: 1234, excluded_rows: 2 })),
    ).toEqual([
      "그룹 1,234개 중 3개만 표시했습니다.",
      "가로축 값이 비어 있는 2행은 제외했습니다.",
    ]);
  });

  it("says when points are a sample and when rows were left out", () => {
    expect(
      dataNotes({ ...POINTS, sampled: true, valid_rows: 5000, row_count: 5100 }),
    ).toEqual([
      "값이 있는 5,000행 중 고르게 뽑은 2개 점만 표시했습니다.",
      "값이 비어 있거나 숫자가 아닌 100행은 제외했습니다.",
    ]);
    expect(dataNotes(BINS)).toEqual([
      "값이 비어 있거나 숫자가 아닌 1행은 제외했습니다.",
    ]);
  });
});

describe("themedOption (ADR-041)", () => {
  it("keeps the option as it is in the light theme", () => {
    const built = buildOption(BAR, series());
    expect(themedOption(built, "light")).toBe(built);
  });

  it("swaps every chart color for its dark counterpart", () => {
    const built = buildOption(LINE, series());
    const dark = JSON.stringify(themedOption(built, "dark"));
    for (const color of Object.values(CHART_THEME)) {
      expect(dark).not.toContain(color);
    }
    expect(dark).toContain(DARK_CHART_THEME.series);
    expect(dark).toContain(DARK_CHART_THEME.axis);
  });

  it("leaves formatters and the dataset's values alone", () => {
    const data = series({ categories: [CHART_THEME.series, "부산", null] });
    const built = option(BAR, data);
    const dark = themedOption(built as never, "dark") as unknown as Option;
    expect(dark.tooltip.formatter).toBe(built.tooltip.formatter);
    expect(dark.xAxis.data).toEqual(built.xAxis.data);
    expect(dark.series[0]!.itemStyle).toEqual({ color: DARK_CHART_THEME.series, borderRadius: [4, 4, 0, 0] });
  });
});
