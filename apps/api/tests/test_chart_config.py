"""Chart configurations: the closed schema and how it is checked against a dataset."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError

from app.domain.charts import (
    MAX_BAR_CATEGORIES,
    MAX_HISTOGRAM_BINS,
    MAX_LINE_POINTS,
    MAX_SCATTER_POINTS,
    BarConfig,
    ChartConfig,
    HistogramConfig,
    LineConfig,
    ScatterConfig,
    check_config,
)

ADAPTER: TypeAdapter[ChartConfig] = TypeAdapter(ChartConfig)
COLUMNS = {
    "region": "string",
    "amount": "integer",
    "price": "float",
    "sold_on": "date",
    "sold_at": "datetime",
    "opens": "time",
    "paid": "boolean",
}


def parse(document: dict[str, Any]) -> ChartConfig:
    return ADAPTER.validate_python(document)


def problems(document: dict[str, Any]) -> list[tuple[str, str]]:
    return [(p.field, p.message) for p in check_config(parse(document), COLUMNS)]


def fields(document: dict[str, Any]) -> list[str]:
    return [field for field, _message in problems(document)]


# --- the schema -------------------------------------------------------------


def test_each_chart_type_has_its_own_settings_and_defaults() -> None:
    bar = parse({"chart_type": "bar", "x": "region", "y": {"function": "count"}})
    line = parse(
        {"chart_type": "line", "x": "sold_on", "y": {"function": "sum", "column": "amount"}}
    )
    scatter = parse({"chart_type": "scatter", "x": "amount", "y": "price"})
    histogram = parse({"chart_type": "histogram", "column": "price"})

    assert isinstance(bar, BarConfig)
    assert (bar.sort, bar.limit, bar.time_bucket, bar.y.column) == ("value_desc", 20, "none", None)
    assert isinstance(line, LineConfig)
    assert (line.limit, line.time_bucket) == (500, "none")
    assert isinstance(scatter, ScatterConfig)
    assert scatter.max_points == 1000
    assert isinstance(histogram, HistogramConfig)
    assert histogram.bins == 20


def test_a_configuration_roundtrips_through_json() -> None:
    document = {
        "chart_type": "bar",
        "x": "sold_on",
        "y": {"function": "mean", "column": "price"},
        "time_bucket": "month",
        "sort": "x_asc",
        "limit": 12,
    }

    assert parse(document).model_dump(mode="json") == document


@pytest.mark.parametrize(
    "document",
    [
        {"chart_type": "pie", "x": "region", "y": {"function": "count"}},
        {"x": "region", "y": {"function": "count"}},
        {"chart_type": "bar", "y": {"function": "count"}},
        {"chart_type": "bar", "x": "", "y": {"function": "count"}},
        {"chart_type": "bar", "x": "a" * 129, "y": {"function": "count"}},
        {"chart_type": "bar", "x": "region", "y": {"function": "median", "column": "amount"}},
        {"chart_type": "bar", "x": "region", "y": {"function": "count"}, "sort": "random"},
        {"chart_type": "bar", "x": "region", "y": {"function": "count"}, "limit": 0},
        {
            "chart_type": "bar",
            "x": "region",
            "y": {"function": "count"},
            "limit": MAX_BAR_CATEGORIES + 1,
        },
        {"chart_type": "bar", "x": "region", "y": {"function": "count"}, "time_bucket": "week"},
        {
            "chart_type": "line",
            "x": "sold_on",
            "y": {"function": "count"},
            "limit": MAX_LINE_POINTS + 1,
        },
        {"chart_type": "line", "x": "sold_on", "y": {"function": "count"}, "sort": "x_asc"},
        {"chart_type": "scatter", "x": "amount"},
        {"chart_type": "scatter", "x": "amount", "y": "price", "max_points": 9},
        {
            "chart_type": "scatter",
            "x": "amount",
            "y": "price",
            "max_points": MAX_SCATTER_POINTS + 1,
        },
        {"chart_type": "histogram", "column": "price", "bins": 1},
        {"chart_type": "histogram", "column": "price", "bins": MAX_HISTOGRAM_BINS + 1},
        # Nothing free-form: no expression, filter or SQL field exists.
        {"chart_type": "histogram", "column": "price", "where": "1 = 1"},
        {"chart_type": "bar", "x": "region", "y": {"function": "count"}, "sql": "SELECT 1"},
        {"chart_type": "bar", "x": "region", "y": {"function": "sum", "expression": "a + b"}},
    ],
)
def test_anything_outside_the_closed_schema_is_refused(document: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        parse(document)


# --- fitting a dataset ------------------------------------------------------


@pytest.mark.parametrize(
    "document",
    [
        {"chart_type": "bar", "x": "region", "y": {"function": "count"}},
        {"chart_type": "bar", "x": "paid", "y": {"function": "count", "column": "region"}},
        {"chart_type": "bar", "x": "region", "y": {"function": "sum", "column": "amount"}},
        {"chart_type": "bar", "x": "amount", "y": {"function": "max", "column": "price"}},
        {
            "chart_type": "bar",
            "x": "sold_on",
            "y": {"function": "mean", "column": "price"},
            "time_bucket": "month",
        },
        {
            "chart_type": "line",
            "x": "sold_at",
            "y": {"function": "sum", "column": "amount"},
            "time_bucket": "day",
        },
        {"chart_type": "line", "x": "amount", "y": {"function": "min", "column": "price"}},
        {"chart_type": "line", "x": "opens", "y": {"function": "count"}},
        {"chart_type": "scatter", "x": "amount", "y": "price"},
        {"chart_type": "histogram", "column": "amount"},
    ],
)
def test_configurations_that_fit(document: dict[str, Any]) -> None:
    assert problems(document) == []


@pytest.mark.parametrize(
    ("document", "expected"),
    [
        (
            {"chart_type": "bar", "x": "nope", "y": {"function": "count"}},
            ["config.x"],
        ),
        (
            {"chart_type": "bar", "x": "region", "y": {"function": "sum"}},
            ["config.y.column"],
        ),
        (
            {"chart_type": "bar", "x": "region", "y": {"function": "sum", "column": "region"}},
            ["config.y.column"],
        ),
        (
            {"chart_type": "bar", "x": "region", "y": {"function": "mean", "column": "sold_on"}},
            ["config.y.column"],
        ),
        (
            {"chart_type": "bar", "x": "region", "y": {"function": "count", "column": "nope"}},
            ["config.y.column"],
        ),
        (
            {
                "chart_type": "bar",
                "x": "region",
                "y": {"function": "count"},
                "time_bucket": "month",
            },
            ["config.time_bucket"],
        ),
        (
            {"chart_type": "line", "x": "region", "y": {"function": "count"}},
            ["config.x"],
        ),
        (
            {"chart_type": "line", "x": "paid", "y": {"function": "max", "column": "paid"}},
            ["config.x", "config.y.column"],
        ),
        (
            {"chart_type": "scatter", "x": "region", "y": "nope"},
            ["config.x", "config.y"],
        ),
        (
            {"chart_type": "histogram", "column": "sold_on"},
            ["config.column"],
        ),
    ],
)
def test_every_misfit_is_reported_at_its_field(
    document: dict[str, Any], expected: list[str]
) -> None:
    assert fields(document) == expected


def test_messages_name_the_column_and_say_what_to_do() -> None:
    ((field, missing),) = problems({"chart_type": "histogram", "column": "nope"})
    ((_field, wrong_type),) = problems({"chart_type": "histogram", "column": "region"})

    assert field == "config.column"
    assert "‘nope’" in missing
    assert "없습니다" in missing
    assert "‘region’" in wrong_type
    assert "숫자" in wrong_type
