/**
 * Data quality report helpers: the rules form and the wording of results.
 * The server measures and judges (ADR-013); nothing here decides a finding.
 */
import type {
  OutlierMethod,
  QualityColumn,
  QualityFinding,
  QualityRules,
} from "@/lib/types/api";

/** Same defaults as the server's `QualityRules`. */
export const DEFAULT_RULES: QualityRules = {
  outlier_method: "iqr",
  iqr_multiplier: 1.5,
  zscore_threshold: 3,
  missing_warning_ratio: 0.2,
  mixed_type_min_ratio: 0.9,
};

/** Outliers are not judged on fewer finite values (server constant). */
export const MIN_OUTLIER_VALUES = 4;

export const OUTLIER_METHOD_LABELS: Record<OutlierMethod, string> = {
  iqr: "IQR(사분위 범위)",
  zscore: "Z-점수(표준편차)",
};

export const LEVEL_LABELS: Record<QualityFinding["level"], string> = {
  warning: "주의",
  info: "참고",
};

/** The rules form as typed: numbers stay text until they are checked. */
export type RulesDraft = {
  outlierMethod: OutlierMethod;
  iqrMultiplier: string;
  zscoreThreshold: string;
  /** Percent of rows, 0-100. */
  missingWarningPercent: string;
  /** Percent of non-empty values, 50-99.9. */
  mixedTypeMinPercent: string;
};

export type DraftField = Exclude<keyof RulesDraft, "outlierMethod">;

type Range = { min: number; max: number; label: string };

export const RULE_RANGES: Record<DraftField, Range> = {
  iqrMultiplier: { min: 0.5, max: 10, label: "IQR 배수" },
  zscoreThreshold: { min: 1, max: 10, label: "Z-점수 기준" },
  missingWarningPercent: { min: 0, max: 100, label: "빈 값 주의 기준(%)" },
  mixedTypeMinPercent: { min: 50, max: 99.9, label: "형식 혼합 기준(%)" },
};

/** Percent shown in the form: at most two decimals, no float noise. */
function percentText(ratio: number): string {
  return String(Math.round(ratio * 10000) / 100);
}

export function draftFromRules(rules: QualityRules): RulesDraft {
  return {
    outlierMethod: rules.outlier_method,
    iqrMultiplier: String(rules.iqr_multiplier),
    zscoreThreshold: String(rules.zscore_threshold),
    missingWarningPercent: percentText(rules.missing_warning_ratio),
    mixedTypeMinPercent: percentText(rules.mixed_type_min_ratio),
  };
}

export type DraftCheck =
  | { ok: true; rules: QualityRules }
  | { ok: false; errors: Partial<Record<DraftField, string>> };

function parseField(text: string, range: Range): number | string {
  const trimmed = text.trim();
  const value = trimmed === "" ? Number.NaN : Number(trimmed);
  if (!Number.isFinite(value) || value < range.min || value > range.max) {
    return `${range.label}은(는) ${range.min} 이상 ${range.max} 이하의 숫자여야 합니다.`;
  }
  return value;
}

/** The request rules, or a message per field that is out of range. */
export function rulesFromDraft(draft: RulesDraft): DraftCheck {
  const errors: Partial<Record<DraftField, string>> = {};
  const values: Partial<Record<DraftField, number>> = {};
  for (const field of Object.keys(RULE_RANGES) as DraftField[]) {
    const parsed = parseField(draft[field], RULE_RANGES[field]);
    if (typeof parsed === "string") {
      errors[field] = parsed;
    } else {
      values[field] = parsed;
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    rules: {
      outlier_method: draft.outlierMethod,
      iqr_multiplier: values.iqrMultiplier ?? DEFAULT_RULES.iqr_multiplier,
      zscore_threshold: values.zscoreThreshold ?? DEFAULT_RULES.zscore_threshold,
      missing_warning_ratio: (values.missingWarningPercent ?? 20) / 100,
      mixed_type_min_ratio: (values.mixedTypeMinPercent ?? 90) / 100,
    },
  };
}

const statFormat = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 4 });

/** A statistic for a table cell. */
export function formatStat(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude >= 1e15 || magnitude < 1e-4)) {
    return value.toExponential(3);
  }
  return statFormat.format(value);
}

