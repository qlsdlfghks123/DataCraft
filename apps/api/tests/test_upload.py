"""Upload endpoint: accepted formats and abuse cases."""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.requests import ClientDisconnect, Request

from app.core.config import Settings
from app.db.models import AuditEvent, FileAsset
from app.main import create_app
from app.schemas.common import ErrorResponse
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN
from tests.fixtures import (
    CSV_BYTES,
    JSON_BYTES,
    JSONL_BYTES,
    PARQUET_STUB_BYTES,
    XLSX_MIME,
    encrypted_flag_zip_bytes,
    parquet_bytes,
    xlsx_bytes,
    xlsx_container_bytes,
    zip_bytes,
)

IMPORT_URL = "/api/v1/datasets/import"


def upload(
    client: TestClient,
    filename: str,
    content: bytes,
    content_type: str = "application/octet-stream",
) -> Response:
    return client.post(
        IMPORT_URL,
        files={"file": (filename, content, content_type)},
        data={"duplicate": "allow"},
    )


def stored_files(settings: Settings) -> list[Path]:
    """Every uploaded or staged file under the storage root."""
    return sorted(path for path in (settings.storage_dir / "uploads").rglob("*") if path.is_file())


def catalog_rows(app: FastAPI) -> list[FileAsset]:
    with app.state.session_factory() as session:
        return list(session.execute(select(FileAsset)).scalars())


def assert_rejected(
    response: Response, status: int, code: str, app: FastAPI, settings: Settings
) -> None:
    assert response.status_code == status, response.text
    assert ErrorResponse.model_validate(response.json()).error.code == code
    # A rejected upload leaves nothing behind: no file, no staging data, no row.
    assert stored_files(settings) == []
    assert catalog_rows(app) == []
    assert str(settings.storage_dir) not in response.text


# --- accepted uploads -------------------------------------------------------


@pytest.mark.parametrize(
    ("filename", "content", "content_type", "expected_format"),
    [
        ("sales.csv", CSV_BYTES, "text/csv", "csv"),
        ("sales.CSV", CSV_BYTES, "application/vnd.ms-excel", "csv"),
        ("매출 2026.csv", CSV_BYTES, "text/csv", "csv"),
        ("book.xlsx", xlsx_bytes(), XLSX_MIME, "xlsx"),
        ("rows.json", JSON_BYTES, "application/json", "json"),
        ("rows.json", b"\xef\xbb\xbf  \n" + JSON_BYTES, "application/json", "json"),
        ("rows.jsonl", JSONL_BYTES, "application/x-ndjson", "jsonl"),
        ("rows.ndjson", JSONL_BYTES, "application/octet-stream", "jsonl"),
        ("table.parquet", parquet_bytes(), "application/octet-stream", "parquet"),
    ],
)
def test_supported_files_are_stored(
    client: TestClient,
    app: FastAPI,
    settings: Settings,
    filename: str,
    content: bytes,
    content_type: str,
    expected_format: str,
) -> None:
    response = upload(client, filename, content, content_type)

    assert response.status_code == 201, response.text
    body = response.json()["file"]
    assert set(body) == {"id", "display_name", "format", "size_bytes", "sha256", "created_at"}
    assert body["display_name"] == filename
    assert body["format"] == expected_format
    assert body["size_bytes"] == len(content)
    assert body["sha256"] == hashlib.sha256(content).hexdigest()

    # Stored under a server-generated UUID path; the user's name is not used.
    file_id = body["id"]
    assert str(uuid.UUID(file_id)) == file_id
    expected_path = settings.storage_dir / "uploads" / file_id / f"original.{expected_format}"
    assert stored_files(settings) == [expected_path]
    assert expected_path.read_bytes() == content

    (row,) = catalog_rows(app)
    assert row.stored_path == f"uploads/{file_id}/original.{expected_format}"
    assert (row.sha256, row.size_bytes, row.format) == (
        body["sha256"],
        len(content),
        expected_format,
    )
    # The response never reveals where the file lives on disk.
    assert "uploads" not in response.text
    assert "original." not in response.text


