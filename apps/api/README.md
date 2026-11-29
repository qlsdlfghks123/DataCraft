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
- Imports are idempotent by default: a file whose bytes are already published
  (or, for a new version, whose normalized content equals the latest version)
  is refused with `DUPLICATE_DATA`. Sending `duplicate=allow` keeps a copy.
- Imports are bounded (ADR-019): after the upload has arrived, reading,
  typing, hashing and loading must finish within
  `DATACRAFT_IMPORT_TIMEOUT_SECONDS` (default 240, below the web proxy's 300);
  otherwise `408 RESOURCE_LIMIT` and nothing is kept. The file read itself is
  checked when it ends; the DuckDB load is interrupted. At most
  `DATACRAFT_IMPORT_MAX_CONCURRENT` imports (default 1) run at once; another
  is refused with `429` before its body is read.
- Every import has a `job` row. At startup any job still `queued` or `running`
  becomes `interrupted`, so nothing stays running forever. `GET /api/v1/jobs`
  lists jobs; errors carry a stable code and a user-safe message only.
- `GET /api/v1/health` reports `consistency`: whether every published version
  had its DuckDB table at startup. A mismatch is reported, never auto-repaired.
- Transformations are a closed set of typed nodes (`app/domain/pipeline.py`,
  `app/domain/nodes.py`): `source`, `select`, `rename`, `filter`,
  `fill_null`, `drop_null`, `drop_duplicates`, `sort`, `group_by`, `join`,
  `cast`, `clean_text`, `parse_date`, `compute`, `union`, `check`, `pivot`, `window`, `output`. There is no expression language,
  `eval` or plugin mechanism. Each node first infers and checks its output
  schema, then builds a Polars LazyFrame from validated names and literals.
  - Literals are never converted between kinds (`"5"` is not `5`, `true` is
    not `1`); dates and times are ISO 8601 text.
  - Comparisons with a null value follow the graph setting
    `on_null_comparison`: `exclude` (default, as in SQL) or `include`.
  - `drop_duplicates` keeps the first occurrence; `group_by` returns groups in
    order of first occurrence. The sum of a group without values is null, and
    an integer sum that overflows 64 bits (or a decimal sum beyond 38 digits)
    is an error, not a wrapped number. Decimal literals are fixed-point text
    (`"12345678901234567.89"`), so JSON never rounds them.
  - `rename` applies all its renames at once (two columns may swap names) and
    refuses a result with two equal names, also when only the case differs.
    `sort` is stable, puts empty values first or last for every key as
    chosen, and treats a float NaN as a value above every number.
    `drop_null` removes a row when any checked column is empty (NaN is a
    value, not an empty cell).
  - `join` has two inputs (`left`, `right`) and the same result shape for
    `inner`, `left`, `right` and `full`: every left column, then the right
    columns that are not keys (a clashing name gets `right_suffix`). For
    `right` and `full` the key columns also take the right side's value where
    no left row matched. Key types are never converted and an empty key never
    matches. Rows keep the left input's order (`right`: the right input's);
    `full` appends the unmatched right rows.
