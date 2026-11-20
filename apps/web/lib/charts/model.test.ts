import { describe, expect, it } from "vitest";

import {
  checkDraft,
  configKey,
  describeChart,
  describeDimension,
  describeMeasure,
  draftFromConfig,
  emptyDraft,
  type ChartColumn,
  type ChartDraft,
} from "@/lib/charts/model";
import type { ChartConfig } from "@/lib/types/api";

const COLUMNS: ChartColumn[] = [
  { name: "region", type: "string" },
  { name: "amount", type: "integer" },
  { name: "price", type: "float" },
  { name: "sold_on", type: "date" },
  { name: "paid", type: "boolean" },
];

function draft(changes: Partial<ChartDraft>): ChartDraft {
  return { ...emptyDraft(), ...changes };
}

describe("checkDraft", () => {
  it("builds a bar configuration that counts rows", () => {
    expect(checkDraft(draft({ x: "region" }), COLUMNS)).toEqual({
      problems: [],
      config: {
        chart_type: "bar",
        x: "region",
        y: { function: "count" },
        time_bucket: "none",
        sort: "value_desc",
        limit: 20,
      },
    });
  });

  it("includes the value column for other aggregates", () => {
    const { config } = checkDraft(
      draft({ x: "region", aggregate: "sum", valueColumn: "amount", sort: "x_asc" }),
      COLUMNS,
    );

    expect(config).toMatchObject({
      y: { function: "sum", column: "amount" },
      sort: "x_asc",
    });
  });

  it("keeps a time bucket only for a date column", () => {
    const onDate = checkDraft(draft({ x: "sold_on", timeBucket: "month" }), COLUMNS);
    const onText = checkDraft(draft({ x: "region", timeBucket: "month" }), COLUMNS);

    expect(onDate.config).toMatchObject({ time_bucket: "month" });
    expect(onText.config).toMatchObject({ time_bucket: "none" });
  });

  it("builds a line configuration without a sort", () => {
    const { config } = checkDraft(
      draft({ chartType: "line", x: "sold_on", aggregate: "mean", valueColumn: "price" }),
      COLUMNS,
    );

    expect(config).toEqual({
      chart_type: "line",
      x: "sold_on",
      y: { function: "mean", column: "price" },
      time_bucket: "none",
      limit: 500,
    });
  });

  it("builds scatter and histogram configurations", () => {
    expect(
      checkDraft(draft({ chartType: "scatter", x: "amount", y: "price" }), COLUMNS).config,
    ).toEqual({ chart_type: "scatter", x: "amount", y: "price", max_points: 1000 });
    expect(
      checkDraft(draft({ chartType: "histogram", column: "price" }), COLUMNS).config,
    ).toEqual({ chart_type: "histogram", column: "price", bins: 20 });
  });

  it("says what is missing instead of building a configuration", () => {
    expect(checkDraft(emptyDraft(), COLUMNS)).toEqual({
      config: null,
      problems: ["가로축 열을 선택해 주세요."],
    });
    expect(
      checkDraft(draft({ x: "region", aggregate: "sum" }), COLUMNS).problems,
    ).toEqual(["값 열을 선택해 주세요."]);
    expect(checkDraft(draft({ chartType: "scatter" }), COLUMNS).problems).toEqual([
      "가로축 열을 선택해 주세요.",
      "세로축 열을 선택해 주세요.",
    ]);
    expect(checkDraft(draft({ chartType: "histogram" }), COLUMNS).problems).toEqual([
      "분포를 볼 열을 선택해 주세요.",
    ]);
  });

  it("refuses columns of the wrong type or from another dataset", () => {
    expect(
      checkDraft(draft({ chartType: "line", x: "region" }), COLUMNS).problems,
    ).toEqual(["가로축 열에는 숫자·날짜·시간 열만 쓸 수 있습니다."]);
    expect(
      checkDraft(draft({ chartType: "histogram", column: "paid" }), COLUMNS).problems,
    ).toEqual(["분포를 볼 열에는 숫자 열만 쓸 수 있습니다."]);
    expect(checkDraft(draft({ x: "gone" }), COLUMNS).problems).toEqual([
      "가로축 열로 고른 ‘gone’ 열이 이 데이터셋에 없습니다.",
    ]);
  });

  it("checks the size limit of the chosen chart type only", () => {
    const limits = { bar: 0, line: 500, scatter: 5, histogram: 1000 };

    expect(checkDraft(draft({ x: "region", limits }), COLUMNS).problems).toEqual([
      "최대 막대 수는 1 이상 200 이하의 정수여야 합니다.",
    ]);
    expect(
      checkDraft(draft({ chartType: "line", x: "sold_on", limits }), COLUMNS).problems,
    ).toEqual([]);
    expect(
      checkDraft(draft({ chartType: "histogram", column: "price", limits }), COLUMNS)
        .problems,
    ).toEqual(["구간 수는 2 이상 100 이하의 정수여야 합니다."]);
    expect(
      checkDraft(
        draft({ x: "region", limits: { ...limits, bar: Number.NaN } }),
        COLUMNS,
      ).config,
    ).toBeNull();
  });
});

