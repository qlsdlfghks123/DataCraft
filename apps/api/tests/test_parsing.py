"""Parsing and schema normalization for every supported format."""

from __future__ import annotations

import datetime as dt
import json
from decimal import Decimal
from pathlib import Path
from typing import Any

import polars as pl
import pytest
import xlsxwriter

from app.core.errors import AppError
from app.db.models import FileFormat
from app.services.parsing import (
    ParsedTable,
    ParseLimits,
    detect_delimiter,
    infer_text_column,
    normalize_column_names,
    parse_file,
    significant_digits,
)

LIMITS = ParseLimits(max_rows=100_000, max_columns=100)

# One small reference table, written in every format below.
REFERENCE = pl.DataFrame(
    {
        "id": [1, 2, 3],
        "name": ["사과", None, "감"],
        "amount": [1200.5, None, 900.0],
        "active": [True, False, True],
        "day": [dt.date(2026, 1, 1), dt.date(2026, 1, 2), dt.date(2026, 1, 3)],
        "ts": [
            dt.datetime(2026, 1, 1, 9, 30, 0),
            dt.datetime(2026, 1, 2, 0, 0, 0),
            dt.datetime(2026, 1, 3, 23, 59, 59),
        ],
        "code": ["001", "002", "003"],
    },
    schema_overrides={"ts": pl.Datetime("us")},
)
REFERENCE_TYPES = ["integer", "string", "float", "boolean", "date", "datetime", "string"]
REFERENCE_NULLS = [0, 1, 1, 0, 0, 0, 0]

REFERENCE_CSV = (
    "id,name,amount,active,day,ts,code\n"
    "1,사과,1200.5,true,2026-01-01,2026-01-01 09:30:00,001\n"
    "2,,,false,2026-01-02,2026-01-02T00:00,002\n"
    "3,감,900.0,TRUE,2026-01-03,2026-01-03 23:59:59,003\n"
)
REFERENCE_RECORDS: list[dict[str, Any]] = [
    {
        "id": 1,
        "name": "사과",
        "amount": 1200.5,
        "active": True,
        "day": "2026-01-01",
        "ts": "2026-01-01T09:30:00",
        "code": "001",
    },
    {
        "id": 2,
        "name": None,
        "amount": None,
        "active": False,
        "day": "2026-01-02",
        "ts": "2026-01-02T00:00:00",
        "code": "002",
    },
    {
        "id": 3,
        "name": "감",
        "amount": 900.0,
        "active": True,
        "day": "2026-01-03",
        "ts": "2026-01-03T23:59:59",
        "code": "003",
    },
]


def write(tmp_path: Path, name: str, data: bytes | str) -> Path:
    path = tmp_path / name
    path.write_bytes(data.encode("utf-8") if isinstance(data, str) else data)
    return path


def parse_csv_text(tmp_path: Path, text: str, **kwargs: Any) -> ParsedTable:
    return parse_file(write(tmp_path, "data.csv", text), FileFormat.CSV, limits=LIMITS, **kwargs)


def types_of(table: ParsedTable) -> dict[str, str]:
    return {column.name: column.type for column in table.columns}


def reference_file(tmp_path: Path, file_format: FileFormat) -> Path:
    if file_format is FileFormat.CSV:
        return write(tmp_path, "ref.csv", REFERENCE_CSV)
    if file_format is FileFormat.JSON:
        return write(tmp_path, "ref.json", json.dumps(REFERENCE_RECORDS, ensure_ascii=False))
    if file_format is FileFormat.JSONL:
        lines = "\n".join(json.dumps(r, ensure_ascii=False) for r in REFERENCE_RECORDS)
        return write(tmp_path, "ref.jsonl", lines + "\n")
    if file_format is FileFormat.PARQUET:
        path = tmp_path / "ref.parquet"
        REFERENCE.write_parquet(path)
        return path
    path = tmp_path / "ref.xlsx"
    REFERENCE.write_excel(path)
    return path


# --- one schema for every format -------------------------------------------


@pytest.mark.parametrize("file_format", list(FileFormat))
def test_reference_table_normalizes_identically(tmp_path: Path, file_format: FileFormat) -> None:
    table = parse_file(reference_file(tmp_path, file_format), file_format, limits=LIMITS)

    assert [c.name for c in table.columns] == REFERENCE.columns
    assert [c.type for c in table.columns] == REFERENCE_TYPES
    assert [c.null_count for c in table.columns] == REFERENCE_NULLS
    assert [c.position for c in table.columns] == list(range(1, 8))
    assert table.row_count == 3
    assert table.frame.equals(REFERENCE)
    assert table.warnings == []


