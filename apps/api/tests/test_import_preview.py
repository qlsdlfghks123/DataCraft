"""Import preview and worksheet choice (T32, ADR-023)."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
import xlsxwriter
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import func, select

from app.core.config import Settings
from app.db.models import Dataset, DatasetVersion, FileAsset, Job
from app.main import create_app
from app.services import imports, parsing
from app.services.imports import ImportGate
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN
from tests.fixtures import XLSX_MIME, xlsx_container_bytes

PREVIEW_URL = "/api/v1/datasets/import/preview"
IMPORT_URL = "/api/v1/datasets/import"


def preview(
    client: TestClient,
    content: bytes,
    filename: str = "data.csv",
    content_type: str = "text/csv",
    **fields: str,
) -> Response:
    return client.post(PREVIEW_URL, files={"file": (filename, content, content_type)}, data=fields)


def do_import(
    client: TestClient,
    content: bytes,
    filename: str = "book.xlsx",
    content_type: str = XLSX_MIME,
    **fields: str,
) -> Response:
    return client.post(IMPORT_URL, files={"file": (filename, content, content_type)}, data=fields)


def workbook_bytes(tmp_path: Path, sheets: dict[str, list[list[Any]]]) -> bytes:
    """A real workbook with the given worksheets, written by xlsxwriter."""
    path = tmp_path / f"book-{len(list(tmp_path.glob('book-*.xlsx')))}.xlsx"
    workbook = xlsxwriter.Workbook(str(path))
    for name, rows in sheets.items():
        worksheet = workbook.add_worksheet(name)
        for row_index, row in enumerate(rows):
            for column_index, value in enumerate(row):
                if value is not None:
                    worksheet.write(row_index, column_index, value)
    workbook.close()
    return path.read_bytes()


SHEETS: dict[str, list[list[Any]]] = {
    "매출": [["id", "amount"], [1, 1200], [2, 900]],
    "지점": [["store", "city"], ["A", "서울"], ["B", "부산"], ["C", "대구"]],
    "비고": [["note"], ["x"]],
}


def nothing_stored(app: FastAPI, settings: Settings) -> None:
    """A preview keeps no dataset, version, original file, job, table or staged file."""
    with app.state.session_factory() as session:
        for model in (Dataset, DatasetVersion, FileAsset, Job):
            assert session.scalar(select(func.count()).select_from(model)) == 0, model
    assert app.state.analytics_store.list_tables() == []
    uploads = settings.storage.uploads
    assert not uploads.exists() or not any(path.is_file() for path in uploads.rglob("*"))


# --- CSV encodings ----------------------------------------------------------


def test_a_utf8_csv_is_detected(client: TestClient) -> None:
    response = preview(client, "이름,금액\n홍길동,1000\n".encode())

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["encoding"], body["encoding_detected"]) == ("utf-8", True)
    assert body["rows"] == [["홍길동", 1000]]


def test_a_cp949_csv_is_detected(client: TestClient) -> None:
    response = preview(client, "이름,금액\n홍길동,1000\n".encode("cp949"))

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["encoding"], body["encoding_detected"]) == ("cp949", True)
    assert [c["name"] for c in body["columns"]] == ["이름", "금액"]
    assert body["rows"] == [["홍길동", 1000]]


def test_plain_ascii_reads_as_utf8(client: TestClient) -> None:
    body = preview(client, b"a,b\n1,2\n").json()

    assert (body["encoding"], body["encoding_detected"]) == ("utf-8", True)


def test_a_file_neither_encoding_reads_is_refused(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    response = preview(client, b"a,b\n1,\x80\xff\n")

    assert response.status_code == 400, response.text
    error = response.json()["error"]
    assert error["code"] == "INVALID_FORMAT"
    assert "UTF-8" in error["message"]
    nothing_stored(app, settings)


def test_a_given_encoding_is_used_as_is(client: TestClient) -> None:
    content = "이름\n홍길동\n".encode("cp949")

    chosen = preview(client, content, encoding="cp949")
    wrong = preview(client, content, encoding="utf-8")

    assert chosen.status_code == 200, chosen.text
    assert (chosen.json()["encoding"], chosen.json()["encoding_detected"]) == ("cp949", False)
    assert wrong.status_code == 400, wrong.text
    assert wrong.json()["error"]["code"] == "INVALID_FORMAT"


def test_an_unknown_encoding_is_rejected(client: TestClient) -> None:
    response = preview(client, b"a\n1\n", encoding="latin-1")

    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"][0]["field"] == "encoding"


# --- what the preview shows -------------------------------------------------


def test_the_preview_shows_columns_types_warnings_and_twenty_rows(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    lines = ["id,Unit Price,memo, "] + [
        f"{i},{i * 1.5},{'' if i % 10 == 0 else 'm' + str(i)}," for i in range(1, 31)
    ]
    response = preview(client, ("\n".join(lines) + "\n").encode(), "sales.csv")

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["file_name"], body["format"]) == ("sales.csv", "csv")
    assert body["size_bytes"] > 0
    assert (body["row_count"], body["column_count"]) == (30, 4)
    assert [
        (c["original_name"], c["name"], c["type"], c["null_count"]) for c in body["columns"]
    ] == [
        ("id", "id", "integer", 0),
        ("Unit Price", "Unit_Price", "float", 0),
        ("memo", "memo", "string", 3),
        (" ", "column_4", "string", 30),
    ]
    assert len(body["rows"]) == 20
    assert body["rows"][0] == [1, 1.5, "m1", None]
    assert body["rows"][9] == [10, 15.0, None, None]
    assert (body["sheets"], body["sheet"]) == ([], None)
    assert [w["code"] for w in body["warnings"]] == ["COLUMNS_RENAMED"]
    nothing_stored(app, settings)


def test_the_preview_keeps_nothing(client: TestClient, app: FastAPI, settings: Settings) -> None:
    assert preview(client, b"a,b\n1,2\n").status_code == 200

    nothing_stored(app, settings)
    staging = settings.storage.staging
    assert not staging.exists() or not any(path.is_file() for path in staging.rglob("*"))


def test_a_failed_preview_keeps_nothing(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    response = preview(client, b"a,b\n")

    assert response.status_code == 400, response.text
    nothing_stored(app, settings)


def test_the_preview_needs_same_origin(bare_client: TestClient) -> None:
    response = bare_client.post(PREVIEW_URL, files={"file": ("a.csv", b"a\n1\n", "text/csv")})

    assert response.status_code == 403, response.text


def boot(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS)


def test_a_preview_during_an_import_is_refused(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage")

    with boot(settings) as client:
        app = client.app
        assert isinstance(app, FastAPI)
        gate: ImportGate = app.state.import_gate
        with gate.slot():
            refused = preview(client, b"a\n1\n")
        allowed = preview(client, b"a\n1\n")

        assert refused.status_code == 429, refused.text
        assert allowed.status_code == 200, allowed.text
        nothing_stored(app, settings)


def slow(seconds: float, real: Callable[..., Any]) -> Callable[..., Any]:
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        time.sleep(seconds)
        return real(*args, **kwargs)

    return wrapper


def test_a_preview_past_the_import_time_limit_stops(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", import_timeout_seconds=0.3)
    # The file is read slowly; typing its columns checks the time.
    monkeypatch.setattr(imports, "parse_file", slow(0.5, parsing.parse_file))

    with boot(settings) as client:
        app = client.app
        assert isinstance(app, FastAPI)
        response = preview(client, b"a,b\n1,2\n")

        assert response.status_code == 408, response.text
        assert response.json()["error"]["code"] == "RESOURCE_LIMIT"
        nothing_stored(app, settings)


# --- content checks before any parser -----------------------------------------


@pytest.fixture
def small_archives(tmp_path: Path) -> Iterator[tuple[TestClient, FastAPI, Settings]]:
    settings = Settings(
        storage_dir=tmp_path / "storage",
        max_upload_bytes=16 * 1024,
        max_xlsx_uncompressed_bytes=64 * 1024,
        max_xlsx_entries=5,
        min_free_disk_bytes=0,
    )
    with boot(settings) as client:
        app = client.app
        assert isinstance(app, FastAPI)
        yield client, app, settings


# ~1 MiB of zeros compresses to about 1 KiB: small upload, large expansion.
ZIP_BOMB = xlsx_container_bytes({"xl/worksheets/sheet2.xml": b"\x00" * (1024 * 1024)})
MANY_ENTRIES = xlsx_container_bytes({f"xl/media/{i}.bin": b"x" for i in range(10)})
MACRO = xlsx_container_bytes({"xl/vbaProject.bin": b"macro"})


@pytest.mark.parametrize(
    ("url", "content", "status", "code"),
    [
        (PREVIEW_URL, ZIP_BOMB, 413, "RESOURCE_LIMIT"),
        (PREVIEW_URL, MANY_ENTRIES, 413, "RESOURCE_LIMIT"),
        (PREVIEW_URL, MACRO, 400, "INVALID_FORMAT"),
        # Naming a sheet makes the import list the sheets before storing the file.
        (IMPORT_URL, ZIP_BOMB, 413, "RESOURCE_LIMIT"),
        (IMPORT_URL, MANY_ENTRIES, 413, "RESOURCE_LIMIT"),
        (IMPORT_URL, MACRO, 400, "INVALID_FORMAT"),
    ],
)
def test_a_workbook_is_checked_before_its_sheets_are_read(
    small_archives: tuple[TestClient, FastAPI, Settings],
    monkeypatch: pytest.MonkeyPatch,
    url: str,
    content: bytes,
    status: int,
    code: str,
) -> None:
    client, app, settings = small_archives
    opened: list[Path] = []

    def never(path: Path) -> list[str]:
        opened.append(path)
        raise AssertionError("the workbook was opened before its content was checked")

    monkeypatch.setattr(imports, "xlsx_sheet_names", never)
    response = client.post(
        url,
        files={"file": ("book.xlsx", content, XLSX_MIME)},
        data={"sheet": "Sheet1", "duplicate": "allow"},
    )

    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert opened == []
    nothing_stored(app, settings)


@pytest.mark.parametrize(
    ("filename", "content"),
    [
        ("binary.csv", b"a,b\n1,\x00\x00\n"),
        ("data.json", b'{"a": 1}'),
        ("data.parquet", b"not parquet at all"),
    ],
)
def test_other_formats_are_checked_before_they_are_read(
    client: TestClient, app: FastAPI, settings: Settings, filename: str, content: bytes
) -> None:
    response = preview(client, content, filename, "application/octet-stream")

    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "INVALID_FORMAT"
    nothing_stored(app, settings)


# --- worksheets ---------------------------------------------------------------


def test_a_workbook_lists_its_sheets_and_reads_the_first(
    client: TestClient, tmp_path: Path
) -> None:
    response = preview(client, workbook_bytes(tmp_path, SHEETS), "book.xlsx", XLSX_MIME)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["sheets"] == ["매출", "지점", "비고"]
    assert body["sheet"] == "매출"
    assert (body["encoding"], body["encoding_detected"]) == (None, False)
    assert [c["name"] for c in body["columns"]] == ["id", "amount"]
    assert body["rows"] == [[1, 1200], [2, 900]]
    assert [w["code"] for w in body["warnings"]] == ["OTHER_SHEETS_IGNORED"]
    assert body["warnings"][0]["message"].startswith("첫 번째 시트만 불러왔습니다.")


def test_a_chosen_sheet_is_read(client: TestClient, tmp_path: Path) -> None:
    response = preview(
        client, workbook_bytes(tmp_path, SHEETS), "book.xlsx", XLSX_MIME, sheet="지점"
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["sheet"] == "지점"
    assert [c["name"] for c in body["columns"]] == ["store", "city"]
    assert body["row_count"] == 3
    assert body["warnings"][0]["message"] == (
        "‘지점’ 시트를 불러왔습니다. 나머지 시트 2개는 제외했습니다."
    )


def test_an_unknown_sheet_is_refused(
    client: TestClient, app: FastAPI, settings: Settings, tmp_path: Path
) -> None:
    response = preview(
        client, workbook_bytes(tmp_path, SHEETS), "book.xlsx", XLSX_MIME, sheet="없음"
    )

    assert response.status_code == 400, response.text
    assert "‘없음’ 시트가 파일에 없습니다" in response.json()["error"]["message"]
    nothing_stored(app, settings)


@pytest.mark.parametrize("url", [PREVIEW_URL, IMPORT_URL])
def test_a_sheet_for_a_csv_file_is_rejected(
    client: TestClient, app: FastAPI, settings: Settings, url: str
) -> None:
    response = client.post(
        url, files={"file": ("a.csv", b"a\n1\n", "text/csv")}, data={"sheet": "Sheet1"}
    )

    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"][0]["field"] == "sheet"
    nothing_stored(app, settings)


@pytest.mark.parametrize("url", [PREVIEW_URL, IMPORT_URL])
def test_a_sheet_name_over_31_characters_is_rejected(
    client: TestClient, tmp_path: Path, url: str
) -> None:
    response = client.post(
        url,
        files={"file": ("book.xlsx", workbook_bytes(tmp_path, SHEETS), XLSX_MIME)},
        data={"sheet": "가" * 32},
    )

    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"][0]["field"] == "sheet"


def test_a_blank_sheet_field_means_the_first_sheet(client: TestClient, tmp_path: Path) -> None:
    body = preview(
        client, workbook_bytes(tmp_path, SHEETS), "book.xlsx", XLSX_MIME, sheet="  "
    ).json()

    assert body["sheet"] == "매출"


# --- importing a chosen sheet -----------------------------------------------------


def test_an_import_reads_the_chosen_sheet(client: TestClient, tmp_path: Path) -> None:
    response = do_import(client, workbook_bytes(tmp_path, SHEETS), sheet="지점")

    assert response.status_code == 201, response.text
    version = response.json()["version"]
    assert [c["name"] for c in version["columns"]] == ["store", "city"]
    assert version["row_count"] == 3
    assert version["source"] == {"format": "xlsx", "sheet_index": 2, "sheet_name": "지점"}


def test_an_import_without_a_sheet_reads_the_first(client: TestClient, tmp_path: Path) -> None:
    version = do_import(client, workbook_bytes(tmp_path, SHEETS)).json()["version"]

    assert version["source"] == {"format": "xlsx", "sheet_index": 1, "sheet_name": "매출"}


def test_an_import_of_an_unknown_sheet_keeps_nothing(
    client: TestClient, app: FastAPI, settings: Settings, tmp_path: Path
) -> None:
    response = do_import(client, workbook_bytes(tmp_path, SHEETS), sheet="없음")

    assert response.status_code == 400, response.text
    nothing_stored(app, settings)


def test_another_sheet_of_the_same_file_is_not_a_duplicate(
    client: TestClient, tmp_path: Path
) -> None:
    content = workbook_bytes(tmp_path, SHEETS)

    first = do_import(client, content)
    second = do_import(client, content, sheet="지점")
    third = do_import(client, content, sheet="비고")

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert third.status_code == 201, third.text


def test_the_same_sheet_of_the_same_file_is_a_duplicate(client: TestClient, tmp_path: Path) -> None:
    content = workbook_bytes(tmp_path, SHEETS)
    first = do_import(client, content, sheet="지점").json()

    again = do_import(client, content, sheet="지점")
    default_first = do_import(client, content)

    assert again.status_code == 409, again.text
    error = again.json()["error"]
    assert error["code"] == "DUPLICATE_DATA"
    assert {d["field"]: d["message"] for d in error["details"]} == {
        "existing_dataset_id": first["dataset"]["id"],
        "existing_version_id": first["version"]["id"],
    }
    # The first sheet of the same file has not been imported yet.
    assert default_first.status_code == 201, default_first.text
    # Naming the first sheet is the same as leaving it out.
    named_first = do_import(client, content, sheet="매출")
    assert named_first.status_code == 409, named_first.text


def test_a_new_version_from_another_sheet_is_not_a_duplicate(
    client: TestClient, tmp_path: Path
) -> None:
    content = workbook_bytes(tmp_path, SHEETS)
    dataset_id = do_import(client, content).json()["dataset"]["id"]

    same = do_import(client, content, dataset_id=dataset_id)
    other = do_import(client, content, dataset_id=dataset_id, sheet="지점")

    assert same.status_code == 409, same.text
    assert other.status_code == 201, other.text
    assert other.json()["version"]["version_number"] == 2


@pytest.mark.parametrize(
    ("source", "sheet_index", "same"),
    [
        # Versions imported before T32 recorded {"format": "xlsx", "sheet_index": 1}.
        ({"format": "xlsx", "sheet_index": 1}, 1, True),
        ({"format": "xlsx", "sheet_index": 1}, 2, False),
        # A version with no sheet recorded counts as the first sheet.
        ({"format": "xlsx"}, 1, True),
        ({"format": "xlsx"}, 3, False),
        ({"format": "xlsx", "sheet_index": 2, "sheet_name": "지점"}, 2, True),
        # Files without sheets always match.
        ({"format": "csv"}, None, True),
    ],
)
def test_which_recorded_versions_count_as_the_same_sheet(
    source: dict[str, Any], sheet_index: int | None, same: bool
) -> None:
    version = DatasetVersion(schema_json={"columns": [], "source": source, "warnings": []})

    assert imports._same_sheet(version, sheet_index) is same