- A pipeline is a named graph saved as immutable revisions
  (`app/services/transformations.py`). Running a revision compiles the graph
  (`app/domain/graph.py`: ports, cycles, topological order, schema inference),
  reads only published dataset versions, and publishes the result as a new
  immutable version with the same pending -> load -> ready sequence as an
  import. The run records the revision and the exact input versions.
  - Runs are executed by one background thread, one at a time
    (`app/workers/jobs.py`; see `docs/decisions/ADR-008-pipeline-run-execution.md`).
    `POST /pipelines/{id}/run` validates the graph, queues the run and
    answers 202; `GET /pipeline-runs/{id}` reports `status`
    (`queued`, `running`, `succeeded`, `failed`, `cancelled`, `interrupted`),
    `progress`, `warnings` and the error. A pipeline has at most one
    unfinished run (409 otherwise).
  - `POST /pipeline-runs/{id}/cancel` ends a queued run at once and stops a
    running one, including a Polars query in mid-flight. A cancellation that
    arrives after the result started being stored has no effect. A cancelled
    run publishes nothing.
  - Nothing is retried automatically: the engine is deterministic, so the
    same revision on the same inputs fails the same way.
    `POST /pipeline-runs/{id}/retry` queues a new run of the same revision
    for a `failed`, `interrupted` or `cancelled` run (`retry_of` links them).
  - `GET /pipelines/{id}/runs` lists one pipeline's runs; `GET /pipeline-runs`
    lists the newest runs of every pipeline that is not archived, each with
    its pipeline's name (the home screen's "최근 실행").
  - Limits: a run longer than `DATACRAFT_PIPELINE_TIMEOUT_SECONDS` is stopped
    (`RESOURCE_LIMIT`). The exact row count of a join is computed before the
    join is built; above `DATACRAFT_PIPELINE_MAX_JOIN_ROWS` the run fails,
    and a join that returns more rows than either input succeeds with a
    warning that names the node.
  - On shutdown unfinished runs are recorded as `interrupted`; after a crash
    startup does the same and removes any unpublished version and table.
  - The output goes to the active dataset with the output node's name (next
    version) or creates it. A result equal to that dataset's latest version is
    not stored again; the run points at the existing version.
  - An invalid graph is rejected before any data is read; a failed run
    publishes nothing. Unfinished runs become `interrupted` at startup.
  - A saved graph may be an unfinished draft (nothing chosen yet, node
    positions for the editor). Completeness is a validation rule, not a
    storage rule: `POST /pipelines/{id}/validate` lists every issue, the
    execution order and the output columns of each node it could type; a
    draft can never be run.
  - Validation rules (`app/domain/graph.py`), all checked before any data is
    read:
    - Ports: every input port takes exactly one connection, a source has
      none, the single output node feeds nothing and every other node feeds
      at least one node (a result may fan out).
    - Cycles are looked for in every connection of the document, also one a
      port rule already refused, and reported as `PIPELINE_CYCLE` with the
      path (`a → b → a`), once per group of nodes that reach one another.
    - Parameters and types are checked node by node in execution order. A
      problem is reported once, at the node that has it; nodes after it (and
      nodes on or after a cycle) are left untyped rather than blamed.
    - `tests/test_graph.py` states these rules as properties (Hypothesis,
      derandomized): any cycle is rejected, the execution order satisfies
      every connection, and every node of a valid graph produces exactly the
      schema inferred for it.
- SQL Studio never executes the text a user types
  (`app/services/sql_guard.py`, `docs/decisions/ADR-009-sql-sandbox.md`).
  The endpoints are described below (`app/api/v1/sql.py`,
  `docs/decisions/ADR-010-sql-studio-api.md`).
  - `approve` parses the query with sqlglot, checks the whole tree against
    allowlists (node types, the arguments each type may carry, a closed list
    of functions and cast types), binds every table, and returns SQL
    generated from the checked tree. Anything not on a list is refused,
    including whatever a future sqlglot version adds.
  - Tables are written as dataset names (`FROM orders`, `FROM "주문 상세"`).
    Each is replaced by a subquery over the latest published version that
    selects only its visible columns, so `ds_<uuidhex>` names and the row
    index never appear. Qualified names, physical names, strings and
    functions in place of a table are refused. CTE names are replaced by
    generated ones so a scoping mistake cannot reach a system table.
  - Below the gate, independently: the generated text must be exactly one
    SELECT for DuckDB's own parser; `AnalyticsStore.run_approved_select` runs
    it in a read-only transaction that is always rolled back; the instance
    has external access, extension loading and Python replacement scans
    disabled and its configuration locked.
  - Limits: rows (`DATACRAFT_SQL_DEFAULT_ROWS` / `_MAX_ROWS`; the outermost
    `LIMIT` is capped and a cut-off result says so), time
    (`DATACRAFT_SQL_TIMEOUT_SECONDS`), memory (`DATACRAFT_SQL_MEMORY_LIMIT_MB`,
    instance-wide), temporary disk (`DATACRAFT_ANALYTICS_MAX_TEMP_MB`) and
    concurrent queries (`DATACRAFT_SQL_MAX_CONCURRENT`). A running query can
    be cancelled by its id; a cancellation that arrives before the statement
    has started is not lost.
  - Query text and values are never logged - only row counts and timing.
  - `tests/sql_corpus.py` lists the SQL that must be refused. Add a case there
    whenever the allowlists change.
  - Endpoints: `GET /sql/tables` lists the dataset names a query may use
    with their columns (always the latest published version; never a
    physical name). `POST /sql/validate` answers 200 with `valid`, the
    reason code and the row limit, and runs nothing. `POST /sql/query` runs
    the query inside the request and returns the rows (`truncated` says the
    result was cut at `row_limit`). The request carries a `query_id` (a UUID
    chosen by the client); `POST /sql/queries/{query_id}/cancel` stops that
    query from a second request, and the first one ends with `CANCELLED`.
    `sql` is limited to 20,000 characters by the request model.
  - There is no saved-query or query-history table (ADR-010).