@pytest.mark.parametrize("file_format", list(FileFormat))
def test_parsing_is_deterministic(tmp_path: Path, file_format: FileFormat) -> None:
    path = reference_file(tmp_path, file_format)

    first = parse_file(path, file_format, limits=LIMITS)
    second = parse_file(path, file_format, limits=LIMITS)

    assert first.frame.equals(second.frame)
    assert first.schema_document() == second.schema_document()


def test_schema_document_shape(tmp_path: Path) -> None:
    document = parse_csv_text(tmp_path, "Unit Price,qty\n1.5,2\n").schema_document()

    assert document == {
        "columns": [
            {
                "name": "Unit_Price",
                "original_name": "Unit Price",
                "position": 1,
                "type": "float",
                "null_count": 0,
            },
            {
                "name": "qty",
                "original_name": "qty",
                "position": 2,
                "type": "integer",
                "null_count": 0,
            },
        ],
        "source": {"format": "csv", "encoding": "utf-8", "delimiter": ","},
        "warnings": [
            {
                "code": "COLUMNS_RENAMED",
                "message": "열 이름 1개를 규칙에 맞게 바꿨습니다. "
                "원래 이름은 스키마에서 확인할 수 있습니다.",
            }
        ],
    }
    json.dumps(document)  # must be JSON serializable


# --- column names -----------------------------------------------------------


@pytest.mark.parametrize(
    ("original", "expected"),
    [
        (["id", "name"], ["id", "name"]),
        (["매출 합계(원)", "단가"], ["매출_합계_원", "단가"]),
        (["  padded  ", "a\tb\nc"], ["padded", "a_b_c"]),
        (["a", "a", "A", "a"], ["a", "a_2", "A_3", "a_4"]),
        (["", None, "   ", "---"], ["column_1", "column_2", "column_3", "column_4"]),
        (["2024", "1st place"], ["col_2024", "col_1st_place"]),
        (["__row_index", "_private_"], ["row_index", "private"]),
        (["a_2", "a", "a"], ["a_2", "a", "a_3"]),
        (["select", "from"], ["select", "from"]),
        (['na"me', "x; DROP TABLE t"], ["na_me", "x_DROP_TABLE_t"]),
        (["é"], ["é"]),
        ([1, 2.5, True], ["col_1", "col_2_5", "True"]),
    ],
)
def test_column_name_rules(original: list[object], expected: list[str]) -> None:
    assert normalize_column_names(original) == expected


def test_long_column_names_are_cut_and_stay_unique() -> None:
    names = normalize_column_names(["x" * 300, "x" * 300, "x" * 300])

    assert all(len(name) <= 128 for name in names)
    assert len({name.casefold() for name in names}) == 3
    assert names[1].endswith("_2")


def test_duplicate_and_blank_headers_keep_original_names(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, "a,a,,A\n1,2,3,4\n")

    assert [c.name for c in table.columns] == ["a", "a_2", "column_3", "A_3"]
    assert [c.original_name for c in table.columns] == ["a", "a", "", "A"]
    assert [w.code for w in table.warnings] == ["COLUMNS_RENAMED"]
    assert table.frame.row(0) == (1, 2, 3, 4)


# --- text typing rules ------------------------------------------------------


