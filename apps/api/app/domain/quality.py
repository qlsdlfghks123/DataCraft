"""Data quality rules: what a report measures, its thresholds and its judgements.

A quality report is a fixed set of rule-based checks over one immutable
dataset version (ADR-013). The analytics store measures; this module decides
what the measurements mean. Nothing is learned or guessed: the same version
and the same rules always give the same report. A statistical outlier is
reported as a value worth a look, never as an error.

Definitions (also stated on screen):

* Empty value: SQL NULL. Text that is empty or only whitespace is counted
  separately ("blank") and is not empty. NaN and infinity are values of a
  float column; they are counted separately and left out of every statistic.
* Duplicate row: a row whose values in every column equal those of an earlier
  row, empty values counting as equal to each other (and NaN to NaN). This is
  exactly what ``drop_duplicates`` without a subset removes.
* Quartiles: linear interpolation between the two nearest ranks of the sorted
  finite values (Hyndman & Fan type 7, as Excel ``PERCENTILE.INC`` and NumPy's
  default), position ``(n - 1) * p``.
* IQR outlier: a value below ``Q1 - k * IQR`` or above ``Q3 + k * IQR``.
* Z-score outlier: a value whose distance from the mean is more than ``z``
  population standard deviations.
* Mixed types: a text column in which at least ``mixed_type_min_ratio`` of the
  non-empty values follow one of the importer's typing patterns, but not all.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

#: Bump when a definition changes. It is part of the stored rules, so an old
#: report is never mistaken for one computed by the current definitions.
ALGORITHM_VERSION = 1
#: Outliers are not judged on fewer finite values than this.
MIN_OUTLIER_VALUES = 4
#: Example values and duplicate groups listed per item.
MAX_EXAMPLES = 5
#: Example values longer than this are cut.
MAX_EXAMPLE_LENGTH = 60

OutlierMethod = Literal["iqr", "zscore"]
Level = Literal["warning", "info"]
FindingCode = Literal[
    "DUPLICATE_ROWS",
    "ALL_MISSING",
    "MISSING_VALUES",
    "MIXED_TYPES",
    "NON_FINITE",
    "BLANK_TEXT",
    "CONSTANT_COLUMN",
    "OUTLIERS",
]
TextType = Literal["integer", "float", "boolean", "date", "datetime"]

#: The types a text column may mostly hold, in the importer's order, with the
#: value classes (``app.domain.text_types``) each one accepts.
TEXT_TYPE_CLASSES: dict[TextType, tuple[str, ...]] = {
    "integer": ("integer",),
    "float": ("integer", "number"),
    "boolean": ("boolean",),
    "date": ("date",),
    "datetime": ("datetime",),
}

_TYPE_LABELS: dict[str, str] = {
    "integer": "정수",
    "float": "실수",
    "boolean": "참/거짓",
    "date": "날짜",
    "datetime": "날짜·시간",
}
_CODE_ORDER: tuple[FindingCode, ...] = (
    "DUPLICATE_ROWS",
    "ALL_MISSING",
    "MIXED_TYPES",
    "MISSING_VALUES",
    "NON_FINITE",
    "BLANK_TEXT",
    "CONSTANT_COLUMN",
    "OUTLIERS",
)


class QualityRules(BaseModel):
    """The thresholds of one report. Closed: unknown fields are refused."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    outlier_method: OutlierMethod = Field(
        default="iqr", description="iqr: quartile fences; zscore: distance from the mean"
    )
    iqr_multiplier: float = Field(
        default=1.5, ge=0.5, le=10, allow_inf_nan=False, description="k in Q1 - k*IQR"
    )
    zscore_threshold: float = Field(
        default=3.0, ge=1, le=10, allow_inf_nan=False, description="z in |x - mean| > z*sd"
    )
    missing_warning_ratio: float = Field(
        default=0.2,
        ge=0,
        le=1,
        allow_inf_nan=False,
        description="Empty values from this share of the rows on are a warning",
    )
    mixed_type_min_ratio: float = Field(
        default=0.9,
        ge=0.5,
        lt=1,
        allow_inf_nan=False,
        description="Share of a text column's values that must follow one type",
    )

    def document(self) -> dict[str, Any]:
        """The stored form: every threshold plus the algorithm version."""
        return {"algorithm_version": ALGORITHM_VERSION, **self.model_dump(mode="json")}

    def key(self) -> str:
        """Identifies these rules: same key, same report for a version."""
        canonical = json.dumps(self.document(), sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(canonical.encode()).hexdigest()


# --- measurements -----------------------------------------------------------


@dataclass(frozen=True)
class NumericSummary:
    """Statistics of the finite values of a numeric column."""

    count: int
    minimum: float | None
    maximum: float | None
    mean: float | None
    #: Population standard deviation.
    std: float | None
    q1: float | None
    median: float | None
    q3: float | None

    @property
    def iqr(self) -> float | None:
        if self.q1 is None or self.q3 is None:
            return None
        return self.q3 - self.q1


@dataclass(frozen=True)
class Fences:
    """Values strictly below ``lower`` or above ``upper`` are outliers."""

    lower: float
    upper: float


@dataclass(frozen=True)
class OutlierResult:
    method: OutlierMethod
    fences: Fences | None
    below: int
    above: int
    #: Why outliers were not judged (then ``fences`` is None).
    skipped_reason: str | None

    @property
    def count(self) -> int:
        return self.below + self.above


@dataclass(frozen=True)
class MixedType:
    dominant_type: TextType
    matching: int
    non_matching: int
    #: The most frequent values that do not follow the type, with their counts.
    examples: list[tuple[str, int]]


@dataclass(frozen=True)
class ColumnProfile:
    name: str
    type: str
    position: int
    row_count: int
    non_null: int
    nan: int
    infinite: int
    #: Text values that are empty or only whitespace (text columns only).
    blank: int
    #: Every non-empty value is the same.
    constant: bool
    #: Smallest and largest value for display (finite numbers, dates, times).
    minimum: Any
    maximum: Any
    numeric: NumericSummary | None
    outliers: OutlierResult | None
    mixed: MixedType | None

    @property
    def null_count(self) -> int:
        return self.row_count - self.non_null


@dataclass(frozen=True)
class DuplicateSummary:
    #: Rows equal to an earlier row (what dropping duplicates would remove).
    duplicate_rows: int
    #: Distinct rows that occur more than once.
    duplicate_groups: int
    #: ``(first row number, rows in the group)``, 1-based, earliest first.
    examples: list[tuple[int, int]]


@dataclass(frozen=True)
class Finding:
    code: FindingCode
    level: Level
    column: str | None
    message: str
    count: int | None


# --- judgements -------------------------------------------------------------


def outlier_fences(
    summary: NumericSummary, rules: QualityRules
) -> tuple[Fences | None, str | None]:
    """The range outside which a value is an outlier, or why none is judged."""
    if summary.count < MIN_OUTLIER_VALUES:
        return None, f"유한한 값이 {MIN_OUTLIER_VALUES}개 미만이라 판단하지 않았습니다."
    if summary.minimum == summary.maximum:
        return None, "값이 모두 같아 판단하지 않았습니다."
    if rules.outlier_method == "iqr":
        q1, q3 = summary.q1, summary.q3
        if q1 is None or q3 is None:  # pragma: no cover - present whenever count > 0
            return None, "사분위수를 계산하지 못해 판단하지 않았습니다."
        spread = q3 - q1
        fences = Fences(q1 - rules.iqr_multiplier * spread, q3 + rules.iqr_multiplier * spread)
    else:
        mean, std = summary.mean, summary.std
        if mean is None or std is None or not math.isfinite(mean) or not math.isfinite(std):
            return None, "값이 너무 커서 평균이나 표준편차를 계산하지 못해 판단하지 않았습니다."
        if std == 0:
            return None, "표준편차가 0이라 판단하지 않았습니다."
        fences = Fences(mean - rules.zscore_threshold * std, mean + rules.zscore_threshold * std)
    if math.isnan(fences.lower) or math.isnan(fences.upper):
        return None, "값이 너무 커서 경계를 계산하지 못해 판단하지 않았습니다."
    return fences, None


def dominant_text_type(
    class_counts: Mapping[str, int], non_null: int, min_ratio: float
) -> tuple[TextType, int] | None:
    """The type most values of a text column follow, when some values do not.

    The type with the most matching values wins; ties go to the importer's
    order (integer before float). ``None`` when the column has no values,
    when every value follows the type (the column stayed text on purpose,
    for example for leading zeros) or when the share is below ``min_ratio``.
    """
    if non_null <= 0:
        return None
    best: TextType | None = None
    best_count = 0
    for type_name, classes in TEXT_TYPE_CLASSES.items():
        matching = sum(class_counts.get(name, 0) for name in classes)
        if matching > best_count:
            best, best_count = type_name, matching
    if best is None or best_count >= non_null or best_count / non_null < min_ratio:
        return None
    return best, best_count


def text_values_outside(dominant: TextType) -> tuple[str, ...]:
    """The value classes that follow ``dominant``; every other value is an example."""
    return TEXT_TYPE_CLASSES[dominant]


def shorten_example(value: str) -> str:
    return value if len(value) <= MAX_EXAMPLE_LENGTH else value[:MAX_EXAMPLE_LENGTH] + "…"


# --- wording ----------------------------------------------------------------


def format_count(value: int) -> str:
    return f"{value:,}"


def format_percent(part: int, total: int) -> str:
    """Same rounding as the web app: whole percent from 10 %, otherwise one decimal."""
    if total <= 0:
        return "0%"
    percent = part / total * 100
    if 0 < percent < 0.1:
        return "0.1% 미만"
    if percent >= 10 or percent == int(percent):
        return f"{percent:.0f}%"
    return f"{percent:.1f}%"


def format_number(value: float) -> str:
    """A number for a sentence: thousands separators, at most six decimals."""
    if value == 0:
        return "0"
    if not math.isfinite(value) or abs(value) >= 1e15 or abs(value) < 1e-6:
        return f"{value:.6g}"
    return f"{value:,.6f}".rstrip("0").rstrip(".")


def format_ratio(ratio: float) -> str:
    return format_number(round(ratio * 100, 4)) + "%"


def _name(column: str) -> str:
    return f"‘{column}’"


def _outlier_rule(rules: QualityRules) -> str:
    if rules.outlier_method == "iqr":
        return f"IQR 기준({format_number(rules.iqr_multiplier)}배)"
    return f"Z-점수 기준(평균에서 표준편차의 {format_number(rules.zscore_threshold)}배)"


def _column_findings(column: ColumnProfile, rules: QualityRules) -> list[Finding]:
    found: list[Finding] = []
    name = _name(column.name)
    nulls = column.null_count
    if column.row_count > 0 and nulls == column.row_count:
        found.append(
            Finding(
                "ALL_MISSING",
                "warning",
                column.name,
                f"{name} 열은 모든 값이 비어 있습니다.",
                nulls,
            )
        )
    elif nulls > 0:
        warning = nulls / column.row_count >= rules.missing_warning_ratio
        message = (
            f"{name} 열의 값 {format_count(nulls)}개({format_percent(nulls, column.row_count)})가 "
            "비어 있습니다."
        )
        if warning:
            message += f" 주의 기준({format_ratio(rules.missing_warning_ratio)}) 이상입니다."
        found.append(
            Finding("MISSING_VALUES", "warning" if warning else "info", column.name, message, nulls)
        )

    if column.mixed is not None:
        mixed = column.mixed
        examples = ", ".join(
            f"‘{value}’ {format_count(count)}개" for value, count in mixed.examples
        )
        found.append(
            Finding(
                "MIXED_TYPES",
                "warning",
                column.name,
                f"{name} 열은 값 {format_count(mixed.matching)}개"
                f"({format_percent(mixed.matching, column.non_null)})가 "
                f"{_TYPE_LABELS[mixed.dominant_type]} 형식이지만 "
                f"{format_count(mixed.non_matching)}개가 형식에 맞지 않아 문자열로 저장되었습니다."
                + (f" 맞지 않는 값 예: {examples}" if examples else ""),
                mixed.non_matching,
            )
        )

    if column.nan or column.infinite:
        parts = []
        if column.nan:
            parts.append(f"숫자가 아닌 값(NaN) {format_count(column.nan)}개")
        if column.infinite:
            parts.append(f"무한대 {format_count(column.infinite)}개")
        found.append(
            Finding(
                "NON_FINITE",
                "info",
                column.name,
                f"{name} 열에 {'와 '.join(parts)}가 있습니다. "
                "범위·통계·이상치 계산에서 제외했습니다.",
                column.nan + column.infinite,
            )
        )

    if column.blank:
        found.append(
            Finding(
                "BLANK_TEXT",
                "info",
                column.name,
                f"{name} 열에 빈 문자열이거나 공백만 있는 값이 {format_count(column.blank)}개 "
                "있습니다. 빈 값으로 세지 않았습니다.",
                column.blank,
            )
        )

    if column.constant and column.non_null >= 2:
        found.append(
            Finding(
                "CONSTANT_COLUMN",
                "info",
                column.name,
                f"{name} 열의 비어 있지 않은 값 {format_count(column.non_null)}개가 모두 같습니다.",
                column.non_null,
            )
        )

    outliers = column.outliers
    if outliers is not None and outliers.fences is not None and outliers.count > 0:
        finite = column.numeric.count if column.numeric is not None else 0
        low, high = outliers.fences.lower, outliers.fences.upper
        share = format_percent(outliers.count, finite)
        found.append(
            Finding(
                "OUTLIERS",
                "info",
                column.name,
                f"{name} 열에서 {_outlier_rule(rules)} 범위 "
                f"{format_number(low)} ~ {format_number(high)} "
                f"밖의 값이 {format_count(outliers.count)}개({share}) 있습니다"
                f"(아래 {format_count(outliers.below)}개, 위 {format_count(outliers.above)}개). "
                "통계적으로 드문 값이라는 뜻이며 오류라는 뜻은 아닙니다.",
                outliers.count,
            )
        )
    return found


def build_findings(
    row_count: int,
    columns: Sequence[ColumnProfile],
    duplicates: DuplicateSummary,
    rules: QualityRules,
) -> list[Finding]:
    """Every finding, warnings first, then by kind and column position."""
    found: list[Finding] = []
    if duplicates.duplicate_rows > 0:
        found.append(
            Finding(
                "DUPLICATE_ROWS",
                "warning",
                None,
                f"모든 열의 값이 앞의 행과 같은 행이 {format_count(duplicates.duplicate_rows)}개"
                f"({format_percent(duplicates.duplicate_rows, row_count)}) 있습니다. "
                "모든 열 기준으로 중복을 제거하면 이 행들이 지워집니다.",
                duplicates.duplicate_rows,
            )
        )
    positions = {column.name: column.position for column in columns}
    for column in columns:
        found.extend(_column_findings(column, rules))
    return sorted(
        found,
        key=lambda item: (
            0 if item.level == "warning" else 1,
            _CODE_ORDER.index(item.code),
            positions.get(item.column, 0) if item.column is not None else 0,
        ),
    )