def test_upload_writes_audit_event_without_file_names(client: TestClient, app: FastAPI) -> None:
    file_id = upload(client, "비밀 매출.csv", CSV_BYTES, "text/csv").json()["file"]["id"]

    with app.state.session_factory() as session:
        event = session.execute(
            select(AuditEvent).where(AuditEvent.event_type == "file.uploaded")
        ).scalar_one()
    assert (event.event_type, event.target_id) == ("file.uploaded", file_id)
    assert event.metadata_json == {"format": "csv", "size_bytes": len(CSV_BYTES)}


def test_identical_content_gets_independent_storage(client: TestClient, settings: Settings) -> None:
    first = upload(client, "a.csv", CSV_BYTES, "text/csv").json()["file"]
    second = upload(client, "a.csv", CSV_BYTES, "text/csv").json()["file"]

    assert first["id"] != second["id"]
    assert first["sha256"] == second["sha256"]
    assert len(stored_files(settings)) == 2


# --- file names -------------------------------------------------------------


@pytest.mark.parametrize(
    "filename",
    [
        "../evil.csv",
        "../../../../etc/passwd.csv",
        "..\\..\\evil.csv",
        "/etc/passwd.csv",
        "C:evil.csv",
        "sub/dir.csv",
        "sub\\dir.csv",
        "evil\u202excod.csv",
        " padded.csv",
        "trailing.csv ",
        ".csv",
        "..csv",
        "name?.csv",
        "a" * 252 + ".csv",
    ],
)
def test_unsafe_file_names_are_rejected(
    client: TestClient, app: FastAPI, settings: Settings, filename: str
) -> None:
    response = upload(client, filename, CSV_BYTES, "text/csv")

    assert_rejected(response, 400, "INVALID_FILENAME", app, settings)
    # Nothing may be written outside the storage root either.
    assert not (settings.storage_dir.parent / "evil.csv").exists()


def upload_with_raw_filename(client: TestClient, raw_filename: bytes) -> Response:
    """Send exact header bytes; HTTP clients normally escape these characters."""
    body = (
        b'--b0undary\r\nContent-Disposition: form-data; name="file"; filename="'
        + raw_filename
        + b'"\r\nContent-Type: text/csv\r\n\r\n'
        + CSV_BYTES
        + b"\r\n--b0undary--\r\n"
    )
    return client.post(
        IMPORT_URL,
        content=body,
        headers={"Content-Type": "multipart/form-data; boundary=b0undary"},
    )


@pytest.mark.parametrize(
    "raw_filename",
    [
        b"C:\\Windows\\evil.csv",
        b"\\\\server\\share\\evil.csv",
        b"..\\evil.csv",
        b'quo\\"te.csv',
        b"evil\x00.csv",
        b"evil\x7f.csv",
        b"evil\n.csv",
        b"evil\r\nX-Injected: 1\r\n.csv",
        b"\xff\xfe.csv",
    ],
    ids=[
        "windows-path",
        "unc-path",
        "backslash-traversal",
        "escaped-quote",
        "nul",
        "del",
        "newline",
        "header-injection",
        "invalid-utf8",
    ],
)
def test_unsafe_raw_file_name_bytes_are_rejected(
    client: TestClient, app: FastAPI, settings: Settings, raw_filename: bytes
) -> None:
    response = upload_with_raw_filename(client, raw_filename)

    assert response.status_code == 400, response.text
    code = response.json()["error"]["code"]
    assert code in {"INVALID_FILENAME", "INVALID_REQUEST"}
    assert_rejected(response, 400, code, app, settings)
    assert not (settings.storage_dir.parent / "evil.csv").exists()


def test_percent_sequences_in_names_are_never_decoded(
    client: TestClient, settings: Settings
) -> None:
    """An encoded traversal is just an odd display name; storage ignores it."""
    response = upload_with_raw_filename(client, b"a%2F..%2F..%2Fevil%00.csv")

    assert response.status_code == 201
    body = response.json()["file"]
    assert body["display_name"] == "a%2F..%2F..%2Fevil%00.csv"
    expected = settings.storage_dir / "uploads" / body["id"] / "original.csv"
    assert stored_files(settings) == [expected]


@pytest.mark.parametrize(
    "filename",
    [
        "macro.xlsm",
        "legacy.xls",
        "tool.exe",
        "sales.csv.exe",
        "script.py",
        "page.html",
        "archive.zip",
        "data.csv.gz",
        "noextension",
        "data.",
    ],
)
def test_unsupported_extensions_are_rejected(
    client: TestClient, app: FastAPI, settings: Settings, filename: str
) -> None:
    response = upload(client, filename, CSV_BYTES)

    assert response.status_code in {400, 415}
    code = "INVALID_FILENAME" if filename.endswith(".") else "INVALID_FORMAT"
    assert_rejected(response, response.status_code, code, app, settings)