/** An extreme: a number, or the date/time text the server sends. */
export function formatRangeValue(value: number | string | null): string {
  if (value === null) {
    return "—";
  }
  return typeof value === "number" ? formatStat(value) : value;
}

function trimmedRatio(ratio: number): string {
  return `${percentText(ratio)}%`;
}

/** One line naming the rules a report used. */
export function describeRules(rules: QualityRules): string {
  const outliers =
    rules.outlier_method === "iqr"
      ? `이상치 IQR ${rules.iqr_multiplier}배`
      : `이상치 Z-점수 ${rules.zscore_threshold}`;
  return [
    outliers,
    `빈 값 주의 ${trimmedRatio(rules.missing_warning_ratio)}`,
    `형식 혼합 ${trimmedRatio(rules.mixed_type_min_ratio)}`,
  ].join(" · ");
}

/** What the outlier cell of a column says. */
export function describeOutliers(column: QualityColumn): {
  text: string;
  detail: string | null;
} {
  const outliers = column.outliers;
  if (outliers === null) {
    return { text: "—", detail: null };
  }
  if (!outliers.evaluated) {
    return { text: "판단 안 함", detail: outliers.skipped_reason };
  }
  const range = `${formatStat(outliers.lower_bound)} ~ ${formatStat(outliers.upper_bound)}`;
  if (outliers.count === 0) {
    return { text: "없음", detail: `범위 ${range}` };
  }
  return {
    text: `${outliers.count.toLocaleString("ko-KR")}개`,
    detail: `범위 ${range} 밖 · 아래 ${outliers.below.toLocaleString("ko-KR")}개, 위 ${outliers.above.toLocaleString("ko-KR")}개`,
  };
}

export function groupFindings(findings: readonly QualityFinding[]): {
  warning: QualityFinding[];
  info: QualityFinding[];
} {
  return {
    warning: findings.filter((finding) => finding.level === "warning"),
    info: findings.filter((finding) => finding.level === "info"),
  };
}

/** The definitions and thresholds a report used, in plain sentences. */
export function definitions(rules: QualityRules): string[] {
  const outlierRule =
    rules.outlier_method === "iqr"
      ? `이상치(IQR): Q1 − ${rules.iqr_multiplier}×IQR보다 작거나 Q3 + ${rules.iqr_multiplier}×IQR보다 큰 값입니다(IQR = Q3 − Q1).`
      : `이상치(Z-점수): 평균과의 거리가 모집단 표준편차의 ${rules.zscore_threshold}배보다 큰 값입니다.`;
  return [
    "표본을 쓰지 않고 모든 행을 계산합니다.",
    "빈 값은 값이 없는 칸(null)입니다. 빈 문자열이나 공백만 있는 글자는 빈 값으로 세지 않고 따로 셉니다.",
    "숫자가 아닌 값(NaN)과 무한대는 따로 세고, 범위·평균·표준편차·사분위수·이상치 계산에서 뺍니다.",
    "중복 행은 모든 열의 값이 앞의 행과 같은 행입니다. 빈 값끼리는 같은 값으로 봅니다. 파이프라인의 ‘중복 제거’(모든 열 기준)가 지우는 행과 같습니다.",
    "사분위수(Q1·중앙값·Q3)는 유한한 값을 크기순으로 놓고 (n − 1) × p 위치를 선형 보간한 값입니다(Excel PERCENTILE.INC와 같은 방식). 표준편차는 모집단 표준편차입니다.",
    outlierRule,
    `유한한 값이 ${MIN_OUTLIER_VALUES}개 미만이거나 값이 모두 같은 열은 이상치를 판단하지 않습니다.`,
    `빈 값이 행의 ${trimmedRatio(rules.missing_warning_ratio)} 이상이면 ‘주의’, 그보다 적으면 ‘참고’로 표시합니다.`,
    `형식 혼합: 문자열 열에서 비어 있지 않은 값의 ${trimmedRatio(rules.mixed_type_min_ratio)} 이상이 정수·실수·참/거짓·날짜·날짜·시간 중 한 형식이지만 전부는 아니면 ‘주의’로 표시합니다. 형식은 불러오기와 같은 규칙으로 판단합니다.`,
    "이상치는 통계적으로 드문 값이라는 뜻일 뿐 오류로 판정하지 않습니다. 모든 진단은 정해진 규칙과 통계 계산으로만 합니다.",
  ];
}
