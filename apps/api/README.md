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
- Configuration comes from `DATACRAFT_*` environment variables (see the root
  `.env.example`). No API keys or cloud credentials exist.
- `/docs` and `/redoc` are disabled because they load assets from public CDNs.
  The OpenAPI document is available at `/api/v1/openapi.json`.
- Error responses always use `{"error": {code, message, request_id, details}}`
  and never include internal paths or stack traces.
