"""Quality rules as pure functions: thresholds, fences, type majority, wording, order."""

from __future__ import annotations

import math
from typing import Any

import pytest
from pydantic import ValidationError

from app.domain.quality import (
    ALGORITHM_VERSION,
    MIN_OUTLIER_VALUES,
    ColumnProfile,
    DuplicateSummary,
    Fences,
    MixedType,
    NumericSummary,
    OutlierResult,
    QualityRules,
    build_findings,
    dominant_text_type,
    format_number,
    format_percent,
    outlier_fences,
    shorten_example,
)

# The reference column of the quality fixtures: 1..9 and 100, sorted.
# Quartiles by linear interpolation at (n - 1) * p, n = 10:
#   Q1: position 2.25 -> 3 + 0.25 * (4 - 3) = 3.25
#   Q2: position 4.5  -> 5 + 0.5  * (6 - 5) = 5.5
#   Q3: position 6.75 -> 7 + 0.75 * (8 - 7) = 7.75
# IQR = 4.5; with k = 1.5 the fences are 3.25 - 6.75 = -3.5 and 7.75 + 6.75 = 14.5.
# Mean = 145 / 10 = 14.5; population variance = 10285 / 10 - 14.5^2 = 818.25.
REFERENCE = NumericSummary(
    count=10,
    minimum=1.0,
    maximum=100.0,
    mean=14.5,
    std=math.sqrt(818.25),
    q1=3.25,
    median=5.5,
    q3=7.75,
)


def profile(**overrides: Any) -> ColumnProfile:
    values: dict[str, Any] = {
        "name": "amount",
        "type": "integer",
        "position": 1,
        "row_count": 10,
        "non_null": 10,
        "nan": 0,
        "infinite": 0,
        "blank": 0,
        "constant": False,
        "minimum": 1,
        "maximum": 100,
        "numeric": None,
        "outliers": None,
        "mixed": None,
    }
    values.update(overrides)
    return ColumnProfile(**values)


NO_DUPLICATES = DuplicateSummary(duplicate_rows=0, duplicate_groups=0, examples=[])


# --- rules --------------------------------------------------------------------


def test_default_rules_are_the_documented_thresholds() -> None:
    rules = QualityRules()

    assert rules.document() == {
        "algorithm_version": ALGORITHM_VERSION,
        "outlier_method": "iqr",
        "iqr_multiplier": 1.5,
        "zscore_threshold": 3.0,
        "missing_warning_ratio": 0.2,
        "mixed_type_min_ratio": 0.9,
    }