@pytest.mark.parametrize(
    ("values", "expected_dtype", "expected_values"),
    [
        (["1", "-2", "+3", None], pl.Int64, [1, -2, 3, None]),
        (["0", "10"], pl.Int64, [0, 10]),
        (["1", "2.5", "1e3", ".5", "3."], pl.Float64, [1.0, 2.5, 1000.0, 0.5, 3.0]),
        (["007", "010"], pl.String, ["007", "010"]),
        (["1", "02"], pl.String, ["1", "02"]),
        (["0.5", "00.5"], pl.String, ["0.5", "00.5"]),
        (["9223372036854775807"], pl.Int64, [9223372036854775807]),
        (["9223372036854775808"], pl.String, ["9223372036854775808"]),
        (["1e999"], pl.String, ["1e999"]),
        (["1", "x"], pl.String, ["1", "x"]),
        (["1,000", "2,500"], pl.String, ["1,000", "2,500"]),
        (["1 ", " 2"], pl.String, ["1 ", " 2"]),
        (["nan", "inf"], pl.String, ["nan", "inf"]),
        (["true", "FALSE", None], pl.Boolean, [True, False, None]),
        (["true", "yes"], pl.String, ["true", "yes"]),
        (["1", "0"], pl.Int64, [1, 0]),
        (
            ["2026-01-31", None],
            pl.Date,
            [dt.date(2026, 1, 31), None],
        ),
        (["2026-02-30"], pl.String, ["2026-02-30"]),
        (["2026/01/31"], pl.String, ["2026/01/31"]),
        (["01-31-2026"], pl.String, ["01-31-2026"]),
        (
            ["2026-01-31 09:30", "2026-01-31T09:30:15", "2026-01-31 09:30:15.250"],
            pl.Datetime("us"),
            [
                dt.datetime(2026, 1, 31, 9, 30),
                dt.datetime(2026, 1, 31, 9, 30, 15),
                dt.datetime(2026, 1, 31, 9, 30, 15, 250000),
            ],
        ),
        (["2026-01-31 25:00:00"], pl.String, ["2026-01-31 25:00:00"]),
        (["2026-01-31", "2026-01-31 09:30"], pl.String, ["2026-01-31", "2026-01-31 09:30"]),
        ([None, None], pl.String, [None, None]),
    ],
)
def test_text_typing_rules(
    values: list[str | None], expected_dtype: pl.DataType, expected_values: list[object]
) -> None:
    typed = infer_text_column(pl.Series("c", values, dtype=pl.String))

    assert typed.dtype == expected_dtype
    assert typed.to_list() == expected_values


@pytest.mark.parametrize(
    ("text", "digits"),
    [
        ("0", 0),
        ("0.000", 0),
        ("12.5", 3),
        ("-0.0120", 2),
        ("1200", 2),
        ("1.5e300", 2),
        ("+.25", 2),
        ("12345678901234567.89", 19),
    ],
)
def test_significant_digits(text: str, digits: int) -> None:
    assert significant_digits(pl.Series([text])).to_list() == [digits]


def test_csv_number_beyond_float_precision_becomes_decimal(tmp_path: Path) -> None:
    # Review case (2026-11-16): this value used to become 12345678901234568
    # without a warning.
    table = parse_csv_text(tmp_path, "amount\n12345678901234567.89\n0.5\n-3\n")

    assert types_of(table) == {"amount": "decimal"}
    assert table.frame.schema == {"amount": pl.Decimal(38, 2)}
    assert table.frame["amount"].to_list() == [
        Decimal("12345678901234567.89"),
        Decimal("0.50"),
        Decimal("-3.00"),
    ]
    assert [w.code for w in table.warnings] == ["DECIMAL_KEPT"]
    assert "'amount'" in table.warnings[0].message


@pytest.mark.parametrize(
    "values",
    [
        ["0.1", "123456789012345"],  # 15 significant digits
        ["1234567890.12345", "-0.000000000000001"],
        ["1.5e10", "2.25E-3"],
        ["1e22"],
    ],
)
def test_csv_numbers_a_float_holds_exactly_stay_float(tmp_path: Path, values: list[str]) -> None:
    table = parse_csv_text(tmp_path, "x\n" + "\n".join(values) + "\n")

    assert types_of(table) == {"x": "float"}
    assert table.frame["x"].to_list() == [float(value) for value in values]
    assert table.warnings == []


def test_csv_sixteen_significant_digits_become_decimal(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, "x\n0.1\n1234567890.123456\n")

    assert types_of(table) == {"x": "decimal"}
    assert table.frame["x"].to_list() == [Decimal("0.100000"), Decimal("1234567890.123456")]


def test_csv_decimal_scale_is_the_longest_fraction(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, "x\n1.5\n2.\n.1234567890123456789\n")

    assert table.frame.schema == {"x": pl.Decimal(38, 19)}
    assert table.frame["x"].to_list() == [
        Decimal("1.5"),
        Decimal("2"),
        Decimal(".1234567890123456789"),
    ]


