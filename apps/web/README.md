# DataCraft Studio — Web

Next.js (App Router) + TypeScript + Tailwind CSS + shadcn/ui frontend.
Product and architecture rules live in the repository root guides.

```powershell
npm ci
npm run dev        # http://localhost:3000 (expects the API on 127.0.0.1:8000)
npm run lint
npm run typecheck
npm test           # Vitest unit and component tests
npm run build
npm run gen:api    # regenerate lib/types/openapi.d.ts from ../api/openapi.json
```

- UI text is Korean; identifiers are English.
- Fonts use system stacks only; nothing is fetched from the network.
- The home screen (`app/page.tsx`) shows three lists from the API: recent
  datasets, recent pipeline runs across pipelines (`components/recent-runs.tsx`,
  `GET /pipeline-runs`) and saved dashboards. Run statuses use the names in
  `lib/pipeline/runs.ts` everywhere (`RUN_STATUS_LABELS`, `runStatusLabel`).
- The browser only calls same-origin `/backend/*` (`lib/api/client.ts`), which
  the Next.js server proxies to the API. Every request carries the
  `X-Requested-With: datacraft-web` header the API requires for mutations.
- API types are generated from the API's OpenAPI snapshot. After an API
  change run `uv run python -m app.openapi_export` in `apps/api`, then
  `npm run gen:api` here. `scripts/check-api-contract.ps1` verifies both.
- The pipeline editor (`components/pipelines/`) uses React Flow. The canvas
  state converts to and from the API graph document in `flow.ts`; the graph
  rules shared by the forms live in `lib/pipeline/`. Unfinished drafts can be
  saved; the server validates the draft as it changes and reports the columns
  each node produces, which feed the column choices of the next node.
  Every action has a keyboard path: palette buttons add nodes, the "입력 연결"
  select connects them, Tab reaches the nodes (each card shows a focus ring;
  React Flow's own stylesheet removes the outline), Enter or Space selects the
  focused node and opens its settings, and Delete or Backspace removes the
  selected node.
  The "검증 결과" table (`validation-panel.tsx`) lists every node in execution
  order: what is wrong with it, that it could not be checked because an
  earlier node has a problem, or the columns and types it produces.
  A node type declares its inputs in `lib/pipeline/model.ts` (`NODE_TYPES`);
  a join has two (`left`, `right`), each with its own handle on the card and
  its own "입력 연결" select. A source card shows the name of its dataset.
  Starting a run returns at once; the editor then polls the run list while a
  run is unfinished and the "실행 기록" panel (`run-panel.tsx`) shows its
  progress, lets it be cancelled, and offers "다시 시도" for a run that
  failed, was interrupted or was cancelled.
  The editor is wider than the page column: `main` in `app/layout.tsx` is a
  CSS size container and the editor sizes itself from it.
- SQL Studio (`components/sql/`) is a dataset browser, a plain `<textarea>`
  editor and a result grid. The browser decides nothing: the text goes to
  the server, which refuses or runs it and enforces every limit. Dataset
  and column buttons insert names with the quoting they need
  (`lib/sql/model.ts`). Ctrl+Enter runs; "검사만 하기" asks the server
  without running; "실행 취소" calls the cancel endpoint with the id the
  screen generated for that run. A refusal shows the server's message and
  reason code; a result that was cut off says so and names the limit.
- Charts (`components/charts/`, `lib/charts/`) use Apache ECharts, bundled
  with only the modules the four chart types need and drawn as SVG. The
  builder form is one draft record (`lib/charts/model.ts`) converted to the
  API configuration; the server computes the data. `lib/charts/option.ts`
  turns that data into an ECharts option, a table and notes about what was
  cut off or left out. Every chart has one series in one color, a text
  description as its accessible name, and a "표로 보기" table of the same
  numbers. Tooltips use `renderMode: "richText"`, so dataset values are
  never inserted as HTML. In unit tests `chart-canvas.tsx` is mocked; the
  real drawing is checked by Playwright.
- Dashboards (`components/dashboards/`) place saved charts on a 12-column
  CSS grid. `lib/dashboard/layout.ts` holds the arithmetic as pure functions:
  after a move or resize, overlapped tiles are pushed down and gaps close
  upwards, so the layout sent to the server never overlaps. In edit mode a
  tile is moved by dragging its grip and resized by dragging its corner, or
  with the buttons under it (the keyboard path). Nothing is saved until
  "저장"; "변경 취소" returns to the saved layout. Each tile draws its
  chart with `ChartView`, including the table view.
- The dataset page has a "품질 진단" section
  (`components/datasets/quality-report.tsx`, `lib/quality/model.ts`). The
  user picks the rules and presses "진단 실행"; nothing runs on page load. The
  server measures and judges; the screen shows the newest stored report (or
  any older one from "저장된 진단 결과"), the findings as ‘주의’ / ‘참고’,
  per-column statistics and the definitions and thresholds the report used.
- The dataset page's "내보내기" card (`components/datasets/export-panel.tsx`)
  asks the server to write the shown version as CSV or Parquet and lists
  the files made from it. A download is a plain same-origin link to
  `/backend/exports/<id>`; the file name comes from the server.
- The dataset page shows where the shown version came from ("출처":
  the uploaded file, or the pipeline run and the exact versions it read)
  and, with two or more versions, a "버전 비교" card
  (`components/datasets/version-history.tsx`). Settings lists archived
  datasets and pipelines with "되돌리기" (`components/archive-list.tsx`) and
  the backup and restore commands.
- Removing things is always a second, explicit step: charts and dashboards
  are deleted, datasets and pipelines are archived ("보관"). When the
  server refuses because something still uses the item, the screen lists
  what does.
- End-to-end tests live in `tests/e2e` (Playwright) and run against a
  disposable stack: `powershell -File scripts/e2e.ps1` from the repo root.
- Data values are always rendered as React text nodes. Never use
  `dangerouslySetInnerHTML` for dataset content.
- Next.js telemetry is build-tool telemetry, not part of the app. Disable it
  with `NEXT_TELEMETRY_DISABLED=1` (the Docker image sets this).
