# AGENTS.md — DataCraft Studio Engineering Contract

> This file is the repository-level instruction contract for Claude Code (preferably Claude Fable 5.2). Read this file, `PRD.md`, `ARCHITECTURE.md`, `TASKS.md`, and `GIT_COMMIT_PLAN.md` before making changes (all project guides, including `README.md`, live in `docs/`). Resolve conflicts in this order: user request > safety/security constraints > AGENTS.md > PRD.md > ARCHITECTURE.md > TASKS.md > README.md. If a conflict changes product scope or data safety, document it before coding.

## 1. Mission and autonomy

Build a production-quality **single-user, local-first data analytics web application** named **DataCraft Studio** for Windows. Own the implementation end to end: architecture, UI, backend, migrations, deterministic engines, tests, documentation, and atomic Git commits. Execute the next uncompleted task from `TASKS.md` in order. Do not stop merely to ask what to implement next. Pause only for missing credentials/permissions, potentially destructive operations, unresolved security decisions, or blockers that truly cannot be resolved locally.

**Core features must work without any external service or runtime LLM. Only the optional AI assistant (ADR-020, supersedes ADR-002) may call the OpenAI API, and only through the data-free AI relay (the `ai-relay` container enabled by the Compose profile `ai`, or the relay process the desktop app starts, ADR-036).** The API and web processes never reach the internet and never hold the OpenAI key. Claude/Fable is a *development agent*, not a feature or dependency of the delivered app. Do not embed Anthropic, Gemini, other model inference endpoints, agent orchestration services, embedding APIs, telemetry, or cloud DBs in the delivered product, and do not add any external AI call outside the `ai-relay` path. Do not claim that development itself is offline: Claude Code requires connectivity to its model service.

## 2. Non-negotiable scope

- Single-user, local-only deployment on Windows. The standard install is the desktop app (`apps/desktop`, ADR-035/036/037): one per-user installer that carries the runtime and runs the API and web server as its own processes, without Docker. Docker Compose stays for development, automated checks, use in a browser tab, and the desktop app's Docker mode. Either way, everything listens on `127.0.0.1` only.
- No mandatory account, subscription, cloud storage, outbound requests, telemetry, or automatic update checks. The permitted outbound requests are the opt-in AI assistant call from `ai-relay` to the OpenAI API, and the desktop app's update check against GitHub Releases (ADR-039), which runs only when the person presses "지금 확인" or turns the automatic check on (off by default) and sends nothing but the request itself. With the AI assistant off and no update check asked for, the app makes no outbound requests.
- The AI assistant is optional and suggestion-only: it never runs SQL, saves, or executes pipelines on its own, and it never sends dataset rows or query results (see ADR-020).
- Frontend: Next.js + TypeScript + Tailwind CSS + shadcn/ui + React Flow + Apache ECharts.
- Backend: Python + FastAPI + Polars + DuckDB; SQLite for application metadata; SQLAlchemy and Alembic for migrations.
- Application storage lives in one storage root: `%LOCALAPPDATA%\DataCraftStudio\storage` for the desktop app, the persistent volume (`/app/storage` inside the API container) for Compose. Installing, updating, or uninstalling never removes it.
- Data uploads: CSV, XLSX, JSON/JSONL, Parquet with explicit resource limits; avoid macros, code execution, and unsafe deserialization.
- Processing is deterministic and auditable. Do not describe heuristic rules or statistical tests as an LLM/AI capability.
- UI language: Korean, with simple, consistent terminology; code identifiers and Git commit messages: English.
- Accessibility: keyboard-accessible controls, focus states, labels, meaningful error messages, and chart alternatives where feasible.
- No unrequested changes to the stack; no unnecessary Redis/Celery/microservices for the MVP.

## 3. Architecture rules

- Keep one API service process / one embedded DuckDB owner. All DuckDB access goes through a dedicated `AnalyticsStore` abstraction; serialize mutations and avoid multi-process access to the same DuckDB file. DuckDB is **not** a multi-writer server.
- Source and transformed dataset versions are immutable. Persist dataset metadata in SQLite and physical analytical tables in DuckDB with server-generated safe names (`ds_<uuidhex>`); never derive SQL identifiers directly from filenames.
- SQLite holds catalog, revisions, run history, jobs, and UI state. DuckDB holds tabular data. The filesystem stores originals and exports.
- Use Polars LazyFrame for transformation node evaluation. Compile a validated, acyclic, typed node graph; materialize outputs only when required. Store resulting versions in DuckDB.
- The browser calls same-origin `/backend/*`; Next.js proxies requests to the API service. Do not expose the API directly to the public network.
- Include schema versioning and idempotent migrations; never silently drop user tables or data.
- API input/output must have explicit Pydantic contracts. Prefer stable, minimal dependencies and lockfile-based reproducibility.

## 4. Security: fail closed

