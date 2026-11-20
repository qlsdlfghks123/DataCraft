/**
 * Chart settings as the builder form holds them, and their conversion to and
 * from the API configuration. The server checks every configuration against
 * the dataset again; the checks here only decide what the form offers and
 * when a preview can be requested.
 */
import type {
  AggregateFunction,
  BarSort,
  ChartConfig,
  ChartType,
  ColumnType,
  TimeBucket,
} from "@/lib/types/api";

export type ChartColumn = { name: string; type: ColumnType };

export const CHART_TYPES: readonly ChartType[] = ["bar", "line", "scatter", "histogram"];

export const CHART_TYPE_LABELS: Record<ChartType, string> = {
  bar: "막대",
  line: "선",
  scatter: "산점도",
  histogram: "히스토그램",
};

export const CHART_TYPE_HINTS: Record<ChartType, string> = {
  bar: "범주별 값을 비교합니다.",
  line: "순서나 시간에 따른 변화를 봅니다.",
  scatter: "두 숫자 열의 관계를 봅니다.",
  histogram: "숫자 열의 분포를 봅니다.",
};

export const AGGREGATE_LABELS: Record<AggregateFunction, string> = {
  count: "행 수",
  sum: "합계",
  mean: "평균",
  min: "최솟값",
  max: "최댓값",
};

export const TIME_BUCKET_LABELS: Record<TimeBucket, string> = {
  none: "묶지 않음",
  year: "연도별",
  month: "월별",
  day: "일별",
};

export const BAR_SORT_LABELS: Record<BarSort, string> = {
  value_desc: "값이 큰 순서",
  value_asc: "값이 작은 순서",
  x_asc: "범주 오름차순",
  x_desc: "범주 내림차순",
};

/** Bounds the server enforces (`app/domain/charts.py`). */
export const CHART_LIMITS = {
  bar: { min: 1, max: 200, fallback: 20 },
  line: { min: 2, max: 2000, fallback: 500 },
  scatter: { min: 10, max: 5000, fallback: 1000 },
  histogram: { min: 2, max: 100, fallback: 20 },
} as const;

const NUMERIC: readonly ColumnType[] = ["integer", "float", "decimal"];
const TEMPORAL: readonly ColumnType[] = ["date", "datetime"];
const ORDERED: readonly ColumnType[] = [...NUMERIC, ...TEMPORAL, "time"];

export const isNumeric = (type: ColumnType) => NUMERIC.includes(type);
export const isTemporal = (type: ColumnType) => TEMPORAL.includes(type);
export const isOrdered = (type: ColumnType) => ORDERED.includes(type);

/**
 * Every setting of every chart type in one record, so switching the type in
 * the form keeps what was already chosen.
 */
export type ChartDraft = {
  chartType: ChartType;
  /** Category column (bar), ordered column (line) or x column (scatter). */
  x: string;
  /** y column of a scatter plot. */
  y: string;
  aggregate: AggregateFunction;
  /** Numeric column the aggregate reads; unused for a row count. */
  valueColumn: string;
  timeBucket: TimeBucket;
  sort: BarSort;
  /** Histogram column. */
  column: string;
  /** Bars, points, sample size or bins - whichever the chart type caps. */
  limits: Record<ChartType, number>;
};