@pytest.mark.parametrize(
    "rules",
    [
        {"outlier_method": "mad"},
        {"iqr_multiplier": 0.4},
        {"iqr_multiplier": 11},
        {"iqr_multiplier": float("nan")},
        {"zscore_threshold": 0.5},
        {"zscore_threshold": float("inf")},
        {"missing_warning_ratio": -0.1},
        {"missing_warning_ratio": 1.5},
        {"mixed_type_min_ratio": 1.0},
        {"mixed_type_min_ratio": 0.4},
        {"sample": 1000},
        {"iqr_multiplier": "1.5; DROP TABLE x"},
    ],
)
def test_rules_outside_the_closed_ranges_are_refused(rules: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        QualityRules.model_validate(rules)


def test_rules_key_identifies_the_rules() -> None:
    same = QualityRules(iqr_multiplier=1.5)

    assert QualityRules().key() == same.key()
    assert len(QualityRules().key()) == 64
    assert QualityRules(iqr_multiplier=3).key() != QualityRules().key()
    assert QualityRules(outlier_method="zscore").key() != QualityRules().key()


# --- outlier fences -----------------------------------------------------------


def test_iqr_fences_match_the_hand_computed_reference() -> None:
    fences, reason = outlier_fences(REFERENCE, QualityRules())

    assert reason is None
    assert fences == Fences(lower=-3.5, upper=14.5)
    assert REFERENCE.iqr == 4.5


def test_iqr_multiplier_widens_the_fences() -> None:
    fences, _ = outlier_fences(REFERENCE, QualityRules(iqr_multiplier=3))

    assert fences == Fences(lower=3.25 - 13.5, upper=7.75 + 13.5)


def test_zscore_fences_use_the_population_standard_deviation() -> None:
    fences, reason = outlier_fences(
        REFERENCE, QualityRules(outlier_method="zscore", zscore_threshold=2)
    )

    assert reason is None
    assert fences is not None
    std = math.sqrt(818.25)
    assert fences.lower == pytest.approx(14.5 - 2 * std)
    assert fences.upper == pytest.approx(14.5 + 2 * std)
    # 100 is 2.99 standard deviations above the mean: outside z = 2, inside z = 3.
    assert fences.upper < 100
    wide, _ = outlier_fences(REFERENCE, QualityRules(outlier_method="zscore"))
    assert wide is not None
    assert wide.upper > 100


@pytest.mark.parametrize("method", ["iqr", "zscore"])
def test_too_few_values_are_not_judged(method: str) -> None:
    few = NumericSummary(
        count=MIN_OUTLIER_VALUES - 1,
        minimum=1,
        maximum=9,
        mean=5,
        std=3,
        q1=2,
        median=5,
        q3=7,
    )

    fences, reason = outlier_fences(few, QualityRules(outlier_method=method))

    assert fences is None
    assert reason is not None
    assert "4개 미만" in reason


@pytest.mark.parametrize("method", ["iqr", "zscore"])
def test_a_column_with_one_value_is_not_judged(method: str) -> None:
    same = NumericSummary(count=20, minimum=7, maximum=7, mean=7, std=0, q1=7, median=7, q3=7)

    fences, reason = outlier_fences(same, QualityRules(outlier_method=method))

    assert fences is None
    assert reason == "값이 모두 같아 판단하지 않았습니다."


def test_zscore_needs_a_finite_mean_and_spread() -> None:
    huge = NumericSummary(
        count=5, minimum=-1e308, maximum=1e308, mean=math.inf, std=math.nan, q1=0, median=0, q3=0
    )

    fences, reason = outlier_fences(huge, QualityRules(outlier_method="zscore"))

    assert fences is None
    assert reason is not None


def test_an_iqr_of_zero_flags_every_other_value() -> None:
    mostly_zero = NumericSummary(
        count=10, minimum=0, maximum=5, mean=0.5, std=1.5, q1=0, median=0, q3=0
    )

    fences, _ = outlier_fences(mostly_zero, QualityRules())

    assert fences == Fences(lower=0, upper=0)


# --- mixed types --------------------------------------------------------------


@pytest.mark.parametrize(
    ("counts", "non_null", "expected"),
    [
        # 9 of 10 integers: the majority rule is met (>= 0.9).
        ({"integer": 9}, 10, ("integer", 9)),
        # 8 of 10: below the threshold.
        ({"integer": 8}, 10, None),
        # Every value is an integer: the column stayed text on purpose (leading zeros).
        ({"integer": 10}, 10, None),
        # Integers and decimals together are numbers.
        ({"integer": 5, "number": 5}, 11, ("float", 10)),
        ({"boolean": 19}, 20, ("boolean", 19)),
        ({"date": 95, "datetime": 1}, 100, ("date", 95)),
        ({"datetime": 9}, 10, ("datetime", 9)),
        ({}, 10, None),
        ({}, 0, None),
    ],
)
def test_dominant_text_type(
    counts: dict[str, int], non_null: int, expected: tuple[str, int] | None
) -> None:
    assert dominant_text_type(counts, non_null, 0.9) == expected


def test_ties_go_to_the_importer_order() -> None:
    assert dominant_text_type({"integer": 9}, 10, 0.5) == ("integer", 9)
    assert dominant_text_type({"boolean": 5, "date": 5}, 10, 0.5) == ("boolean", 5)
    assert dominant_text_type({"boolean": 6, "date": 3}, 10, 0.5) == ("boolean", 6)


def test_long_examples_are_cut() -> None:
    assert shorten_example("x" * 60) == "x" * 60
    assert shorten_example("x" * 61) == "x" * 60 + "…"


# --- wording ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("part", "total", "text"),
    [
        (0, 10, "0%"),
        (1, 10, "10%"),
        (1, 3, "33%"),
        (1, 40, "2.5%"),
        (1, 2000, "0.1% 미만"),
        (5, 0, "0%"),
        (2, 200, "1%"),
    ],
)
def test_percent_wording_matches_the_web_app(part: int, total: int, text: str) -> None:
    assert format_percent(part, total) == text


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (0.0, "0"),
        (-0.0, "0"),
        (14.5, "14.5"),
        (-3.5, "-3.5"),
        (1234567.25, "1,234,567.25"),
        (1 / 3, "0.333333"),
        (1e20, "1e+20"),
        (1e-9, "1e-09"),
    ],
)
def test_number_wording(value: float, text: str) -> None:
    assert format_number(value) == text