@pytest.mark.parametrize(
    ("filename", "content", "content_type"),
    [
        ("sales.csv", CSV_BYTES, "image/png"),
        ("sales.csv", CSV_BYTES, "application/x-msdownload"),
        ("sales.csv", CSV_BYTES, XLSX_MIME),
        ("book.xlsx", xlsx_container_bytes(), "text/html"),
        ("rows.json", JSON_BYTES, "application/javascript"),
        ("table.parquet", PARQUET_STUB_BYTES, "text/csv"),
    ],
)
def test_mismatched_content_types_are_rejected(
    client: TestClient,
    app: FastAPI,
    settings: Settings,
    filename: str,
    content: bytes,
    content_type: str,
) -> None:
    response = upload(client, filename, content, content_type)

    assert_rejected(response, 415, "INVALID_FORMAT", app, settings)


# --- content ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("filename", "content"),
    [
        ("renamed-zip.csv", xlsx_container_bytes()),
        ("renamed-exe.csv", b"MZ\x90\x00" + b"\x00" * 64),
        ("renamed-elf.csv", b"\x7fELF" + b"\x01" * 64),
        ("renamed-pdf.csv", b"%PDF-1.7\n..."),
        ("renamed-gzip.csv", b"\x1f\x8b\x08\x00" + b"x" * 32),
        ("renamed-sqlite.csv", b"SQLite format 3\x00" + b"x" * 32),
        ("binary.csv", b"a,b\n1,\x00\x00\x02\n"),
        ("utf16.csv", "a,b\n1,2\n".encode("utf-16")),
        ("renamed-parquet.json", PARQUET_STUB_BYTES),
        ("scalar.json", b'"just a string"'),
        ("html.json", b"<html><script>alert(1)</script></html>"),
        ("array.jsonl", b"[1, 2, 3]\n"),
        ("text.parquet", CSV_BYTES),
        ("truncated.parquet", b"PAR1" + b"\x00" * 16),
        ("tiny.parquet", b"PAR1PAR1"),
        ("text.xlsx", CSV_BYTES),
        ("plain-zip.xlsx", zip_bytes({"readme.txt": b"not a workbook"})),
        ("broken-zip.xlsx", b"PK\x03\x04" + b"\x00" * 64),
        ("macro.xlsx", xlsx_container_bytes({"xl/vbaProject.bin": b"macro"})),
        ("encrypted.xlsx", encrypted_flag_zip_bytes()),
    ],
)
def test_content_that_contradicts_the_extension_is_rejected(
    client: TestClient, app: FastAPI, settings: Settings, filename: str, content: bytes
) -> None:
    response = upload(client, filename, content)

    assert_rejected(response, 400, "INVALID_FORMAT", app, settings)


def test_empty_file_is_rejected(client: TestClient, app: FastAPI, settings: Settings) -> None:
    response = upload(client, "empty.csv", b"", "text/csv")

    assert_rejected(response, 400, "EMPTY_FILE", app, settings)


# --- resource limits --------------------------------------------------------


@pytest.fixture
def small_limits(tmp_path: Path) -> Settings:
    return Settings(
        storage_dir=tmp_path / "storage",
        max_upload_bytes=1024,
        max_parquet_upload_bytes=4096,
        max_xlsx_uncompressed_bytes=64 * 1024,
        max_xlsx_entries=5,
        min_free_disk_bytes=0,
    )


