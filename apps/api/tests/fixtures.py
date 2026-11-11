"""Small generated file fixtures. No external or real data is used."""

from __future__ import annotations

import io
import zipfile

import polars as pl

CSV_BYTES = "id,name,amount\n1,사과,1200\n2,배,\n3,감,900\n".encode()
JSON_BYTES = b'[{"id": 1, "name": "a"}, {"id": 2, "name": "b"}]'
JSONL_BYTES = b'{"id": 1, "name": "a"}\n{"id": 2, "name": "b"}\n'
# Signature-valid but not a real Parquet file: passes sniffing, fails parsing.
PARQUET_STUB_BYTES = b"PAR1" + b"\x00" * 16 + b"PAR1"

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

_SMALL_FRAME = pl.DataFrame({"id": [1, 2], "name": ["a", "b"]})


def parquet_bytes(frame: pl.DataFrame = _SMALL_FRAME) -> bytes:
    """A real Parquet file."""
    buffer = io.BytesIO()
    frame.write_parquet(buffer)
    return buffer.getvalue()


def xlsx_bytes(frame: pl.DataFrame = _SMALL_FRAME) -> bytes:
    """A real XLSX workbook."""
    buffer = io.BytesIO()
    frame.write_excel(buffer)
    return buffer.getvalue()


def zip_bytes(entries: dict[str, bytes], *, compression: int = zipfile.ZIP_DEFLATED) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def xlsx_container_bytes(extra: dict[str, bytes] | None = None) -> bytes:
    """A ZIP with the entries every XLSX workbook has (not a parseable workbook)."""
    entries = {
        "[Content_Types].xml": b"<Types/>",
        "xl/workbook.xml": b"<workbook/>",
        "xl/worksheets/sheet1.xml": b"<worksheet/>",
    }
    entries.update(extra or {})
    return zip_bytes(entries)


def encrypted_flag_zip_bytes() -> bytes:
    """XLSX-like ZIP whose first entry has the 'encrypted' flag bit set."""
    data = bytearray(xlsx_container_bytes())
    # Set general-purpose bit 0 in every local file header and central directory entry.
    for signature, flag_offset in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        start = 0
        while (index := data.find(signature, start)) != -1:
            data[index + flag_offset] |= 0x01
            start = index + 4
    return bytes(data)