- **Never execute arbitrary user-supplied Python, shell commands, or unrestricted SQL.**
- SQL Studio supports exactly **one read-only query**: `SELECT` or `WITH ... SELECT`, including safe subqueries/UNION when supported by the parser. Parse with `sqlglot` in DuckDB dialect; verify the entire AST against an allowlist, including expression/function and table-reference policies. Reject unknown/unparseable AST nodes, extension calls, file/network-reading table functions, `ATTACH`, `COPY`, `PRAGMA`, `INSTALL`, `LOAD`, writes, and additional statements. Never rely on regex alone.
- Execute the approved SQL against **only registered internal dataset tables**; disable DuckDB external access and extension autoload/install for user query connections. Add enforced row-return caps, query runtime caps, memory limits, and interruption/cancellation handling. Test adversarial SQL. If safe execution cannot be demonstrated, keep SQL Studio disabled rather than weakening protection.
- Run the application bound to localhost; validate `Host` and `Origin` for mutations; keep the desktop app's replacements for container isolation (loopback only, per-run shutdown and relay tokens, parent watch, Job Object memory limit, storage lock; ADR-036) at least as strict; use same-origin request routing and CSRF controls appropriate for loopback web applications. No permissive wildcard CORS.
- Reject traversal paths, oversized files, archive/container bombs, malformed formats, and invalid MIME/extension combinations. Derive server-side storage paths using UUIDs; never trust paths in requests. Escape spreadsheet-formula-leading cells on CSV export or otherwise document safe export strategy.
- **AI output is untrusted input.** SQL or pipeline graphs proposed by the AI assistant go through exactly the same checks as human-written SQL and graphs (SQL gate, Pydantic models, `analyze_graph`); the server decides validity, and nothing is executed or saved without a user action. The `OPENAI_API_KEY` exists only in the relay's environment, never in a browser, the API or web process/container, a log, a backup, or the UI.
- Do not log raw datasets, passwords, private paths, or sensitive records. Do not log AI questions, context, answers, or keys. Never commit storage data, credentials, `.env`, or uploaded files.
- Any risky system operation requires explicit user consent. Do not run `git reset --hard`, `git clean -fd`, force-push, destructive database reset, or remove preexisting user files.

## 5. Testing and quality gates

- For each task: write/adjust implementation → add deterministic tests → run targeted tests → run affected lint/type checks → inspect diff → commit.
- Backend: `pytest` (unit, API integration, parser/SQL security, graph validation, dataset edge cases).
- Frontend: ESLint + TypeScript checks, UI/unit tests where relevant; Playwright for end-to-end flows.
- Every bug fix includes a regression test. Use small generated fixtures; do not use live external data.
- Use timeouts and bounded memory for imports and queries; report limits in UI.
- Define and test invariants: immutable versions, idempotent imports, DAG acyclicity, no externally readable file paths, query read-only enforcement, safe exports, restart persistence.
- Never state a command passed if it was not run. If a check cannot run, record **NOT RUN**, reason, and impact in the task summary.

## 6. Git discipline

- Follow exactly the ordered task IDs and proposed commit subjects in `TASKS.md` and `GIT_COMMIT_PLAN.md` (adjust subject only if actual scope changes).
- Prefer **one independently testable task = one focused commit**. Split an oversized task into documented subtasks with corresponding commits.
- Before each commit: `git status --short`, relevant tests, inspect `git diff --check`, inspect staged changes.
- After a successful commit, mark the corresponding task as complete in `TASKS.md` **within that same commit** and include test evidence in the final chat summary. Never check off unfinished work.
- Keep commits small, without generated caches, dependencies, datasets, user files, or secrets. Do not rewrite published history.
- If no Git repository exists, initialize one; if a repository exists, preserve it. Verify repository cleanliness before beginning.

## 7. Standard working loop

1. Read `AGENTS.md`, `PRD.md`, `ARCHITECTURE.md`, `TASKS.md`, `GIT_COMMIT_PLAN.md`, and inspect the repo.
2. State the next task ID and acceptance criteria briefly.
3. Implement only the current task and required foundations, without skipping failed requirements.
4. Test automatically and inspect security/performance implications.
5. Update docs/checklists and create its Git commit if tests pass.
6. Continue to the next task when the environment permits. If blocked, leave the repo safe and summarize the exact blocker and next command.

## 8. Definition of Done

DataCraft Studio is done only when an operator can install it on Windows with the desktop installer (no Docker), open it from its shortcut, import a CSV, validate/preview rows, build and execute a transformation DAG, run an approved read-only SQL query, save a chart/dashboard, export a result, close and reopen the app with data intact, and execute these **with the AI assistant off, without an external LLM or cloud service**; and the same flow still works with `docker compose up --build -d` and `http://localhost:3000` (development and checks). With the opt-in `ai` profile on (ADR-020), an operator can also ask the assistant for an SQL or pipeline suggestion, apply it, and undo it, while the default offline checks still pass and the API still cannot reach the internet. All required tests, threat checks, and task gates must be evidenced. Do not claim completion from screenshots or a successful build alone.