- A chart (`app/domain/charts.py`, `app/services/charts.py`,
  `docs/decisions/ADR-011-charts.md`) is a name, one published dataset version
  and a typed configuration: `bar`, `line`, `scatter` or `histogram`. A
  configuration names columns and picks from closed lists (aggregate `count` /
  `sum` / `mean` / `min` / `max`, time unit `year` / `month` / `day`, sort
  order); it has no expression, filter or SQL field.
  - Data is computed by `AnalyticsStore.aggregate_groups`, `sample_points`
    and `histogram`, which build their own statements from checked, quoted
    column names and run them like an approved query: read-only, row-capped
    and stopped after `DATACRAFT_SQL_TIMEOUT_SECONDS`.
  - What comes back is always bounded and says what is missing: a bar chart
    returns at most `limit` groups after sorting (`total_groups`,
    `truncated`); a line leaves out rows without an x value
    (`excluded_rows`); a scatter plot thins the valid rows to every n-th
    one, deterministically (`sampled`); a histogram counts finite values in
    equal-width bins, the largest value in the last bin.
  - A configuration is checked against the columns of its dataset version
    when it is saved, previewed and drawn (`VALIDATION_ERROR` with the
    field). A chart stays on the version it was saved with; `PUT` moves it,
    and the foreign key keeps that version in the catalog.
  - Endpoints: `GET/POST /charts`, `GET/PUT/DELETE /charts/{id}`,
    `POST /charts/preview`, `GET /charts/{id}/data`.
- A dashboard (`app/services/dashboards.py`,
  `docs/decisions/ADR-012-dashboards-and-references.md`) is a name plus
  widgets: saved charts placed on a 12-column grid (`x`, `y`, `w`, `h` in
  grid units; width 2-12, height 2-12, at most 24 widgets). A saved layout
  has no overlapping widgets; `PUT /dashboards/{id}` replaces the whole
  layout or changes nothing. Widgets are rows of `dashboard_widget`, so the
  foreign key itself keeps a chart that a dashboard shows.
- Nothing in use can be removed from under what uses it:
  - `DELETE /charts/{id}` is refused (409, dashboards named in `details`)
    while a dashboard shows the chart. Deleting a dashboard keeps its charts.
  - `POST /datasets/{id}/archive` takes a dataset out of use without
    deleting anything: it disappears from lists, SQL, charts and pipeline
    sources and frees its name, while its versions, tables and files stay in
    storage. It is refused (409 with the list) while a chart reads any of
    its versions, a pipeline's current revision has a source on one, or a
    queued or running run reads one. Finished runs and old revisions are
    history and do not count.
  - `POST /pipelines/{id}/archive` is refused while a run of the pipeline is
    unfinished; revisions, runs and produced datasets are kept.
  - Archived items come back with `POST /datasets/{id}/unarchive` and
    `POST /pipelines/{id}/unarchive` (see History below).
- A data quality report (`app/domain/quality.py`, `app/services/quality.py`,
  `docs/decisions/ADR-013-data-quality-reports.md`) checks one published
  version against closed rules: outlier method (`iqr` with multiplier k, or
  `zscore` with threshold z), the share of empty values that is a warning, and
  the share of a text column's values that must follow one type. Every row is
  measured; there is no sampling.
  - Definitions: empty = NULL (blank text and NaN / infinity are counted
    apart); a duplicate row equals an earlier row in every column, empty
    values equal to each other - exactly what `drop_duplicates` without a
    subset removes; quartiles interpolate linearly at (n - 1) * p (type 7,
    DuckDB `quantile_cont`); the standard deviation is the population one;
    outliers are not judged on fewer than 4 finite values or a single value.
    A text column is "mixed" when most of its values follow one of the
    importer's typing patterns (`app/domain/text_types.py`, shared with the
    parser) but not all.
  - Findings are `warning` or `info`, never errors; an outlier is always
    `info`. Messages are Korean sentences built from the numbers.
  - Reports are stored in `quality_report` (one per version and rules key);
    the same request returns the stored report without measuring again.
  - Limits: one report at a time (429 otherwise), one time budget for all its
    statements (`DATACRAFT_QUALITY_TIMEOUT_SECONDS`, 408) and the analytics
    memory limit (413). A stopped report stores nothing. Wide tables are
    measured in batches of columns; numeric batches shrink with the row count
    because quartiles hold every value in memory.
  - Endpoints: `POST /quality-reports`, `GET /quality-reports?dataset_version_id=`,
    `GET /quality-reports/{id}`.
