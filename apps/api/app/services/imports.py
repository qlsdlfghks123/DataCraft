"""Dataset import: upload -> parse -> DuckDB table -> published immutable version.

SQLite and DuckDB cannot share a transaction, so publication is a sequence
with compensation (ARCHITECTURE.md section 4):

1. The original file and a ``running`` job are recorded.
2. A ``pending`` dataset version reserves the table name in SQLite.
3. The table is created and loaded inside one DuckDB transaction.
4. Only then does SQLite switch the version to ``ready`` (one commit).

If anything fails, the table, the pending rows and the stored file are
removed again. A version that is not ``ready`` is never visible to readers,
and ``recovery.reconcile_unpublished`` cleans up after a crash between steps.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
import unicodedata
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import (
    AuditEvent,
    Dataset,
    DatasetVersion,
    FileAsset,
    FileFormat,
    Job,
    JobStatus,
    VersionStatus,
)
from app.db.types import new_id, new_physical_table_name
from app.schemas.common import ErrorDetail
from app.services.file_validation import validate_content
from app.services.parsing import (
    SUPPORTED_ENCODINGS,
    CsvEncoding,
    ParsedTable,
    ParseLimits,
    detect_encoding,
    parse_file,
    xlsx_sheet_index,
    xlsx_sheet_names,
)
from app.services.upload_stream import ReceivedUpload

MAX_DATASET_NAME_LENGTH = 200
#: Excel allows sheet names of at most 31 characters.
MAX_SHEET_NAME_LENGTH = 31
IMPORT_JOB_KIND = "import"
_HASH_CHUNK_ROWS = 50_000
_INTERNAL_FAILURE_MESSAGE = "데이터를 저장하는 중 문제가 발생했습니다. 다시 시도해 주세요."


# --- limits -------------------------------------------------------------------


class ImportGate:
    """At most ``limit`` imports at once; another one is refused, not queued.

    Each import holds its whole table in memory, so the cap bounds memory as
    much as time (ADR-019).
    """

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self._slots = threading.BoundedSemaphore(limit)

    @contextmanager
    def slot(self) -> Iterator[None]:
        if not self._slots.acquire(blocking=False):
            at_most = f"(동시에 최대 {self.limit}개)" if self.limit > 1 else ""
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                f"다른 파일을 불러오는 중입니다{at_most}. 끝난 뒤 다시 시도해 주세요.",
                status_code=429,
            )
        try:
            yield
        finally:
            self._slots.release()


class ImportTimedOut(Exception):
    """The import ran past its time limit."""


class ImportClock:
    """The time limit of one import, counted from when the upload has arrived.

    Reading the file is checked when it ends, typing every column and hashing
    every chunk before they start, and loading the table is interrupted when
    the time is up. Publishing (one SQLite commit) is never interrupted.
    """

    def __init__(self, seconds: float) -> None:
        self._end = time.monotonic() + seconds

    def check(self) -> None:
        if time.monotonic() >= self._end:
            raise ImportTimedOut

    def remaining(self) -> float:
        self.check()
        return max(self._end - time.monotonic(), 0.001)


def _timed_out(settings: Settings) -> AppError:
    return AppError(
        ErrorCode.RESOURCE_LIMIT,
        f"파일을 불러오는 데 {settings.import_timeout_seconds:g}초가 넘게 걸려 중단했습니다. "
        "아무것도 저장하지 않았습니다. 파일을 나누거나 필요한 열만 남겨 다시 시도해 주세요.",
        status_code=408,
    )


logger = get_logger("imports")


@dataclass(frozen=True)
class ImportOptions:
    name: str | None
    dataset_id: str | None
    encoding: CsvEncoding
    # By default an upload that repeats existing data is refused, which makes
    # retrying an import safe. The user can explicitly ask to keep a copy.
    allow_duplicate: bool = False
    # The worksheet of an XLSX file to read (by name); None reads the first.
    sheet: str | None = None


@dataclass(frozen=True)
class ImportResult:
    file: FileAsset
    dataset: Dataset
    version: DatasetVersion
    job: Job


# --- options ----------------------------------------------------------------


def _invalid_option(field: str, message: str) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        "입력값이 올바르지 않습니다.",
        status_code=422,
        details=[ErrorDetail(field=field, message=message)],
    )


def clean_dataset_name(raw: str) -> str:
    """Normalize a dataset name. Names are display text, never SQL identifiers."""
    name = unicodedata.normalize("NFC", raw).strip()
    if any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name):
        raise _invalid_option("name", "데이터셋 이름에 사용할 수 없는 문자가 있습니다.")
    if not name or len(name) > MAX_DATASET_NAME_LENGTH:
        raise _invalid_option(
            "name", f"데이터셋 이름은 1자 이상 {MAX_DATASET_NAME_LENGTH}자 이하여야 합니다."
        )
    return name


def parse_import_options(fields: dict[str, str]) -> ImportOptions:
    encoding = fields.get("encoding", "utf-8").strip().lower()
    if encoding not in SUPPORTED_ENCODINGS:
        raise _invalid_option("encoding", "문자 인코딩은 utf-8 또는 cp949만 선택할 수 있습니다.")

    dataset_id = fields.get("dataset_id")
    if dataset_id is not None:
        try:
            dataset_id = str(uuid.UUID(dataset_id.strip()))
        except ValueError as exc:
            raise _invalid_option("dataset_id", "데이터셋 ID 형식이 올바르지 않습니다.") from exc

    raw_name = fields.get("name")
    name = clean_dataset_name(raw_name) if raw_name is not None else None
    if name is not None and dataset_id is not None:
        raise _invalid_option(
            "name", "기존 데이터셋에 새 버전을 추가할 때는 이름을 지정할 수 없습니다."
        )

    duplicate = fields.get("duplicate", "reject").strip().lower()
    if duplicate not in {"reject", "allow"}:
        raise _invalid_option("duplicate", "중복 처리 방식은 reject 또는 allow여야 합니다.")
    return ImportOptions(
        name=name,
        dataset_id=dataset_id,
        encoding=encoding,
        allow_duplicate=duplicate == "allow",
        sheet=parse_sheet_option(fields),
    )


def parse_sheet_option(fields: dict[str, str]) -> str | None:
    """The worksheet asked for, or None. Excel limits sheet names to 31 characters."""
    raw = fields.get("sheet")
    if raw is None or not raw.strip():
        return None
    if len(raw) > MAX_SHEET_NAME_LENGTH:
        raise _invalid_option("sheet", "시트 이름이 너무 깁니다.")
    return raw


def validate_staged_content(settings: Settings, upload: ReceivedUpload) -> None:
    """The content checks of a stored upload (archive size, macros, signatures).

    A staged file is never opened by a parser before these checks pass.
    """
    validate_content(
        upload.staging_path,
        upload.file_format,
        max_xlsx_uncompressed_bytes=settings.max_xlsx_uncompressed_bytes,
        max_xlsx_entries=settings.max_xlsx_entries,
    )


def requested_sheet_index(
    settings: Settings, upload: ReceivedUpload, sheet: str | None
) -> int | None:
    """The 1-based worksheet an XLSX upload is read from; None for other formats.

    Only a named sheet needs the workbook's sheet list, and the workbook is
    opened only after the content checks an import makes anyway.
    """
    if upload.file_format is not FileFormat.XLSX:
        if sheet is not None:
            raise _invalid_option("sheet", "시트는 XLSX 파일에서만 고를 수 있습니다.")
        return None
    if sheet is None:
        return 1
    validate_staged_content(settings, upload)
    return xlsx_sheet_index(xlsx_sheet_names(upload.staging_path), sheet) + 1


# --- duplicates -------------------------------------------------------------


def _duplicate(message: str, dataset: Dataset, version: DatasetVersion) -> AppError:
    return AppError(
        ErrorCode.DUPLICATE_DATA,
        message,
        status_code=409,
        details=[
            ErrorDetail(field="existing_dataset_id", message=dataset.id),
            ErrorDetail(field="existing_version_id", message=version.id),
        ],
    )


def _latest_ready_version(session: Session, dataset_id: str) -> DatasetVersion | None:
    return session.execute(
        select(DatasetVersion)
        .where(
            DatasetVersion.dataset_id == dataset_id,
            DatasetVersion.status == VersionStatus.READY.value,
        )
        .order_by(DatasetVersion.version_number.desc())
        .limit(1)
    ).scalar_one_or_none()


def _same_sheet(version: DatasetVersion, sheet_index: int | None) -> bool:
    """Whether ``version`` was read from the same worksheet (always true without sheets)."""
    if sheet_index is None:
        return True
    source = (version.schema_json or {}).get("source") or {}
    return int(source.get("sheet_index", 1)) == sheet_index


def reject_duplicate_file(
    session: Session,
    options: ImportOptions,
    file_sha256: str,
    sheet_index: int | None = None,
) -> None:
    """Refuse a file whose exact bytes are already published.

    New dataset: any published version of an active dataset counts.
    New version: only the dataset's latest version counts, so restoring the
    content of an older version stays possible. For a workbook only a version
    read from the same worksheet (``sheet_index``, 1-based) counts.
    """
    if options.allow_duplicate:
        return
    if options.dataset_id is not None:
        dataset = session.get(Dataset, options.dataset_id)
        latest = _latest_ready_version(session, options.dataset_id)
        if (
            dataset is not None
            and latest is not None
            and latest.source_file is not None
            and latest.source_file.sha256 == file_sha256
            and _same_sheet(latest, sheet_index)
        ):
            raise _duplicate(
                "이 파일은 최신 버전과 같습니다. 새 버전을 만들지 않았습니다.", dataset, latest
            )
        return

    candidates = session.execute(
        select(Dataset, DatasetVersion)
        .join(DatasetVersion, DatasetVersion.dataset_id == Dataset.id)
        .join(FileAsset, FileAsset.id == DatasetVersion.source_file_id)
        .where(
            FileAsset.sha256 == file_sha256,
            DatasetVersion.status == VersionStatus.READY.value,
            Dataset.archived_at.is_(None),
        )
        .order_by(Dataset.created_at, DatasetVersion.version_number)
    ).all()
    match = next(
        (candidate for candidate in candidates if _same_sheet(candidate[1], sheet_index)), None
    )
    if match is not None:
        dataset, version = match
        raise _duplicate(
            f"같은 파일이 이미 ‘{dataset.name}’ 데이터셋(버전 {version.version_number})으로 "
            "저장되어 있습니다.",
            dataset,
            version,
        )


def _default_name(display_name: str) -> str:
    stem = display_name.rpartition(".")[0] or display_name
    cleaned = unicodedata.normalize("NFC", stem).strip()[:MAX_DATASET_NAME_LENGTH]
    return cleaned or "dataset"


def _name_in_use(session: Session, name: str) -> bool:
    return (
        session.execute(
            select(Dataset.id).where(Dataset.name == name, Dataset.archived_at.is_(None))
        ).first()
        is not None
    )


def _available_name(session: Session, base: str) -> str:
    """``base`` or ``base (2)``, ``base (3)``, ... - the first that is free."""
    candidate = base
    counter = 2
    while _name_in_use(session, candidate):
        suffix = f" ({counter})"
        candidate = f"{base[: MAX_DATASET_NAME_LENGTH - len(suffix)]}{suffix}"
        counter += 1
    return candidate


# --- upload storage ---------------------------------------------------------


def ensure_disk_space(settings: Settings, incoming_bytes: int) -> None:
    """Refuse an upload that would leave less than the configured free-space reserve."""
    if settings.storage.free_bytes() - incoming_bytes < settings.min_free_disk_bytes:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "저장 공간이 부족해 파일을 불러올 수 없습니다. 디스크 여유 공간을 확보해 주세요.",
            status_code=507,
        )


def store_upload(session: Session, settings: Settings, upload: ReceivedUpload) -> FileAsset:
    """Validate the staged file's content and move it to its permanent location.

    On any failure the staged or stored file is removed and no catalog row
    remains, so a rejected upload leaves nothing behind.
    """
    storage = settings.storage
    file_id = new_id()
    extension = upload.file_format.value
    relative_path = storage.upload_relative_path(file_id, extension)
    final_path = storage.resolve(relative_path)

    try:
        validate_staged_content(settings, upload)
        final_path.parent.mkdir(parents=True, exist_ok=False)
        upload.staging_path.replace(final_path)
    except BaseException:
        upload.staging_path.unlink(missing_ok=True)
        remove_stored_file(final_path)
        raise

    asset = FileAsset(
        id=file_id,
        display_name=upload.display_name,
        stored_path=relative_path,
        sha256=upload.sha256,
        size_bytes=upload.size_bytes,
        format=extension,
    )
    try:
        session.add(asset)
        session.add(
            AuditEvent(
                event_type="file.uploaded",
                target_id=file_id,
                metadata_json={"format": extension, "size_bytes": upload.size_bytes},
            )
        )
        session.commit()
    except BaseException:
        session.rollback()
        remove_stored_file(final_path)
        raise

    logger.info(
        "file stored",
        extra={"file_id": file_id, "format": extension, "size_bytes": upload.size_bytes},
    )
    return asset


def remove_stored_file(final_path: Path) -> None:
    final_path.unlink(missing_ok=True)
    if final_path.parent.is_dir() and not any(final_path.parent.iterdir()):
        final_path.parent.rmdir()


def discard_file_asset(session: Session, settings: Settings, file_id: str) -> None:
    """Remove an original file that no dataset version refers to."""
    asset = session.get(FileAsset, file_id)
    if asset is None:
        return
    in_use = session.execute(
        select(DatasetVersion.id).where(DatasetVersion.source_file_id == file_id)
    ).first()
    if in_use is not None:
        return
    stored_path = asset.stored_path
    session.delete(asset)
    session.commit()
    remove_stored_file(settings.storage.resolve(stored_path))


# --- content hash -----------------------------------------------------------


def content_sha256(parsed: ParsedTable, checkpoint: Callable[[], None] | None = None) -> str:
    """Digest of the normalized table: column names, types and every value.

    Two imports produce the same digest exactly when their normalized content
    is identical, regardless of the original file format. ``checkpoint`` is
    called before every chunk and may raise to stop.
    """
    digest = hashlib.sha256()
    header = [[column.name, column.type] for column in parsed.columns]
    digest.update(json.dumps(header, ensure_ascii=False).encode("utf-8"))
    for chunk in parsed.frame.iter_slices(_HASH_CHUNK_ROWS):
        if checkpoint is not None:
            checkpoint()
        # Strings are quoted, so a null (empty, unquoted) differs from "".
        digest.update(b"\x1e")
        digest.update(
            chunk.write_csv(include_header=False, null_value="", quote_style="non_numeric").encode(
                "utf-8"
            )
        )
    return digest.hexdigest()


# --- import -----------------------------------------------------------------


def _fail_job(session: Session, job_id: str, code: str, message: str) -> None:
    session.rollback()
    job = session.get(Job, job_id)
    if job is None:
        return
    job.status = JobStatus.FAILED.value
    job.error_code = code
    job.error_message = message
    session.add(
        AuditEvent(event_type="import.failed", target_id=job_id, metadata_json={"error_code": code})
    )
    session.commit()


def discard_unpublished(
    session: Session,
    store: AnalyticsStore,
    *,
    version_id: str,
    physical_table: str,
    dataset_id: str,
    dataset_created: bool,
) -> None:
    """Undo a version that was never published: its table and its pending rows."""
    session.rollback()
    try:
        store.drop_table(physical_table)
    except Exception:
        # The pending row stays, so startup reconciliation retries the drop.
        logger.error("could not drop unpublished table", extra={"table": physical_table})
        return
    version = session.get(DatasetVersion, version_id)
    if version is not None and version.status != VersionStatus.READY.value:
        session.delete(version)
        session.flush()
    if dataset_created:
        remaining = session.execute(
            select(func.count())
            .select_from(DatasetVersion)
            .where(DatasetVersion.dataset_id == dataset_id)
        ).scalar_one()
        dataset = session.get(Dataset, dataset_id)
        if dataset is not None and remaining == 0:
            session.delete(dataset)
    session.commit()


def _resolve_dataset(
    session: Session, options: ImportOptions, display_name: str
) -> tuple[Dataset, bool, int]:
    """Return ``(dataset, created, next version number)`` without committing."""
    if options.dataset_id is not None:
        dataset = session.get(Dataset, options.dataset_id)
        if dataset is None or dataset.archived_at is not None:
            raise AppError(ErrorCode.NOT_FOUND, "데이터셋을 찾을 수 없습니다.", status_code=404)
        latest = session.execute(
            select(func.max(DatasetVersion.version_number)).where(
                DatasetVersion.dataset_id == dataset.id
            )
        ).scalar_one()
        return dataset, False, (latest or 0) + 1

    if options.name is not None:
        if _name_in_use(session, options.name):
            raise AppError(
                ErrorCode.CONFLICT,
                "같은 이름의 데이터셋이 이미 있습니다. 다른 이름을 입력해 주세요.",
                status_code=409,
            )
        name = options.name
    else:
        name = _available_name(session, _default_name(display_name))
    dataset = Dataset(id=new_id(), name=name)
    session.add(dataset)
    return dataset, True, 1


def run_import(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    upload: ReceivedUpload,
) -> ImportResult:
    """Import one received upload and publish it as a new immutable dataset version."""
    try:
        options = parse_import_options(upload.fields)
        sheet_index = requested_sheet_index(settings, upload, options.sheet)
        reject_duplicate_file(session, options, upload.sha256, sheet_index)
    except BaseException:
        upload.staging_path.unlink(missing_ok=True)
        raise

    asset = store_upload(session, settings, upload)
    job = Job(id=new_id(), kind=IMPORT_JOB_KIND, status=JobStatus.RUNNING.value)
    session.add(job)
    session.commit()

    try:
        result = _import_stored_file(session, store, settings, asset, job, options)
    except (ImportTimedOut, QueryInterrupted) as exc:
        error = _timed_out(settings)
        _fail_job(session, job.id, error.code.value, error.message)
        discard_file_asset(session, settings, asset.id)
        raise error from exc
    except AppError as exc:
        _fail_job(session, job.id, exc.code.value, exc.message)
        discard_file_asset(session, settings, asset.id)
        raise
    except BaseException:
        _fail_job(session, job.id, ErrorCode.INTERNAL_ERROR.value, _INTERNAL_FAILURE_MESSAGE)
        discard_file_asset(session, settings, asset.id)
        raise
    return result


def _import_stored_file(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    asset: FileAsset,
    job: Job,
    options: ImportOptions,
) -> ImportResult:
    from app.db.models import FileFormat  # local import keeps module import order simple

    clock = ImportClock(settings.import_timeout_seconds)
    dataset, dataset_created, version_number = _resolve_dataset(
        session, options, asset.display_name
    )
    parsed = parse_file(
        settings.storage.resolve(asset.stored_path),
        FileFormat(asset.format),
        limits=ParseLimits(
            max_rows=settings.max_import_rows, max_columns=settings.max_import_columns
        ),
        encoding=options.encoding,
        sheet=options.sheet,
        checkpoint=clock.check,
    )
    digest = content_sha256(parsed, clock.check)

    if not dataset_created and not options.allow_duplicate:
        # The same data in another file (for example CSV re-saved as XLSX).
        latest = _latest_ready_version(session, dataset.id)
        if latest is not None and latest.content_sha256 == digest:
            raise _duplicate(
                "불러온 데이터가 최신 버전과 같습니다. 새 버전을 만들지 않았습니다.",
                dataset,
                latest,
            )

    # Step 2: reserve the table name with a pending (invisible) version.
    version = DatasetVersion(
        id=new_id(),
        dataset_id=dataset.id,
        version_number=version_number,
        status=VersionStatus.PENDING.value,
        physical_table=new_physical_table_name(),
        source_file_id=asset.id,
    )
    session.add(version)
    try:
        session.commit()
    except IntegrityError as exc:
        # Lost a race with another import (same name or version number).
        session.rollback()
        raise AppError(
            ErrorCode.CONFLICT,
            "같은 이름의 데이터셋이나 버전이 방금 만들어졌습니다. 다시 시도해 주세요.",
            status_code=409,
        ) from exc
    dataset_id, version_id, physical_table = dataset.id, version.id, version.physical_table

    try:
        # Step 3: load the table in one DuckDB transaction.
        row_count = store.create_table(
            physical_table,
            parsed.frame,
            [(c.name, c.type) for c in parsed.columns],
            timeout_seconds=clock.remaining(),
        )
        # Step 4: publish. One SQLite commit makes the version visible.
        version.status = VersionStatus.READY.value
        version.row_count = row_count
        version.schema_json = parsed.schema_document()
        version.content_sha256 = digest
        job.status = JobStatus.SUCCEEDED.value
        job.progress = 100
        job.result_json = {"dataset_id": dataset_id, "version_id": version_id}
        session.add(
            AuditEvent(
                event_type="dataset.version_published",
                target_id=version_id,
                metadata_json={
                    "dataset_id": dataset_id,
                    "version_number": version_number,
                    "row_count": row_count,
                    "column_count": len(parsed.columns),
                },
            )
        )
        session.commit()
    except BaseException:
        discard_unpublished(
            session,
            store,
            version_id=version_id,
            physical_table=physical_table,
            dataset_id=dataset_id,
            dataset_created=dataset_created,
        )
        raise

    logger.info(
        "dataset version published",
        extra={"version_id": version_id, "rows": row_count, "columns": len(parsed.columns)},
    )
    return ImportResult(file=asset, dataset=dataset, version=version, job=job)


# --- preview (T32) ------------------------------------------------------------

#: Rows shown in an import preview.
PREVIEW_ROWS = 20


@dataclass(frozen=True)
class ImportPreview:
    """What importing an upload would produce. Nothing of it is stored."""

    upload: ReceivedUpload
    parsed: ParsedTable
    #: The encoding the CSV text was read with (None for other formats).
    encoding: CsvEncoding | None
    #: True when no encoding was given and the server chose it.
    encoding_detected: bool
    #: The worksheets of an XLSX file, in order, and the one that was read.
    sheets: list[str]
    sheet: str | None


def preview_upload(settings: Settings, upload: ReceivedUpload) -> ImportPreview:
    """Read an upload exactly as an import would, without keeping anything.

    The staged file is removed whatever happens. Without an ``encoding``
    field a CSV is read with the first of UTF-8 and CP949 that fits; an XLSX
    file is read from its ``sheet`` (the first by default). The import time
    limit applies, and the caller holds an import slot. The file passes the
    same content checks as an import before any parser opens it.
    """
    try:
        sheet = parse_sheet_option(upload.fields)
        if sheet is not None and upload.file_format is not FileFormat.XLSX:
            raise _invalid_option("sheet", "시트는 XLSX 파일에서만 고를 수 있습니다.")
        clock = ImportClock(settings.import_timeout_seconds)
        encoding: CsvEncoding | None = None
        if upload.file_format is FileFormat.CSV:
            raw = (upload.fields.get("encoding") or "").strip().lower()
            if raw:
                if raw not in SUPPORTED_ENCODINGS:
                    raise _invalid_option(
                        "encoding", "문자 인코딩은 utf-8 또는 cp949만 선택할 수 있습니다."
                    )
                encoding = raw
        validate_staged_content(settings, upload)
        detected = upload.file_format is FileFormat.CSV and encoding is None
        if detected:
            encoding = detect_encoding(upload.staging_path.read_bytes())
            if encoding is None:
                raise AppError(
                    ErrorCode.INVALID_FORMAT,
                    "UTF-8과 CP949 어느 쪽으로도 읽을 수 없는 파일입니다. 파일을 텍스트 "
                    "편집기에서 UTF-8로 저장한 뒤 다시 시도해 주세요.",
                    status_code=400,
                )
        sheets: list[str] = []
        chosen: str | None = None
        if upload.file_format is FileFormat.XLSX:
            sheets = xlsx_sheet_names(upload.staging_path)
            chosen = sheets[xlsx_sheet_index(sheets, sheet)]
        parsed = parse_file(
            upload.staging_path,
            upload.file_format,
            limits=ParseLimits(
                max_rows=settings.max_import_rows, max_columns=settings.max_import_columns
            ),
            encoding=encoding or "utf-8",
            # The sheet as asked for, so the warnings match what the import says.
            sheet=sheet,
            checkpoint=clock.check,
        )
    except ImportTimedOut as exc:
        raise _timed_out(settings) from exc
    finally:
        upload.staging_path.unlink(missing_ok=True)
    return ImportPreview(
        upload=upload,
        parsed=parsed,
        encoding=encoding,
        encoding_detected=detected,
        sheets=sheets,
        sheet=chosen,
    )