# --- findings -----------------------------------------------------------------


def test_missing_values_become_a_warning_at_the_threshold() -> None:
    rules = QualityRules(missing_warning_ratio=0.2)
    below = build_findings(10, [profile(non_null=9)], NO_DUPLICATES, rules)
    at = build_findings(10, [profile(non_null=8)], NO_DUPLICATES, rules)

    assert [(f.code, f.level, f.count) for f in below] == [("MISSING_VALUES", "info", 1)]
    assert below[0].message == "‘amount’ 열의 값 1개(10%)가 비어 있습니다."
    assert [(f.code, f.level, f.count) for f in at] == [("MISSING_VALUES", "warning", 2)]
    assert at[0].message.endswith("주의 기준(20%) 이상입니다.")


def test_an_empty_column_is_reported_once() -> None:
    found = build_findings(10, [profile(non_null=0)], NO_DUPLICATES, QualityRules())

    assert [(f.code, f.level) for f in found] == [("ALL_MISSING", "warning")]


def test_constant_columns_need_two_values() -> None:
    one = build_findings(
        10, [profile(non_null=1, constant=True, row_count=1)], NO_DUPLICATES, QualityRules()
    )
    many = build_findings(10, [profile(constant=True)], NO_DUPLICATES, QualityRules())

    assert one == []
    assert [f.code for f in many] == ["CONSTANT_COLUMN"]


def test_outliers_are_information_never_errors() -> None:
    fences = Fences(lower=-3.5, upper=14.5)
    column = profile(
        numeric=REFERENCE,
        outliers=OutlierResult(method="iqr", fences=fences, below=0, above=1, skipped_reason=None),
    )

    (finding,) = build_findings(10, [column], NO_DUPLICATES, QualityRules())

    assert (finding.code, finding.level, finding.count) == ("OUTLIERS", "info", 1)
    assert finding.message == (
        "‘amount’ 열에서 IQR 기준(1.5배) 범위 -3.5 ~ 14.5 밖의 값이 1개(10%) 있습니다"
        "(아래 0개, 위 1개). 통계적으로 드문 값이라는 뜻이며 오류라는 뜻은 아닙니다."
    )


def test_mixed_types_name_the_type_and_the_examples() -> None:
    column = profile(
        name="qty",
        type="string",
        non_null=10,
        mixed=MixedType(dominant_type="integer", matching=9, non_matching=1, examples=[("N/A", 1)]),
    )

    (finding,) = build_findings(10, [column], NO_DUPLICATES, QualityRules())

    assert (finding.code, finding.level, finding.count) == ("MIXED_TYPES", "warning", 1)
    assert finding.message == (
        "‘qty’ 열은 값 9개(90%)가 정수 형식이지만 1개가 형식에 맞지 않아 문자열로 저장되었습니다. "
        "맞지 않는 값 예: ‘N/A’ 1개"
    )


def test_non_finite_and_blank_values_are_counted_apart() -> None:
    found = build_findings(
        10,
        [
            profile(type="float", nan=2, infinite=1),
            profile(name="memo", type="string", position=2, blank=3),
        ],
        NO_DUPLICATES,
        QualityRules(),
    )

    assert [(f.code, f.count) for f in found] == [("NON_FINITE", 3), ("BLANK_TEXT", 3)]
    assert "숫자가 아닌 값(NaN) 2개와 무한대 1개" in found[0].message


def test_findings_are_ordered_warnings_first_then_kind_then_position() -> None:
    duplicates = DuplicateSummary(duplicate_rows=2, duplicate_groups=1, examples=[(1, 3)])
    columns = [
        profile(name="a", position=1, non_null=9),
        profile(name="b", position=2, non_null=0),
        profile(name="c", position=3, non_null=5, constant=True),
    ]

    found = build_findings(10, columns, duplicates, QualityRules())

    assert [(f.level, f.code, f.column) for f in found] == [
        ("warning", "DUPLICATE_ROWS", None),
        ("warning", "ALL_MISSING", "b"),
        ("warning", "MISSING_VALUES", "c"),
        ("info", "MISSING_VALUES", "a"),
        ("info", "CONSTANT_COLUMN", "c"),
    ]
    assert found[0].message == (
        "모든 열의 값이 앞의 행과 같은 행이 2개(20%) 있습니다. "
        "모든 열 기준으로 중복을 제거하면 이 행들이 지워집니다."
    )
    assert {f.level for f in found} <= {"warning", "info"}