export function emptyDraft(): ChartDraft {
  return {
    chartType: "bar",
    x: "",
    y: "",
    aggregate: "count",
    valueColumn: "",
    timeBucket: "none",
    sort: "value_desc",
    column: "",
    limits: {
      bar: CHART_LIMITS.bar.fallback,
      line: CHART_LIMITS.line.fallback,
      scatter: CHART_LIMITS.scatter.fallback,
      histogram: CHART_LIMITS.histogram.fallback,
    },
  };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

/**
 * A configuration as comparable text. The server returns `column: null` for
 * a row count and the form leaves it out; both mean the same chart, so
 * neither counts as an unsaved change.
 */
export function configKey(config: ChartConfig): string {
  const normalized =
    config.chart_type === "bar" || config.chart_type === "line"
      ? { ...config, y: { function: config.y.function, column: config.y.column ?? null } }
      : config;
  return JSON.stringify(canonical(normalized));
}

export function draftFromConfig(config: ChartConfig): ChartDraft {
  const draft = emptyDraft();
  draft.chartType = config.chart_type;
  switch (config.chart_type) {
    case "bar":
    case "line":
      draft.x = config.x;
      draft.aggregate = config.y.function;
      draft.valueColumn = config.y.column ?? "";
      draft.timeBucket = config.time_bucket;
      draft.limits[config.chart_type] = config.limit;
      if (config.chart_type === "bar") {
        draft.sort = config.sort;
      }
      break;
    case "scatter":
      draft.x = config.x;
      draft.y = config.y;
      draft.limits.scatter = config.max_points;
      break;
    case "histogram":
      draft.column = config.column;
      draft.limits.histogram = config.bins;
      break;
  }
  return draft;
}

export type DraftCheck = {
  /** The configuration to send, when nothing is missing. */
  config: ChartConfig | null;
  /** What still has to be chosen, in form order. */
  problems: string[];
};

function typeOf(columns: readonly ChartColumn[], name: string): ColumnType | null {
  return columns.find((column) => column.name === name)?.type ?? null;
}

function checkLimit(type: ChartType, value: number, label: string, problems: string[]) {
  const { min, max } = CHART_LIMITS[type];
  if (!Number.isInteger(value) || value < min || value > max) {
    problems.push(`${label}는 ${min} 이상 ${max} 이하의 정수여야 합니다.`);
  }
}

/** Builds the API configuration from the form, or says what is missing. */
export function checkDraft(
  draft: ChartDraft,
  columns: readonly ChartColumn[],
): DraftCheck {
  const problems: string[] = [];
  const type = draft.chartType;

  const needColumn = (
    name: string,
    label: string,
    accepts: (type: ColumnType) => boolean,
    kind: string,
  ) => {
    const columnType = typeOf(columns, name);
    if (!name) {
      problems.push(`${label}을 선택해 주세요.`);
    } else if (columnType === null) {
      problems.push(`${label}로 고른 ‘${name}’ 열이 이 데이터셋에 없습니다.`);
    } else if (!accepts(columnType)) {
      problems.push(`${label}에는 ${kind} 열만 쓸 수 있습니다.`);
    }
  };

  if (type === "bar" || type === "line") {
    needColumn(
      draft.x,
      "가로축 열",
      type === "line" ? isOrdered : () => true,
      "숫자·날짜·시간",
    );
    if (draft.aggregate !== "count") {
      needColumn(draft.valueColumn, "값 열", isNumeric, "숫자");
    }
    const xType = typeOf(columns, draft.x);
    const bucket = xType !== null && isTemporal(xType) ? draft.timeBucket : "none";
    checkLimit(type, draft.limits[type], type === "bar" ? "최대 막대 수" : "최대 점 수", problems);
    if (problems.length > 0) {
      return { config: null, problems };
    }
    const y =
      draft.aggregate === "count"
        ? { function: draft.aggregate }
        : { function: draft.aggregate, column: draft.valueColumn };
    return {
      problems,
      config:
        type === "bar"
          ? {
              chart_type: "bar",
              x: draft.x,
              y,
              time_bucket: bucket,
              sort: draft.sort,
              limit: draft.limits.bar,
            }
          : {
              chart_type: "line",
              x: draft.x,
              y,
              time_bucket: bucket,
              limit: draft.limits.line,
            },
    };
  }

  if (type === "scatter") {
    needColumn(draft.x, "가로축 열", isNumeric, "숫자");
    needColumn(draft.y, "세로축 열", isNumeric, "숫자");
    checkLimit("scatter", draft.limits.scatter, "최대 점 수", problems);
    return {
      problems,
      config:
        problems.length > 0
          ? null
          : {
              chart_type: "scatter",
              x: draft.x,
              y: draft.y,
              max_points: draft.limits.scatter,
            },
    };
  }

  needColumn(draft.column, "분포를 볼 열", isNumeric, "숫자");
  checkLimit("histogram", draft.limits.histogram, "구간 수", problems);
  return {
    problems,
    config:
      problems.length > 0
        ? null
        : { chart_type: "histogram", column: draft.column, bins: draft.limits.histogram },
  };
}

/** "amount 합계", "행 수" - what the value axis of a bar or line chart shows. */
export function describeMeasure(config: ChartConfig): string {
  if (config.chart_type !== "bar" && config.chart_type !== "line") {
    return "";
  }
  const { function: fn, column } = config.y;
  if (fn === "count") {
    return column ? `${column} 값이 있는 행 수` : "행 수";
  }
  return `${column ?? ""} ${AGGREGATE_LABELS[fn]}`.trim();
}

/** The x axis of a bar or line chart: "sold_on (월별)". */
export function describeDimension(config: ChartConfig): string {
  if (config.chart_type !== "bar" && config.chart_type !== "line") {
    return "";
  }
  return config.time_bucket === "none"
    ? config.x
    : `${config.x} (${TIME_BUCKET_LABELS[config.time_bucket]})`;
}

/** One line saying what a chart shows, used as its accessible name. */
export function describeChart(config: ChartConfig): string {
  switch (config.chart_type) {
    case "bar":
    case "line":
      return `${describeDimension(config)}별 ${describeMeasure(config)}`;
    case "scatter":
      return `${config.x}와 ${config.y}의 관계`;
    case "histogram":
      return `${config.column}의 분포`;
  }
}
