import { describe, expect, it } from "vitest";

import {
  DEFAULT_RULES,
  FINDING_ADVICE,
  FINDING_LABELS,
  canListRows,
  definitions,
  describeFindingRows,
  describeOutliers,
  describeRules,
  draftFromRules,
  formatRangeValue,
  formatStat,
  groupFindings,
  rulesFromDraft,
  summaryRows,
} from "@/lib/quality/model";
import type { QualityColumn, QualityFinding } from "@/lib/types/api";

function column(outliers: QualityColumn["outliers"]): QualityColumn {
  return {
    name: "amount",
    type: "integer",
    position: 1,
    non_null_count: 10,
    null_count: 2,
    null_ratio: 2 / 12,
    nan_count: 0,
    infinite_count: 0,
    blank_count: 0,
    constant: false,
    minimum: 1,
    maximum: 100,
    numeric: null,
    outliers,
    mixed_type: null,
  };
}

describe("rules form", () => {
  it("round-trips the default rules through the form", () => {
    const draft = draftFromRules(DEFAULT_RULES);

    expect(draft).toEqual({
      outlierMethod: "iqr",
      iqrMultiplier: "1.5",
      zscoreThreshold: "3",
      missingWarningPercent: "20",
      mixedTypeMinPercent: "90",
    });
    expect(rulesFromDraft(draft)).toEqual({ ok: true, rules: DEFAULT_RULES });
  });

  it("turns percentages into ratios", () => {
    const checked = rulesFromDraft({
      ...draftFromRules(DEFAULT_RULES),
      outlierMethod: "zscore",
      zscoreThreshold: "2.5",
      missingWarningPercent: "5",
      mixedTypeMinPercent: "99.5",
    });

    expect(checked).toEqual({
      ok: true,
      rules: {
        outlier_method: "zscore",
        iqr_multiplier: 1.5,
        zscore_threshold: 2.5,
        missing_warning_ratio: 0.05,
        mixed_type_min_ratio: 0.995,
      },
    });
  });

  it.each([
    ["iqrMultiplier", "0.2"],
    ["iqrMultiplier", ""],
    ["zscoreThreshold", "11"],
    ["missingWarningPercent", "-1"],
    ["missingWarningPercent", "abc"],
    ["mixedTypeMinPercent", "100"],
    ["mixedTypeMinPercent", "40"],
  ] as const)("refuses %s = %s with a message for that field", (field, value) => {
    const checked = rulesFromDraft({ ...draftFromRules(DEFAULT_RULES), [field]: value });

    expect(checked.ok).toBe(false);
    if (!checked.ok) {
      expect(Object.keys(checked.errors)).toEqual([field]);
      expect(checked.errors[field]).toMatch(/이상 .* 이하의 숫자여야 합니다/);
    }
  });
});

