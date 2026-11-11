"""The committed OpenAPI snapshot is the contract the frontend is generated from."""

from __future__ import annotations

from app.openapi_export import SNAPSHOT_PATH, build_openapi, render


def test_openapi_snapshot_is_current() -> None:
    assert SNAPSHOT_PATH.is_file(), "run: uv run python -m app.openapi_export"

    committed = SNAPSHOT_PATH.read_text(encoding="utf-8")

    assert committed == render(build_openapi()), (
        "The API changed. Regenerate the contract with "
        "`uv run python -m app.openapi_export` and `npm run gen:api` in apps/web."
    )


def test_every_operation_declares_an_error_model() -> None:
    document = build_openapi()

    for path, operations in document["paths"].items():
        for method, operation in operations.items():
            responses = operation["responses"]
            assert "500" in responses, f"{method} {path}"
            schema = responses["500"]["content"]["application/json"]["schema"]
            assert schema == {"$ref": "#/components/schemas/ErrorResponse"}, f"{method} {path}"


def test_contract_exposes_no_internal_fields() -> None:
    text = render(build_openapi())

    for internal in ("physical_table", "stored_path", "__row_index"):
        assert internal not in text