def test_csv_decimal_at_38_digits(tmp_path: Path) -> None:
    widest = "1234567890123456789012345678901234567.8"  # 38 digits

    table = parse_csv_text(tmp_path, f"x\n{widest}\n0.5\n")

    assert table.frame.schema == {"x": pl.Decimal(38, 1)}
    assert table.frame["x"].to_list() == [Decimal(widest), Decimal("0.5")]


@pytest.mark.parametrize(
    "values",
    [
        # 39 digits do not fit DECIMAL(38).
        ["1234567890123456789012345678901234567.89"],
        # 20 whole digits + 19 fraction digits (scale from another value).
        ["12345678901234567890.5", "0.1234567890123456789"],
        # Exponent notation is not fixed-point text.
        ["1.2345678901234567e5", "0.5"],
    ],
)
def test_csv_number_no_type_holds_exactly_becomes_float_with_warning(
    tmp_path: Path, values: list[str]
) -> None:
    table = parse_csv_text(tmp_path, "x\n" + "\n".join(values) + "\n")

    assert types_of(table) == {"x": "float"}
    assert table.frame["x"].to_list() == [float(value) for value in values]
    assert [w.code for w in table.warnings] == ["FLOAT_PRECISION_REDUCED"]


def test_csv_number_below_the_normal_float_range_is_not_silently_rounded(
    tmp_path: Path,
) -> None:
    table = parse_csv_text(tmp_path, "x\n0.5\n1e-320\n")

    assert types_of(table) == {"x": "float"}
    assert [w.code for w in table.warnings] == ["FLOAT_PRECISION_REDUCED"]


def test_csv_large_integer_beyond_float_precision_stays_integer(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, "n\n9007199254740993\n1\n")

    assert types_of(table) == {"n": "integer"}
    assert table.frame["n"].to_list() == [9007199254740993, 1]


def test_temporal_only_typing_leaves_numbers_as_text() -> None:
    numbers = infer_text_column(pl.Series("c", ["1", "2"]), temporal_only=True)
    dates = infer_text_column(pl.Series("c", ["2026-01-01"]), temporal_only=True)

    assert numbers.dtype == pl.String
    assert dates.dtype == pl.Date


def test_type_conflict_far_into_the_file_becomes_text(tmp_path: Path) -> None:
    rows = "\n".join(str(i) for i in range(5000))
    table = parse_csv_text(tmp_path, f"n\n{rows}\nN/A\n")

    assert types_of(table) == {"n": "string"}
    assert table.row_count == 5001
    assert table.frame["n"][-1] == "N/A"


# --- CSV --------------------------------------------------------------------


def test_cp949_csv_needs_explicit_encoding(tmp_path: Path) -> None:
    path = write(tmp_path, "kr.csv", "이름,금액\n홍길동,1000\n".encode("cp949"))

    with pytest.raises(AppError) as error:
        parse_file(path, FileFormat.CSV, limits=LIMITS)
    assert error.value.code == "INVALID_FORMAT"
    assert "CP949" in error.value.message

    table = parse_file(path, FileFormat.CSV, limits=LIMITS, encoding="cp949")
    assert [c.name for c in table.columns] == ["이름", "금액"]
    assert table.frame.row(0) == ("홍길동", 1000)
    assert table.source["encoding"] == "cp949"


def test_utf8_csv_read_as_cp949_is_rejected(tmp_path: Path) -> None:
    path = write(tmp_path, "utf8.csv", "이름\n값\n")

    with pytest.raises(AppError) as error:
        parse_file(path, FileFormat.CSV, limits=LIMITS, encoding="cp949")
    assert "UTF-8" in error.value.message


def test_utf8_bom_is_removed(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, "﻿id,name\n1,a\n")

    assert [c.name for c in table.columns] == ["id", "name"]
    assert [c.original_name for c in table.columns] == ["id", "name"]


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("a,b,c", ","),
        ("a;b;c", ";"),
        ("a\tb\tc", "\t"),
        ("a|b|c", "|"),
        ('"x,y";b;c', ";"),
        ("single", ","),
        ("a,b;c", ","),
    ],
)
def test_delimiter_detection(header: str, expected: str) -> None:
    assert detect_delimiter(f"{header}\n1\n".encode()) == expected


def test_semicolon_csv_with_quoted_fields(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, 'id;note\n1;"line one\nline two; still"\n2;"say ""hi"""\n')

    assert table.source["delimiter"] == ";"
    assert table.frame["note"].to_list() == ["line one\nline two; still", 'say "hi"']