describe("wording", () => {
  it("formats statistics without float noise", () => {
    expect(formatStat(14.5)).toBe("14.5");
    expect(formatStat(1234567.123456)).toBe("1,234,567.1235");
    expect(formatStat(0)).toBe("0");
    expect(formatStat(null)).toBe("—");
    expect(formatStat(undefined)).toBe("—");
    expect(formatStat(1e20)).toBe("1.000e+20");
    expect(formatRangeValue("2026-01-02")).toBe("2026-01-02");
    expect(formatRangeValue(null)).toBe("—");
  });

  it("names the rules of a report", () => {
    expect(describeRules(DEFAULT_RULES)).toBe(
      "이상치 IQR 1.5배 · 빈 값 주의 20% · 형식 혼합 90%",
    );
    expect(
      describeRules({ ...DEFAULT_RULES, outlier_method: "zscore", missing_warning_ratio: 0.055 }),
    ).toBe("이상치 Z-점수 3 · 빈 값 주의 5.5% · 형식 혼합 90%");
  });

  it("describes the outlier cell", () => {
    expect(describeOutliers(column(null))).toEqual({ text: "—", detail: null });
    expect(
      describeOutliers(
        column({
          method: "iqr",
          evaluated: false,
          skipped_reason: "값이 모두 같아 판단하지 않았습니다.",
          lower_bound: null,
          upper_bound: null,
          below: 0,
          above: 0,
          count: 0,
        }),
      ),
    ).toEqual({ text: "판단 안 함", detail: "값이 모두 같아 판단하지 않았습니다." });
    expect(
      describeOutliers(
        column({
          method: "iqr",
          evaluated: true,
          skipped_reason: null,
          lower_bound: -3.5,
          upper_bound: 14.5,
          below: 0,
          above: 1,
          count: 1,
        }),
      ),
    ).toEqual({ text: "1개", detail: "범위 -3.5 ~ 14.5 밖 · 아래 0개, 위 1개" });
  });

  it("states every definition with the thresholds used", () => {
    const lines = definitions({ ...DEFAULT_RULES, iqr_multiplier: 3 });

    expect(lines[0]).toBe("표본을 쓰지 않고 모든 행을 계산합니다.");
    expect(lines.join("\n")).toContain("Q1 − 3×IQR보다 작거나 Q3 + 3×IQR보다 큰 값");
    expect(lines.join("\n")).toContain("선형 보간");
    expect(lines.join("\n")).toContain("빈 값이 행의 20% 이상이면 ‘주의’");
    expect(lines.join("\n")).toContain("오류로 판정하지 않습니다");
    expect(lines.join("\n")).not.toMatch(/AI|인공지능|LLM/);
    expect(definitions({ ...DEFAULT_RULES, outlier_method: "zscore" }).join("\n")).toContain(
      "모집단 표준편차의 3배",
    );
  });

  it("groups findings by level and keeps their order", () => {
    const findings: QualityFinding[] = [
      { code: "DUPLICATE_ROWS", level: "warning", column: null, message: "a", count: 1 },
      { code: "MISSING_VALUES", level: "info", column: "x", message: "b", count: 1 },
      { code: "MIXED_TYPES", level: "warning", column: "y", message: "c", count: 1 },
    ];

    const groups = groupFindings(findings);

    expect(groups.warning.map((item) => item.message)).toEqual(["a", "c"]);
    expect(groups.info.map((item) => item.message)).toEqual(["b"]);
  });
});

describe("summaryRows", () => {
  const finding = (overrides: Partial<QualityFinding>): QualityFinding => ({
    code: "MISSING_VALUES",
    level: "warning",
    column: "price",
    message: "문장",
    count: 3,
    ...overrides,
  });

  it("gives every finding a column, a short name, its rows, their share and advice", () => {
    const rows = summaryRows({
      row_count: 12,
      findings: [
        finding({ code: "DUPLICATE_ROWS", column: null, count: 1 }),
        finding({}),
        finding({ code: "OUTLIERS", level: "info", column: "amount", count: 1 }),
      ],
    });

    expect(rows.map((row) => [row.columnLabel, row.label, row.rows, row.share])).toEqual([
      ["모든 열", "중복 행", 1, "8.3%"],
      ["price", "빈 값", 3, "25%"],
      ["amount", "이상치", 1, "8.3%"],
    ]);
    expect(rows[0].advice).toContain("‘중복 제거’");
    expect(rows[1].advice).toContain("‘빈 값 채우기’");
  });

  it("covers every finding code, and lists rows for all but a constant column", () => {
    const codes = Object.keys(FINDING_LABELS) as (keyof typeof FINDING_LABELS)[];

    expect(codes).toHaveLength(8);
    for (const code of codes) {
      expect(FINDING_ADVICE[code].length).toBeGreaterThan(10);
      expect(canListRows(code)).toBe(code !== "CONSTANT_COLUMN");
    }
  });
});

describe("describeFindingRows", () => {
  it("says how many rows there are and how many are shown", () => {
    expect(describeFindingRows({ total: 0, rows: [] })).toBe("해당하는 행이 없습니다.");
    expect(describeFindingRows({ total: 2, rows: [[1], [2]] })).toBe("2행 모두 보여 줍니다.");
    expect(describeFindingRows({ total: 1500, rows: Array.from({ length: 100 }, () => [1]) })).toBe(
      "1,500행 중 처음 100행을 보여 줍니다. 나머지는 파이프라인이나 SQL로 확인하세요.",
    );
  });
});
