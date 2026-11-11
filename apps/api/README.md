# DataCraft Studio — API

FastAPI service. One process owns all storage (SQLite metadata, embedded
DuckDB); always run with a single worker.

```powershell
uv sync                       # create .venv from uv.lock
uv run pytest                 # tests
uv run ruff check .           # lint
uv run ruff format --check .  # formatting
uv run mypy                   # type check
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1 --no-access-log
```

- Every request must pass the local request guard (`app/core/security.py`):
  allowed `Host` / `X-Forwarded-Host`, same-origin `Origin`, and for
  state-changing methods a valid `Origin` plus `X-Requested-With: datacraft-web`.
  The API never sends CORS headers.

- The SQLite catalog (`<storage>/metadata.sqlite`) is migrated to the latest
  Alembic revision automatically at startup. An existing catalog is copied to
  `<storage>/backups/` before any schema change. Every schema change needs a
  new file in `alembic/versions/`; `tests/db/test_migrations.py` fails if the
  models and migrations drift apart.
- Published dataset versions are immutable: a database trigger rejects any
  update to a `ready` row in `dataset_version`.
- Uploads (`POST /api/v1/datasets/import`, one `file` part) are streamed to
  `<storage>/uploads/.staging/` while the size limit and SHA-256 are applied
  to the bytes actually received, then content-checked and moved to
  `<storage>/uploads/<uuid>/original.<ext>`. The client file name is display
  metadata only. A rejected or interrupted upload leaves no file and no row.
- DuckDB is reached only through `AnalyticsStore` (`app/db/analytics_store.py`).
  The database is opened with external access and extension loading disabled
  and the configuration locked, so no connection can read or write files,
  attach databases or use the network. Tables are named `ds_<uuidhex>` by the
  server and carry an internal `__row_index` column that fixes row order.
- An import publishes a new immutable dataset version in four steps: store the
  file, reserve a `pending` version, load the DuckDB table in one transaction,
  then switch the version to `ready`. Any failure removes the table, the
  pending rows and the file again; startup reconciliation does the same after
  a crash. Tables it does not recognise are reported, never deleted.
- Parsing (`app/services/parsing.py`) reduces every format to one schema with
  fixed, documented rules — no statistical guessing:
  - Types: `integer`, `float`, `boolean`, `string`, `date`, `datetime`, `time`.
    Nested or binary columns are rejected, never flattened.
  - CSV values are typed only when every non-null value matches a rule;
    leading-zero numbers (`007`) and integers beyond 64 bits stay text; only
    empty fields are null. JSON/JSONL string columns get the date rules only.
  - XLSX: first sheet only, cached values (formulas are never evaluated). A
    column where the reader would drop cells (text such as `N/A` among
    numbers) is kept as text; whole-number floats become `integer` and
    all-midnight date-times become `date`.
  - Column names: non-word characters become `_`, blanks become
    `column_<n>`, leading digits get `col_`, case-insensitive duplicates get
    `_2`, `_3`, ...; the original names are kept in the schema.
  - CSV encoding is UTF-8 unless CP949 is chosen explicitly.
- Configuration comes from `DATACRAFT_*` environment variables (see the root
  `.env.example`). No API keys or cloud credentials exist.
- `/docs` and `/redoc` are disabled because they load assets from public CDNs.
  The OpenAPI document is available at `/api/v1/openapi.json`.
- Error responses always use `{"error": {code, message, request_id, details}}`
  and never include internal paths or stack traces.