def test_empty_fields_are_null(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, "a,b\n1,\n,x\n")

    assert table.frame.to_dict(as_series=False) == {"a": [1, None], "b": [None, "x"]}
    assert [c.null_count for c in table.columns] == [1, 1]


def test_formula_like_cells_are_plain_text(tmp_path: Path) -> None:
    table = parse_csv_text(tmp_path, 'id,cell\n1,"=1+1"\n2,"=cmd|\' /C calc\'!A0"\n')

    assert types_of(table)["cell"] == "string"
    assert table.frame["cell"].to_list() == ["=1+1", "=cmd|' /C calc'!A0"]


@pytest.mark.parametrize("text", ["", "   \n\n", "a,b,c\n", "﻿"])
def test_csv_without_data_rows_is_rejected(tmp_path: Path, text: str) -> None:
    with pytest.raises(AppError) as error:
        parse_csv_text(tmp_path, text)

    assert error.value.code == "EMPTY_FILE"


@pytest.mark.parametrize(
    "text",
    ["a,b\n1,2,3\n", 'a,b\n1,"unterminated\n'],
    ids=["too-many-fields", "unterminated-quote"],
)
def test_broken_csv_reports_a_safe_message(tmp_path: Path, text: str) -> None:
    with pytest.raises(AppError) as error:
        parse_csv_text(tmp_path, text)

    assert error.value.code in {"INVALID_FORMAT", "EMPTY_FILE"}
    assert str(tmp_path) not in error.value.message
    assert "data.csv" not in error.value.message


def test_row_and_column_limits(tmp_path: Path) -> None:
    path = write(tmp_path, "data.csv", "a,b,c\n1,2,3\n4,5,6\n7,8,9\n")

    with pytest.raises(AppError) as rows:
        parse_file(path, FileFormat.CSV, limits=ParseLimits(max_rows=2, max_columns=10))
    assert (rows.value.code, rows.value.status_code) == ("RESOURCE_LIMIT", 413)

    with pytest.raises(AppError) as columns:
        parse_file(path, FileFormat.CSV, limits=ParseLimits(max_rows=10, max_columns=2))
    assert (columns.value.code, columns.value.status_code) == ("RESOURCE_LIMIT", 413)

    assert (
        parse_file(path, FileFormat.CSV, limits=ParseLimits(max_rows=3, max_columns=3)).row_count
        == 3
    )


# --- JSON / JSONL -----------------------------------------------------------


def parse_json_text(tmp_path: Path, text: str, *, lines: bool = False) -> ParsedTable:
    file_format = FileFormat.JSONL if lines else FileFormat.JSON
    return parse_file(
        write(tmp_path, f"data.{file_format.value}", text), file_format, limits=LIMITS
    )


def test_json_missing_keys_become_null(tmp_path: Path) -> None:
    table = parse_json_text(tmp_path, '[{"a": 1, "b": "x"}, {"a": 2}, {"b": "z", "c": true}]')

    assert types_of(table) == {"a": "integer", "b": "string", "c": "boolean"}
    assert table.frame.to_dict(as_series=False) == {
        "a": [1, 2, None],
        "b": ["x", None, "z"],
        "c": [None, None, True],
    }


def test_json_type_conflict_becomes_text(tmp_path: Path) -> None:
    table = parse_json_text(tmp_path, '[{"v": 1}, {"v": "x"}, {"v": 2.5}]')

    assert types_of(table) == {"v": "string"}
    assert table.frame["v"].to_list() == ["1", "x", "2.5"]


def test_json_integers_and_floats_become_float(tmp_path: Path) -> None:
    table = parse_json_text(tmp_path, '[{"v": 1}, {"v": 2.5}]')

    assert types_of(table) == {"v": "float"}


def test_json_numeric_strings_stay_text(tmp_path: Path) -> None:
    table = parse_json_text(tmp_path, '[{"zip": "04524", "n": "12"}]')

    assert types_of(table) == {"zip": "string", "n": "string"}


def test_json_all_null_column_is_text(tmp_path: Path) -> None:
    table = parse_json_text(tmp_path, '[{"a": null, "b": 1}, {"a": null, "b": 2}]')

    assert types_of(table) == {"a": "string", "b": "integer"}
    assert table.columns[0].null_count == 2


