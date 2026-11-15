"""Export rules as pure functions: download names and the CSV formula guard."""

from __future__ import annotations

import polars as pl
import pytest

from app.domain.exports import (
    FORMULA_TRIGGERS,
    download_name,
    guard_text_columns,
    needs_formula_guard,
)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("매출", "매출_v3.csv"),
        ('매출 "3월"/결산', "매출 _3월_결산_v3.csv"),
        ("../../etc/passwd", "etc_passwd_v3.csv"),
        ("..\\..\\windows", "windows_v3.csv"),
        ("CON", "CON__v3.csv"),
        ("nul.txt", "nul.txt__v3.csv"),
        ("tab\there", "tab_here_v3.csv"),
        ("   ", "dataset_v3.csv"),
        ("x" * 150, "x" * 100 + "_v3.csv"),
    ],
)
def test_download_names_are_safe_file_names(name: str, expected: str) -> None:
    assert download_name(name, 3, "csv") == expected


def test_download_name_extension_follows_the_format() -> None:
    assert download_name("sales", 1, "parquet") == "sales_v1.parquet"


@pytest.mark.parametrize("trigger", FORMULA_TRIGGERS)
def test_every_trigger_needs_a_guard(trigger: str) -> None:
    assert needs_formula_guard(trigger + "1+1")


@pytest.mark.parametrize("value", ["", "plain", " =1", "'=1", "1-2", "a@b", "한글", "\n=1"])
def test_ordinary_text_needs_no_guard(value: str) -> None:
    assert not needs_formula_guard(value)


def test_guard_changes_only_text_cells_that_start_a_formula() -> None:
    values = [
        "=1+1",
        "+82",
        "-x",
        "@home",
        "\tTab",
        "\rCR",
        "＝1",
        "＋1",
        "－1",
        "＠1",
        "ok",
        None,
        "",
    ]
    frame = pl.DataFrame(
        {
            "text": values,
            "number": [-1, -2, 3, 4, 5, 6, 7, 8, 9, 10, 11, None, 13],
        }
    )

    guarded, count = guard_text_columns(frame)

    assert count == 10
    assert guarded["text"].to_list() == [
        "'" + value if value and needs_formula_guard(value) else value for value in values
    ]
    # Numbers cannot hold a formula and are written as they are.
    assert guarded["number"].equals(frame["number"])


def test_guard_agrees_with_the_trigger_list() -> None:
    samples = [trigger + "x" for trigger in FORMULA_TRIGGERS] + ["x", "x=", " +"]
    guarded, count = guard_text_columns(pl.DataFrame({"t": samples}))

    assert count == len(FORMULA_TRIGGERS)
    assert [value.startswith("'") for value in guarded["t"].to_list()] == [
        needs_formula_guard(value) for value in samples
    ]


def test_a_frame_without_text_is_returned_as_is() -> None:
    frame = pl.DataFrame({"n": [-1, 2]})

    guarded, count = guard_text_columns(frame)

    assert count == 0
    assert guarded is frame
