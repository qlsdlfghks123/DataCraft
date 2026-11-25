/**
 * Data quality report helpers: the rules form and the wording of results.
 * The server measures and judges (ADR-013); nothing here decides a finding.
 */
import { formatNumber, formatPercent } from "@/lib/format";
import type {
  FindingCode,
  FindingRows,
  OutlierMethod,
  QualityColumn,
  QualityFinding,
  QualityReport,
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

/** Short names of the findings, for the summary table. */
export const FINDING_LABELS: Record<FindingCode, string> = {
  DUPLICATE_ROWS: "중복 행",
  ALL_MISSING: "모두 빈 값",
  MISSING_VALUES: "빈 값",
  MIXED_TYPES: "형식 혼합",
  NON_FINITE: "NaN·무한대",
  BLANK_TEXT: "빈 문자열",
  CONSTANT_COLUMN: "모두 같은 값",
  OUTLIERS: "이상치",
};

/**
 * What to look at for each kind of finding, and which pipeline node can tidy
 * it up when it needs tidying. The app never changes data by itself.
 */
export const FINDING_ADVICE: Record<FindingCode, string> = {
  DUPLICATE_ROWS:
    "같은 기록이 두 번 들어온 것인지 확인합니다. 그렇다면 파이프라인의 ‘중복 제거’(모든 열 기준)로 지웁니다.",
  ALL_MISSING: "쓰지 않는 열이면 ‘열 선택’에서 빼고, 필요한 열이면 원본 파일을 확인합니다.",
  MISSING_VALUES:
    "비어 있어도 되는 값인지 확인합니다. 정리가 필요하면 ‘빈 값 채우기’ 또는 ‘빈 값 행 제거’를 씁니다.",
  MIXED_TYPES:
    "형식에 맞지 않는 값을 확인합니다. 기호나 공백 때문이면 ‘문자 정리’ 뒤 ‘형변환’으로 바꾸고, 아니면 원본을 고치거나 ‘행 필터’로 걸러 냅니다.",
  NON_FINITE: "계산 오류나 입력 오류에서 온 값인지 원본을 확인합니다.",
  BLANK_TEXT:
    "빈 문자열이 ‘값 없음’을 뜻하는지 확인합니다. 그렇다면 ‘문자 정리’의 ‘빈 글자는 빈 값으로’를 씁니다.",
  CONSTANT_COLUMN: "분석에 쓰지 않으면 ‘열 선택’에서 뺍니다.",
  OUTLIERS:
    "입력 오류가 아닌지 값을 확인합니다. 드물지만 맞는 값이면 그대로 둡니다(오류로 판정하지 않습니다).",
};

/** Findings whose rows the server can list (`GET /quality-reports/{id}/rows`). */
export function canListRows(code: FindingCode): boolean {
  return code !== "CONSTANT_COLUMN";
}

export type SummaryRow = {
  finding: QualityFinding;
  /** The column, or "모든 열" for a finding about whole rows. */
  columnLabel: string;
  label: string;
  /** Rows the finding is about (null when the server gives no count). */
  rows: number | null;
  share: string | null;
  advice: string;
};

/** One row per finding, in the server's order (주의 first, then 참고). */
export function summaryRows(report: Pick<QualityReport, "findings" | "row_count">): SummaryRow[] {
  return report.findings.map((finding) => ({
    finding,
    columnLabel: finding.column ?? "모든 열",
    label: FINDING_LABELS[finding.code],
    rows: finding.count,
    share: finding.count === null ? null : formatPercent(finding.count, report.row_count),
    advice: FINDING_ADVICE[finding.code],
  }));
}

/** One line above the rows of a finding: how many there are and how many are shown. */
export function describeFindingRows(rows: Pick<FindingRows, "total" | "rows">): string {
  if (rows.total === 0) {
    return "해당하는 행이 없습니다.";
  }
  if (rows.rows.length >= rows.total) {
    return `${formatNumber(rows.total)}행 모두 보여 줍니다.`;
  }
  return `${formatNumber(rows.total)}행 중 처음 ${formatNumber(rows.rows.length)}행을 보여 줍니다. 나머지는 파이프라인이나 SQL로 확인하세요.`;
}