def test_json_integer_beyond_64_bits_becomes_text_with_warning(tmp_path: Path) -> None:
    table = parse_json_text(tmp_path, '[{"big": 12345678901234567890}]')

    assert types_of(table) == {"big": "string"}
    assert table.frame["big"].to_list() == ["12345678901234567890"]
    assert [w.code for w in table.warnings] == ["INTEGER_OUT_OF_RANGE"]


@pytest.mark.parametrize(
    "text",
    ['[{"a": {"k": 1}}]', '[{"a": [1, 2]}]', '[{"a": [{"k": 1}]}]'],
    ids=["object", "list", "list-of-objects"],
)
def test_nested_json_is_rejected_explicitly(tmp_path: Path, text: str) -> None:
    with pytest.raises(AppError) as error:
        parse_json_text(tmp_path, text)

    assert error.value.code == "INVALID_FORMAT"
    assert "중첩" in error.value.message


@pytest.mark.parametrize("text", ["[]", "  ", "[{}]"])
def test_json_without_rows_or_columns_is_rejected(tmp_path: Path, text: str) -> None:
    with pytest.raises(AppError) as error:
        parse_json_text(tmp_path, text)

    assert error.value.code == "EMPTY_FILE"


@pytest.mark.parametrize(
    "text",
    ['[{"a": 1}, {"a": 2}', '[{"a": 1,}]', "[1, 2, 3]", '{"a": 1} trailing', "\x00\x01"],
)
def test_broken_json_reports_a_safe_message(tmp_path: Path, text: str) -> None:
    with pytest.raises(AppError) as error:
        parse_json_text(tmp_path, text)

    assert error.value.code in {"INVALID_FORMAT", "EMPTY_FILE"}
    assert str(tmp_path) not in error.value.message


def test_jsonl_skips_blank_lines(tmp_path: Path) -> None:
    table = parse_json_text(tmp_path, '{"a": 1}\n\n{"a": 2}\n', lines=True)

    assert table.frame["a"].to_list() == [1, 2]
    assert table.source == {"format": "jsonl", "encoding": "utf-8"}


def test_jsonl_with_a_broken_line_is_rejected(tmp_path: Path) -> None:
    with pytest.raises(AppError) as error:
        parse_json_text(tmp_path, '{"a": 1}\nnot json\n', lines=True)

    assert error.value.code == "INVALID_FORMAT"


def test_non_utf8_json_is_rejected(tmp_path: Path) -> None:
    path = write(tmp_path, "data.json", '[{"이름": "값"}]'.encode("cp949"))

    with pytest.raises(AppError) as error:
        parse_file(path, FileFormat.JSON, limits=LIMITS)
    assert error.value.code == "INVALID_FORMAT"


# --- Parquet ----------------------------------------------------------------


def parse_parquet_frame(tmp_path: Path, frame: pl.DataFrame) -> ParsedTable:
    path = tmp_path / "data.parquet"
    frame.write_parquet(path)
    return parse_file(path, FileFormat.PARQUET, limits=LIMITS)


def test_parquet_types_are_canonicalized(tmp_path: Path) -> None:
    frame = pl.DataFrame(
        {
            "i8": pl.Series([1, 2], dtype=pl.Int8),
            "u32": pl.Series([1, 2], dtype=pl.UInt32),
            "f32": pl.Series([1.5, 2.5], dtype=pl.Float32),
            "cat": pl.Series(["a", "b"], dtype=pl.Categorical),
            "ns": pl.Series(
                [dt.datetime(2026, 1, 1), dt.datetime(2026, 1, 2)], dtype=pl.Datetime("ns")
            ),
            "t": pl.Series([dt.time(9, 30), dt.time(10, 0)]),
        }
    )

    table = parse_parquet_frame(tmp_path, frame)

    assert types_of(table) == {
        "i8": "integer",
        "u32": "integer",
        "f32": "float",
        "cat": "string",
        "ns": "datetime",
        "t": "time",
    }
    assert table.frame.schema == {
        "i8": pl.Int64,
        "u32": pl.Int64,
        "f32": pl.Float64,
        "cat": pl.String,
        "ns": pl.Datetime("us"),
        "t": pl.Time,
    }
    assert table.warnings == []