- Exports (`app/services/exports.py`, `app/domain/exports.py`,
  `docs/decisions/ADR-014-exports.md`) write a published version to CSV or
  Parquet. `AnalyticsStore.read_batches` reads the table in row order as
  Arrow batches inside a read-only transaction (DuckDB itself still has no
  file access); the file is written to `<storage>/exports/.staging/` and only
  a complete file is moved to `<storage>/exports/<uuid>.<ext>` and recorded in
  `export_file`. The download name (`<dataset>_v<n>.<ext>`, unsafe
  characters replaced) is display metadata; requests never carry a path.
  - CSV: UTF-8 with BOM, header row, empty field = null, `""` = empty text,
    dates `YYYY-MM-DD`, date-times `YYYY-MM-DD HH:MM:SS[.f]`. Text cells that
    start with `=`, `+`, `-`, `@`, tab, CR or a full-width `＝＋－＠` get a
    leading apostrophe (`guarded_cells` counts them); typed columns are never
    changed. Parquet keeps every value and type as stored.
  - The same version and format is written once and returned again
    (`reused`); a file removed outside the app is written again.
  - Limits: `DATACRAFT_EXPORT_TIMEOUT_SECONDS` (408),
    `DATACRAFT_MAX_EXPORT_BYTES` (413), the free-disk reserve (507), the
    analytics memory limit (413). A stopped export leaves no file and no row;
    half-written files are removed at startup.
  - Endpoints: `POST /datasets/{id}/versions/{version_id}/export`,
    `GET /exports?dataset_version_id=`, `GET /exports/{id}` (attachment,
    `nosniff`, `no-store`).
- History (`app/services/history.py`,
  `docs/decisions/ADR-015-history-and-backup.md`):
  - `GET /datasets/{id}/versions/{version_id}/provenance` reads what the
    catalog already records: the uploaded file of an import, or the
    pipeline, revision, run and exact input versions of a pipeline result.
  - `GET /datasets/{id}/compare?base=&target=` compares two published
    versions of the same dataset: columns by name (`same`, `added`,
    `removed`, `type_changed`, with null counts), row counts, identical
    content, and rows only in either version over the columns both have
    with the same type, as multisets (`EXCEPT ALL`; empty values equal).
    Bounded like a query (`DATACRAFT_SQL_TIMEOUT_SECONDS`, 408; memory 413).
  - `GET /archive` lists archived datasets and pipelines;
    `POST /datasets/{id}/unarchive` and `POST /pipelines/{id}/unarchive`
    bring one back (409 while an active item has its name). Nothing is ever
    physically deleted.
  - `scripts/backup.ps1` / `scripts/restore.ps1` back up and restore the
    whole storage volume (API stopped during the copy, SHA-256 checked,
    safe paths only, `-Replace` plus a prior backup to overwrite data);
    `scripts/backup-restore-check.ps1` proves it on the disposable
    `datacraft-e2e` stack.
- Parsing (`app/services/parsing.py`) reduces every format to one schema with
  fixed, documented rules — no statistical guessing:
  - Types: `integer`, `float`, `decimal` (exact, `DECIMAL(38, s)`),
    `boolean`, `string`, `date`, `datetime`, `time`. Nested or binary columns
    are rejected, never flattened.
  - CSV values are typed only when every non-null value matches a rule;
    leading-zero numbers (`007`) and integers beyond 64 bits stay text; only
    empty fields are null. JSON/JSONL string columns get the date rules only.
  - No number changes silently (ADR-017): a CSV number column becomes `float`
    only when every value has at most 15 significant digits; otherwise it
    becomes `decimal` with the warning `DECIMAL_KEPT`, or — when fixed point
    cannot hold it either (exponent notation, more than 38 digits) — `float`
    with the warning `FLOAT_PRECISION_REDUCED`. Parquet decimals stay
    `decimal`. JSON numbers are 64-bit floats when read.
  - XLSX: first sheet only, cached values (formulas are never evaluated). A
    column where the reader would drop cells (text such as `N/A` among
    numbers) is kept as text; whole-number floats become `integer` and
    all-midnight date-times become `date`.
  - Column names: non-word characters become `_`, blanks become
    `column_<n>`, leading digits get `col_`, case-insensitive duplicates get
    `_2`, `_3`, ...; the original names are kept in the schema.
  - CSV encoding is UTF-8 unless CP949 is chosen explicitly.