describe("configKey", () => {
  it("treats a missing value column of a row count like the server's null", () => {
    const fromForm: ChartConfig = {
      chart_type: "bar",
      x: "region",
      y: { function: "count" },
      time_bucket: "none",
      sort: "value_desc",
      limit: 20,
    };
    const fromServer: ChartConfig = { ...fromForm, y: { function: "count", column: null } };
    // Key order differs too: the comparison does not depend on it.
    const reordered: ChartConfig = {
      limit: 20,
      sort: "value_desc",
      time_bucket: "none",
      y: { column: null, function: "count" },
      x: "region",
      chart_type: "bar",
    };

    expect(configKey(fromForm)).toBe(configKey(fromServer));
    expect(configKey(reordered)).toBe(configKey(fromServer));
    expect(configKey({ ...fromForm, limit: 21 })).not.toBe(configKey(fromServer));
  });
});

describe("draftFromConfig", () => {
  const configs: ChartConfig[] = [
    {
      chart_type: "bar",
      x: "sold_on",
      y: { function: "sum", column: "amount" },
      time_bucket: "month",
      sort: "x_desc",
      limit: 7,
    },
    {
      chart_type: "line",
      x: "sold_on",
      y: { function: "count" },
      time_bucket: "day",
      limit: 90,
    },
    { chart_type: "scatter", x: "amount", y: "price", max_points: 250 },
    { chart_type: "histogram", column: "price", bins: 12 },
  ];

  it.each(configs)("round-trips a saved $chart_type chart", (config) => {
    expect(checkDraft(draftFromConfig(config), COLUMNS)).toEqual({
      config,
      problems: [],
    });
  });

  it("keeps other chart types at their defaults", () => {
    const loaded = draftFromConfig(configs[3]);

    expect(loaded.limits).toEqual({ bar: 20, line: 500, scatter: 1000, histogram: 12 });
  });
});

describe("descriptions", () => {
  it("names what a bar or line chart measures", () => {
    const bar: ChartConfig = {
      chart_type: "bar",
      x: "sold_on",
      y: { function: "sum", column: "amount" },
      time_bucket: "month",
      sort: "value_desc",
      limit: 20,
    };

    expect(describeMeasure(bar)).toBe("amount 합계");
    expect(describeDimension(bar)).toBe("sold_on (월별)");
    expect(describeChart(bar)).toBe("sold_on (월별)별 amount 합계");
    expect(
      describeChart({ ...bar, y: { function: "count" }, time_bucket: "none" }),
    ).toBe("sold_on별 행 수");
  });

  it("describes scatter plots and histograms", () => {
    expect(
      describeChart({ chart_type: "scatter", x: "amount", y: "price", max_points: 10 }),
    ).toBe("amount와 price의 관계");
    expect(describeChart({ chart_type: "histogram", column: "price", bins: 5 })).toBe(
      "price의 분포",
    );
  });
});