@pytest.fixture
def limited(small_limits: Settings) -> Iterator[tuple[TestClient, FastAPI, Settings]]:
    app = create_app(small_limits)
    with TestClient(app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        yield client, app, small_limits


def test_file_at_the_limit_is_accepted(limited: tuple[TestClient, FastAPI, Settings]) -> None:
    client, _app, _settings = limited
    content = b"a,b\n" + b"1,2\n" * 255

    assert len(content) == 1024
    assert upload(client, "exact.csv", content, "text/csv").status_code == 201


def test_file_over_the_limit_is_rejected(limited: tuple[TestClient, FastAPI, Settings]) -> None:
    client, app, settings = limited
    content = b"a,b\n" + b"1,2\n" * 255 + b"x"

    response = upload(client, "big.csv", content, "text/csv")

    assert_rejected(response, 413, "RESOURCE_LIMIT", app, settings)


def test_limit_is_per_format(limited: tuple[TestClient, FastAPI, Settings]) -> None:
    client, app, settings = limited
    # Incompressible values keep the file between the two limits (1 KiB and 4 KiB).
    parquet = parquet_bytes(pl.DataFrame({"v": [(i * 2654435761) % 1_000_003 for i in range(400)]}))
    assert 1024 < len(parquet) < 4096

    assert upload(client, "table.parquet", parquet).status_code == 201
    too_big = b"PAR1" + b"\x00" * 5000 + b"PAR1"
    response = upload(client, "huge.parquet", too_big)
    assert response.status_code == 413
    assert len(stored_files(settings)) == 1
    assert len(catalog_rows(app)) == 1


def test_size_limit_ignores_a_lying_content_length(
    limited: tuple[TestClient, FastAPI, Settings],
) -> None:
    """The limit applies to received bytes even when no length is declared."""
    client, app, settings = limited
    boundary = "testboundary"
    head = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="file"; filename="stream.csv"\r\n'
        "Content-Type: text/csv\r\n\r\n"
    ).encode()

    def chunks() -> Iterator[bytes]:
        yield head
        for _ in range(64):
            yield b"1,2,3,4,5,6,7,8\n" * 64
        yield f"\r\n--{boundary}--\r\n".encode()

    response = client.post(
        IMPORT_URL,
        content=chunks(),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )

    assert_rejected(response, 413, "RESOURCE_LIMIT", app, settings)


def test_declared_length_beyond_every_limit_is_refused_early(
    limited: tuple[TestClient, FastAPI, Settings],
) -> None:
    client, app, settings = limited

    response = upload(client, "huge.csv", b"x" * (200 * 1024), "text/csv")

    assert_rejected(response, 413, "RESOURCE_LIMIT", app, settings)


def test_xlsx_zip_bomb_is_rejected(limited: tuple[TestClient, FastAPI, Settings]) -> None:
    client, app, settings = limited
    # ~1 MiB of zeros compresses to about 1 KiB: small upload, large expansion.
    bomb = xlsx_container_bytes({"xl/worksheets/sheet2.xml": b"\x00" * (1024 * 1024)})
    assert len(bomb) < 4096

    settings.max_upload_bytes = 4096
    response = upload(client, "bomb.xlsx", bomb, XLSX_MIME)

    assert_rejected(response, 413, "RESOURCE_LIMIT", app, settings)


def test_xlsx_with_too_many_entries_is_rejected(
    limited: tuple[TestClient, FastAPI, Settings],
) -> None:
    client, app, settings = limited
    many = xlsx_container_bytes({f"xl/media/{i}.bin": b"x" for i in range(10)})

    settings.max_upload_bytes = 16 * 1024
    response = upload(client, "many.xlsx", many, XLSX_MIME)

    assert_rejected(response, 413, "RESOURCE_LIMIT", app, settings)