- The optional AI assistant (ADR-020, root README section 6) is under
  `/assistant/*`: `GET /assistant/status` (`off`, `not_configured` or
  `ready` with the model), `POST /assistant/sql` and `POST /assistant/pipeline`
  (one question each, at most `DATACRAFT_AI_MAX_CONCURRENT` at once, else
  `429 RESOURCE_LIMIT`), and `POST /assistant/sql/context-preview` and
  `/assistant/pipeline/context-preview` (exactly what the question would send;
  nothing is sent). The API never calls OpenAI itself: it posts the prompt to
  the data-free `ai-relay` service (`app/ai_relay/`, same image, Compose
  profile `ai`, the only holder of `OPENAI_API_KEY`) at
  `DATACRAFT_AI_RELAY_URL` on an internal network, and the relay makes the one
  outbound call. Answers are untrusted input: a proposed query only goes
  through the SQL gate and is never run; a proposed graph is parsed, checked
  and validated like a graph from the editor and is never saved or run (one
  that cannot be read, reuses a node id or has an edge the canvas cannot draw
  comes back as `proposal_error` without a proposal). Questions, context,
  answers and the key are never logged.
- Configuration comes from `DATACRAFT_*` environment variables (see the root
  `.env.example`). The API itself holds no API keys or cloud credentials (the
  optional assistant's OpenAI key is only in the `ai-relay` container). In Docker only
  Compose reads `.env`, so every documented setting must be forwarded by
  `compose.yaml`; `tests/test_deployment_config.py` checks that the names
  and defaults of `.env.example`, `compose.yaml` and `Settings` agree.
- `/docs` and `/redoc` are disabled because they load assets from public CDNs.
  The OpenAPI document is available at `/api/v1/openapi.json`.
- Error responses always use `{"error": {code, message, request_id, details}}`
  and never include internal paths or stack traces.

## Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `VALIDATION_ERROR` | 422 | A parameter or option is invalid (`details` names the field) |
| `INVALID_REQUEST` | 400 / 415 | The request is not a well-formed upload, or was cut off |
| `INVALID_FILENAME` | 400 | The file name carries a path or unsafe characters |
| `INVALID_FORMAT` | 400 / 415 | Unsupported type, or content that does not match / cannot be parsed |
| `EMPTY_FILE` | 400 | No bytes, no columns or no data rows |
| `RESOURCE_LIMIT` | 413 / 507 | File size, row / column count or free disk space limit; on a run: result rows, join rows or run time; on a query: time (408), memory (413) or too many queries at once (429); on chart data: time (408) or memory (413); on a quality report: time (408), memory (413) or another report running (429); on an export: time (408), file size or memory (413) or free disk space (507) |
| `DUPLICATE_DATA` | 409 | The same data is already stored (`details` names the dataset) |
| `CONFLICT` | 409 | A name is already taken (also when bringing back an archived item), the pipeline already has an unfinished run, the run cannot be retried, a query with the same id is still running, or the item is still in use (a chart on a dashboard, a dataset read by charts or pipelines, a pipeline with an unfinished run; `details` lists what uses it) |
| `NOT_FOUND` | 404 | Unknown, unpublished or archived item |
| `METHOD_NOT_ALLOWED` | 405 | Wrong HTTP method |
| `FORBIDDEN_ORIGIN` | 403 | Rejected by the Host / Origin / CSRF guard |
| `QUERY_DENIED` | 422 | SQL Studio refused the query (`details` carries the reason code) |
| `QUERY_FAILED` | 400 | The query was allowed but failed (for example an unknown column) |
| `PIPELINE_INVALID` | 422 | The graph is incomplete or a node does not fit its input (`details` lists nodes) |
| `PIPELINE_CYCLE` | 422 | The graph contains a cycle |
| `PIPELINE_FAILED` | — | Run only: it failed while processing data (for example an integer overflow) |
| `INTERRUPTED` | — / 503 | Job or run: the app stopped before it finished |
| `CANCELLED` | — / 409 | A run or a query was cancelled on request |
| `AI_UNAVAILABLE` | 503 | AI assistant: the `ai-relay` service is not running or cannot be reached (assistant off) |
| `AI_NOT_CONFIGURED` | 503 | AI assistant: the relay runs but has no OpenAI API key |
| `AI_AUTH_FAILED` | 502 | AI assistant: OpenAI refused the API key |
| `AI_RATE_LIMITED` | 429 | AI assistant: OpenAI's rate or spending limit |
| `AI_TIMEOUT` | 504 | AI assistant: no answer in time (`DATACRAFT_AI_TIMEOUT_SECONDS`) |
| `AI_BAD_RESPONSE` | 502 | AI assistant: the answer was cut off, refused or not of the expected form, or OpenAI failed in another way |
| `AI_CONTEXT_TOO_LARGE` | 413 | AI assistant: the question with its context is over `DATACRAFT_AI_MAX_CONTEXT_CHARS`; nothing was sent |
| `INTERNAL_ERROR` | 500 | Unexpected failure; details are in the server log only |