def test_parquet_timezone_is_converted_to_utc_with_warning(tmp_path: Path) -> None:
    seoul = pl.Series([dt.datetime(2026, 1, 1, 9, 0)]).dt.replace_time_zone("Asia/Seoul")

    table = parse_parquet_frame(tmp_path, pl.DataFrame({"at": seoul}))

    assert table.frame["at"].to_list() == [dt.datetime(2026, 1, 1, 0, 0)]
    assert table.frame.schema == {"at": pl.Datetime("us")}
    assert [w.code for w in table.warnings] == ["TIMEZONE_CONVERTED"]


def test_parquet_decimal_keeps_every_digit(tmp_path: Path) -> None:
    # Review case (2026-11-16): this value used to become 12345678901234568.
    values = ["12345678901234567.89", "1.25", "-0.01", None]
    frame = pl.DataFrame({"price": pl.Series(values).cast(pl.Decimal(20, 2))})

    table = parse_parquet_frame(tmp_path, frame)

    assert types_of(table) == {"price": "decimal"}
    assert table.frame.schema == {"price": pl.Decimal(38, 2)}
    assert table.frame["price"].to_list() == [
        Decimal("12345678901234567.89"),
        Decimal("1.25"),
        Decimal("-0.01"),
        None,
    ]
    assert table.warnings == []


def test_parquet_decimal_without_fraction_stays_decimal(tmp_path: Path) -> None:
    frame = pl.DataFrame(
        {"n": pl.Series(["123456789012345678901234567890"]).cast(pl.Decimal(30, 0))}
    )

    table = parse_parquet_frame(tmp_path, frame)

    assert table.frame.schema == {"n": pl.Decimal(38, 0)}
    assert table.frame["n"].to_list() == [Decimal("123456789012345678901234567890")]


def test_parquet_unsigned_overflow_becomes_text_with_warning(tmp_path: Path) -> None:
    frame = pl.DataFrame({"n": pl.Series([1, 2**64 - 1], dtype=pl.UInt64)})

    table = parse_parquet_frame(tmp_path, frame)

    assert table.frame["n"].to_list() == ["1", "18446744073709551615"]
    assert [w.code for w in table.warnings] == ["INTEGER_OUT_OF_RANGE"]


@pytest.mark.parametrize(
    "frame",
    [
        pl.DataFrame({"l": [[1, 2], [3]]}),
        pl.DataFrame({"s": [{"k": 1}, {"k": 2}]}),
        pl.DataFrame({"b": [b"\x00\x01", b"\x02"]}),
        pl.DataFrame({"d": pl.Series([dt.timedelta(seconds=1)])}),
    ],
    ids=["list", "struct", "binary", "duration"],
)
def test_parquet_unsupported_types_are_rejected(tmp_path: Path, frame: pl.DataFrame) -> None:
    with pytest.raises(AppError) as error:
        parse_parquet_frame(tmp_path, frame)

    assert error.value.code == "INVALID_FORMAT"
    assert "지원하지 않는 자료형" in error.value.message


def test_parquet_limits_are_checked_before_reading(tmp_path: Path) -> None:
    path = tmp_path / "data.parquet"
    pl.DataFrame({"a": range(50)}).write_parquet(path)

    with pytest.raises(AppError) as error:
        parse_file(path, FileFormat.PARQUET, limits=ParseLimits(max_rows=10, max_columns=5))
    assert error.value.code == "RESOURCE_LIMIT"


def test_empty_parquet_is_rejected(tmp_path: Path) -> None:
    with pytest.raises(AppError) as error:
        parse_parquet_frame(tmp_path, pl.DataFrame({"a": pl.Series([], dtype=pl.Int64)}))

    assert error.value.code == "EMPTY_FILE"


@pytest.mark.parametrize(
    "data",
    [b"PAR1" + b"\x00" * 64 + b"PAR1", b"PAR1" + b"\xff" * 300 + b"PAR1"],
)
def test_corrupt_parquet_reports_a_safe_message(tmp_path: Path, data: bytes) -> None:
    path = write(tmp_path, "data.parquet", data)

    with pytest.raises(AppError) as error:
        parse_file(path, FileFormat.PARQUET, limits=LIMITS)

    assert error.value.code == "INVALID_FORMAT"
    assert str(tmp_path) not in error.value.message


# --- XLSX -------------------------------------------------------------------


