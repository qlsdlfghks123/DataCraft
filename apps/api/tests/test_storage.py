"""Storage layout: every path stays inside the storage root."""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest

from app.core.storage import StorageLayout, StoragePathError


@pytest.fixture
def layout(tmp_path: Path) -> StorageLayout:
    layout = StorageLayout(tmp_path / "storage")
    layout.ensure()
    return layout


def test_upload_path_is_built_from_server_values_only(layout: StorageLayout) -> None:
    file_id = str(uuid.uuid4())

    relative = layout.upload_relative_path(file_id, "csv")

    assert relative == f"uploads/{file_id}/original.csv"
    assert (
        layout.resolve(relative) == (layout.root / "uploads" / file_id / "original.csv").resolve()
    )


@pytest.mark.parametrize("file_id", ["../x", "not-a-uuid", "", "a/b"])
def test_upload_path_rejects_non_uuid_ids(layout: StorageLayout, file_id: str) -> None:
    with pytest.raises(ValueError, match=r".+"):
        layout.upload_relative_path(file_id, "csv")


@pytest.mark.parametrize("extension", ["../csv", "c/sv", "", "csv.exe", "c sv"])
def test_upload_path_rejects_unsafe_extensions(layout: StorageLayout, extension: str) -> None:
    with pytest.raises(StoragePathError):
        layout.upload_relative_path(str(uuid.uuid4()), extension)


@pytest.mark.parametrize(
    "relative",
    [
        "../outside.csv",
        "uploads/../../outside.csv",
        "/etc/passwd",
        "uploads\\..\\..\\outside.csv",
        "..",
    ],
)
def test_resolve_refuses_paths_outside_the_root(layout: StorageLayout, relative: str) -> None:
    with pytest.raises(StoragePathError):
        layout.resolve(relative)


def test_resolve_refuses_symlink_escape(layout: StorageLayout, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    link = layout.uploads / "link"
    try:
        link.symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks are not permitted on this system")

    with pytest.raises(StoragePathError):
        layout.resolve("uploads/link/secret.csv")


def test_clear_staging_removes_only_staged_files(layout: StorageLayout) -> None:
    staged = layout.new_staging_path()
    staged.write_bytes(b"partial")
    kept = layout.uploads / "kept.bin"
    kept.write_bytes(b"keep")

    assert layout.clear_staging() == 1
    assert not staged.exists()
    assert kept.exists()