def test_upload_is_refused_when_disk_reserve_would_be_used(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", min_free_disk_bytes=2**62)
    app = create_app(settings)
    with TestClient(app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        response = upload(client, "sales.csv", CSV_BYTES, "text/csv")

        assert_rejected(response, 507, "RESOURCE_LIMIT", app, settings)


# --- malformed requests -----------------------------------------------------


def multipart_body(parts: list[tuple[str, bytes]], boundary: str = "b0undary") -> bytes:
    body = b""
    for headers, data in parts:
        body += f"--{boundary}\r\n{headers}\r\n\r\n".encode() + data + b"\r\n"
    return body + f"--{boundary}--\r\n".encode()


FILE_PART = (
    'Content-Disposition: form-data; name="file"; filename="a.csv"\r\nContent-Type: text/csv'
)
MULTIPART = {"Content-Type": "multipart/form-data; boundary=b0undary"}


@pytest.mark.parametrize(
    ("body", "headers"),
    [
        (b"a,b\n1,2\n", {"Content-Type": "text/csv"}),
        (b'{"file": "x"}', {"Content-Type": "application/json"}),
        (multipart_body([(FILE_PART, CSV_BYTES)]), {"Content-Type": "multipart/form-data"}),
        (
            multipart_body([(FILE_PART, CSV_BYTES)]),
            {"Content-Type": "multipart/form-data; boundary=" + "x" * 80},
        ),
    ],
    ids=["raw-csv", "json", "missing-boundary", "oversized-boundary"],
)
def test_non_multipart_requests_are_rejected(
    client: TestClient,
    app: FastAPI,
    settings: Settings,
    body: bytes,
    headers: dict[str, str],
) -> None:
    response = client.post(IMPORT_URL, content=body, headers=headers)

    assert_rejected(response, 415, "INVALID_REQUEST", app, settings)


@pytest.mark.parametrize(
    "body",
    [
        multipart_body([]),
        multipart_body([('Content-Disposition: form-data; name="file"', CSV_BYTES)]),
        multipart_body([('Content-Disposition: form-data; name="name"', b"sales")]),
        multipart_body(
            [('Content-Disposition: form-data; name="other"; filename="a.csv"', CSV_BYTES)]
        ),
        multipart_body([(FILE_PART, CSV_BYTES), (FILE_PART, CSV_BYTES)]),
        multipart_body(
            [(FILE_PART, CSV_BYTES), ('Content-Disposition: form-data; name="x"', b"1")]
        ),
        multipart_body([(FILE_PART, CSV_BYTES)]).removesuffix(b"--b0undary--\r\n"),
        multipart_body([(FILE_PART, CSV_BYTES)])[:60],
        multipart_body([(FILE_PART + "\r\nX-Pad: " + "p" * 6000, CSV_BYTES)]),
        b"garbage that is not multipart at all",
        b"",
    ],
    ids=[
        "no-parts",
        "file-field-without-filename",
        "text-field-only",
        "wrong-field-name",
        "two-files",
        "extra-field",
        "missing-final-boundary",
        "truncated-headers",
        "oversized-part-header",
        "garbage",
        "empty-body",
    ],
)
def test_malformed_multipart_is_rejected(
    client: TestClient, app: FastAPI, settings: Settings, body: bytes
) -> None:
    response = client.post(IMPORT_URL, content=body, headers=MULTIPART)

    assert_rejected(response, 400, "INVALID_REQUEST", app, settings)


def test_upload_requires_same_origin_and_csrf_header(
    bare_client: TestClient, app: FastAPI, settings: Settings
) -> None:
    response = upload(bare_client, "sales.csv", CSV_BYTES, "text/csv")

    assert_rejected(response, 403, "FORBIDDEN_ORIGIN", app, settings)


# --- failure handling -------------------------------------------------------


def test_catalog_failure_removes_the_stored_file(
    app: FastAPI, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_commit(self: Session) -> None:
        raise RuntimeError("simulated catalog failure")

    with TestClient(
        app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS, raise_server_exceptions=False
    ) as client:
        monkeypatch.setattr(Session, "commit", fail_commit)
        response = upload(client, "sales.csv", CSV_BYTES, "text/csv")
        monkeypatch.undo()

        assert_rejected(response, 500, "INTERNAL_ERROR", app, settings)
        assert list((settings.storage_dir / "uploads").iterdir()) == [
            settings.storage_dir / "uploads" / ".staging"
        ]


def test_cancelled_upload_leaves_nothing_behind(
    app: FastAPI, settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    """Regression: a client that disconnects mid-upload must not leave a partial file."""

    async def disconnecting_stream(self: Request) -> AsyncIterator[bytes]:
        yield (
            b'--b0undary\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n'
            b"Content-Type: text/csv\r\n\r\n" + CSV_BYTES
        )
        raise ClientDisconnect

    with TestClient(
        app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS, raise_server_exceptions=False
    ) as client:
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(Request, "stream", disconnecting_stream)
            response = client.post(IMPORT_URL, content=b"ignored", headers=MULTIPART)

        assert_rejected(response, 400, "INVALID_REQUEST", app, settings)
    assert not [r for r in caplog.records if r.levelname == "ERROR"]


def test_startup_removes_interrupted_uploads(settings: Settings) -> None:
    staging = settings.storage_dir / "uploads" / ".staging"
    staging.mkdir(parents=True)
    (staging / "deadbeef.part").write_bytes(b"partial upload")

    with TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS):
        assert list(staging.iterdir()) == []