def write_workbook(path: Path, sheets: dict[str, list[list[Any]]]) -> Path:
    workbook = xlsxwriter.Workbook(str(path))
    for name, rows in sheets.items():
        worksheet = workbook.add_worksheet(name)
        for row_index, row in enumerate(rows):
            for column_index, value in enumerate(row):
                if value is not None:
                    worksheet.write(row_index, column_index, value)
    workbook.close()
    return path


def test_xlsx_duplicate_and_blank_headers(tmp_path: Path) -> None:
    path = write_workbook(
        tmp_path / "data.xlsx", {"Sheet1": [["a", "a", None, "Unit Price"], [1, 2, 3, 4.5]]}
    )

    table = parse_file(path, FileFormat.XLSX, limits=LIMITS)

    assert [c.name for c in table.columns] == ["a", "a_2", "column_3", "Unit_Price"]
    assert [c.original_name for c in table.columns] == ["a", "a", "", "Unit Price"]
    assert table.frame.row(0) == (1, 2, 3, 4.5)


def test_xlsx_reads_first_sheet_only_with_warning(tmp_path: Path) -> None:
    path = write_workbook(
        tmp_path / "data.xlsx",
        {"first": [["id"], [1], [2]], "second": [["other"], ["x"]], "third": [["z"], [9]]},
    )

    table = parse_file(path, FileFormat.XLSX, limits=LIMITS)

    assert [c.name for c in table.columns] == ["id"]
    assert table.row_count == 2
    assert [w.code for w in table.warnings] == ["OTHER_SHEETS_IGNORED"]
    assert "2개" in table.warnings[0].message


def test_xlsx_type_conflict_far_into_the_sheet_becomes_text(tmp_path: Path) -> None:
    rows: list[list[Any]] = [["n"]] + [[i] for i in range(1500)] + [["N/A"]]
    path = write_workbook(tmp_path / "data.xlsx", {"Sheet1": rows})

    table = parse_file(path, FileFormat.XLSX, limits=LIMITS)

    assert types_of(table) == {"n": "string"}
    assert table.row_count == 1501
    assert table.frame["n"][-1] == "N/A"
    assert table.frame["n"][0] == "0"


def test_xlsx_formulas_are_not_evaluated(tmp_path: Path) -> None:
    path = tmp_path / "data.xlsx"
    workbook = xlsxwriter.Workbook(str(path))
    worksheet = workbook.add_worksheet()
    worksheet.write(0, 0, "total")
    # The cached result (99) deliberately disagrees with the formula (=1+1).
    worksheet.write_formula(1, 0, "=1+1", None, 99)
    workbook.close()

    table = parse_file(path, FileFormat.XLSX, limits=LIMITS)

    assert table.frame["total"].to_list() == [99]


def test_xlsx_text_that_looks_numeric_stays_text(tmp_path: Path) -> None:
    path = tmp_path / "data.xlsx"
    workbook = xlsxwriter.Workbook(str(path))
    worksheet = workbook.add_worksheet()
    worksheet.write_string(0, 0, "zip")
    worksheet.write_string(1, 0, "04524")
    worksheet.write_string(2, 0, "12345")
    workbook.close()

    table = parse_file(path, FileFormat.XLSX, limits=LIMITS)

    assert types_of(table) == {"zip": "string"}
    assert table.frame["zip"].to_list() == ["04524", "12345"]


@pytest.mark.parametrize(
    "sheets",
    [{"Sheet1": []}, {"Sheet1": [["a", "b"]]}],
    ids=["blank-sheet", "header-only"],
)
def test_xlsx_without_data_rows_is_rejected(
    tmp_path: Path, sheets: dict[str, list[list[Any]]]
) -> None:
    path = write_workbook(tmp_path / "data.xlsx", sheets)

    with pytest.raises(AppError) as error:
        parse_file(path, FileFormat.XLSX, limits=LIMITS)

    assert error.value.code == "EMPTY_FILE"


def test_corrupt_xlsx_reports_a_safe_message(tmp_path: Path) -> None:
    good = write_workbook(tmp_path / "good.xlsx", {"Sheet1": [["a"], [1]]})
    path = write(tmp_path, "data.xlsx", good.read_bytes()[:200])

    with pytest.raises(AppError) as error:
        parse_file(path, FileFormat.XLSX, limits=LIMITS)

    assert error.value.code == "INVALID_FORMAT"
    assert str(tmp_path) not in error.value.message
