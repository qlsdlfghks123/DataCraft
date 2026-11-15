# Claude Code 이어서 작업하기 프롬프트 (T19부터)

새 Claude Code 세션에 아래 `---` 사이의 내용을 그대로 붙여넣으세요. 현재 폴더는 DataCraft Studio 프로젝트 루트여야 합니다.

---

당신은 이 저장소의 수석 소프트웨어 아키텍트이자 단독 구현 엔지니어입니다. DataCraft Studio 프로젝트를 **T19부터 이어서** 구현하세요. T00~T18은 이미 완료되어 커밋되어 있습니다.

## 먼저 할 일

1. `AGENTS.md`, `PRD.md`, `ARCHITECTURE.md`, `TASKS.md`, `GIT_COMMIT_PLAN.md`, `README.md`, `apps/api/README.md`, `apps/web/README.md`, `docs/decisions/ADR-011-charts.md`, `docs/decisions/ADR-012-dashboards-and-references.md`, 그리고 이 파일의 "현재 상태"와 "주의사항"을 읽으세요. (SQL 쪽을 건드릴 때는 ADR-009, ADR-010도 읽으세요.)
2. `git status --short`와 `git log --oneline`으로 저장소가 깨끗한지, T18 커밋(`0f211a5`) 뒤에 이 문서 커밋만 있는지, 태그 `v0.8.0-analytics`가 T18 커밋에 있는지 확인하세요.
3. 아래 "검사 명령"을 한 번 실행해 모든 검사가 통과하는 기준선을 확인한 뒤 T19를 시작하세요.

## 작업 규칙 (이전 세션과 동일)

- `TASKS.md`의 순서(T19 → T23)를 지키고, 각 T항목의 테스트가 실제로 통과한 뒤 `GIT_COMMIT_PLAN.md`의 제목으로 **개별 커밋**을 남기세요. 같은 커밋에서 `TASKS.md` 체크박스를 `[x]`로 바꿉니다.
- 다음 단계로 넘어갈 때 반복 승인을 요청하지 말고 자율적으로 진행하세요. 단, 데이터 삭제·위험한 시스템 작업·권한이 필요한 작업은 반드시 먼저 확인받으세요.
- 실행하지 않은 검사를 통과했다고 쓰지 마세요. 실행 못 한 검사는 NOT RUN과 이유를 남기세요.
- 완성된 앱은 외부 LLM API·클라우드·텔레메트리·외부 요청을 사용하지 않습니다.
- UI 문구는 한국어, 코드 식별자와 커밋 메시지는 영어입니다. 사용자에게 하는 보고도 한국어로 하세요.
- 커밋 메시지 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`을 붙입니다.
- 진행 보고 형식: `Task / 구현사항 / 테스트 결과 / Git commit hash / 다음 Task`.
- 설계를 문서 초안과 다르게 정하면 `docs/decisions/ADR-0xx-*.md`에 근거를 남기고 `ARCHITECTURE.md`의 ADR 목록에 한 줄을 추가하세요(다음 번호는 **ADR-013**).
- 마일스톤 태그(로컬, push 금지): M5 `v1.0.0`(T19~T23 후).
- 사용자는 단계별로 새 세션을 엽니다. 맡은 범위를 끝내면 이 파일을 다음 Task 기준으로 갱신해 별도 `docs:` 커밋으로 남기세요.

## 현재 상태

| Task | 내용 | 커밋 |
|---|---|---|
| T00 | 저장소·문서·Git 기준 | `9768c40` |
| T01 | Next.js 셸 | `9a8a66e` |
| T02 | FastAPI 골격 | `c987461` |
| T03 | Docker Compose·요청 가드 | `0f676f2` |
| T04 | SQLite 카탈로그·마이그레이션 0001 | `e881510` |
| T05 | 안전한 업로드 | `f54a568` |
| T06 | 다중 포맷 파싱 | `746d235` |
| T07 | DuckDB AnalyticsStore·불변 버전 | `0fa15d6` |
| T08 | 데이터셋 화면·OpenAPI 계약 | `7963b21` |
| T09 | 복구·중복 정책·작업 상태 | `5296b0b` |
| T10 | Polars 노드 엔진 | `db5b828` |
| T11 | 파이프라인 실행·마이그레이션 0002 | `0f8e71e` |
| T12 | React Flow 편집기·Playwright E2E | `03dd514` |
| T13 | DAG 검증(순환 경로, 실행 순서)·속성 기반 테스트 | `708d59a` |
| T14 | rename/sort/drop_null/join, 백그라운드 실행기, 취소·재시도 | `5543ff7` |
| T15 | SQL 보안 게이트(가드·읽기 전용 실행·한도) | `8058d60` |
| T16 | SQL Studio API·화면(검사·실행·취소·한도 표시) | `9808839` |
| T17 | 차트 빌더(막대·선·산점도·히스토그램)·마이그레이션 0003 | `def5339` |
| T18 | 대시보드 편집기·참조 무결성(차트 삭제 거부, 데이터셋·파이프라인 보관)·마이그레이션 0004 | `0f211a5` |

태그: `v0.1.0-foundation`, `v0.2.0-datasets`, `v0.3.0-mvp`, `v0.5.0-pipelines`, `v0.8.0-analytics`. 마이그레이션은 `0004`까지 있습니다. ADR은 012까지 있습니다.

### 이번 구간(T16~T18)에서 생긴 것 — 재사용하세요

- **제한된 읽기 전용 실행:** `AnalyticsStore._run_bounded(sql, parameters=, max_rows=, timeout_seconds=)` — 읽기 전용 트랜잭션, 행 상한, 시간 제한(감시 스레드가 반복 인터럽트), 항상 롤백. SQL Studio(`run_approved_select`)와 차트(`aggregate_groups`/`sample_points`/`histogram`)가 함께 씁니다. 스토어가 만드는 문장은 `require_table_name` + `self._column(table, name)`(테이블에 실제로 있는 열인지 확인 후 따옴표) + 키로 고른 고정 조각 + 매개변수만으로 조립합니다. T19의 품질 통계도 이 방식으로 스토어 메서드를 추가하세요.
- **시간·메모리 초과 변환:** `QueryInterrupted(timed_out=True)` → `RESOURCE_LIMIT` 408, `duckdb.OutOfMemoryException` → 413 (`app/services/charts.py`의 `compute_chart` 참고).
- **차트:** `app/domain/charts.py`(닫힌 설정 + `check_config`), `app/services/charts.py`, `GET/POST /charts`, `GET/PUT/DELETE /charts/{id}`, `POST /charts/preview`, `GET /charts/{id}/data`. 차트는 **데이터셋 버전에 고정**됩니다.
- **대시보드:** `app/services/dashboards.py`, `dashboard` + `dashboard_widget`(12칸 격자). `GET/POST /dashboards`, `GET/PUT/DELETE /dashboards/{id}`.
- **보관:** `POST /datasets/{id}/archive`(`services/datasets.py`의 `dataset_references`가 차트·현재 리비전의 파이프라인·실행 중인 실행을 찾아 409), `POST /pipelines/{id}/archive`. 보관은 `archived_at`만 채우고 아무것도 지우지 않습니다. 되돌리기 API는 없습니다.
- **웹:** `components/charts/chart-view.tsx`(차트 + 안내 + "표로 보기"), `chart-canvas.tsx`(ECharts SVG), `lib/charts/option.ts`(데이터 → 옵션·표·안내), `lib/dashboard/layout.ts`(격자 배치 순수 함수), `components/ui/textarea.tsx`, `PreviewTable`(열 이름 중복 허용). 삭제·보관은 항상 두 번 확인하는 인라인 버튼 패턴(`charts-screen.tsx`, `dashboards-screen.tsx`, `archive-dataset.tsx`)을 따릅니다.
- **E2E:** `tests/e2e/support.ts`의 `importCsv`, `suffix`. API로 준비물을 만들 때는 `dashboards.spec.ts`의 `saveChart`처럼 `page.request`에 `X-Requested-With: datacraft-web`과 `Origin` 헤더를 붙이세요.
- `UUID_PATTERN`은 `app/schemas/common.py`에 있습니다.

### T19에서 할 일 (데이터 품질 리포트)

`TASKS.md`: "결측/중복/스키마/IQR 이상치 진단, 임계값·판정 원칙 명시. 수용 기준: 기준 데이터셋에 대해 정확한 수치·설명 표시. 테스트: 수학적 기준값 fixture, 통계 규칙 단위 테스트." 커밋 제목은 `feat(quality): add deterministic data profiling`.

- PRD 6절 "데이터 품질": 열별 null 비율, 중복 행 수, 숫자 범위, 유효하지 않은 타입, IQR 기반 이상치. 사용한 정의·임계값·표본 정책을 **화면에 명시**하고, 통계적 이상치를 오류로 단정하지 않습니다. PRD 3절은 "이상치(IQR/Z-score 선택)"라고 적습니다. AGENTS.md: 규칙·통계를 AI 기능처럼 설명하지 마세요.
- ARCHITECTURE.md의 `quality_report`(`dataset_version_id`, `rules_json`, `results_json`)와 `POST /quality-reports`가 초안입니다. 버전은 불변이므로 같은 버전·같은 규칙의 결과는 항상 같습니다. 저장할지(마이그레이션 0005) 매번 계산할지 정하고 ADR-013에 남기세요.
- 이미 있는 것: 가져올 때 계산한 열별 `null_count`(`schema_json.columns`), 파싱 경고(`schema_json.warnings`), 데이터셋 상세 화면의 스키마 표(`schema-table.tsx`). 화면 목록(PRD 8절)에서 품질 요약은 `/datasets/[id]`에 있습니다.
- 사분위수 정의를 먼저 고정하세요. DuckDB의 `quantile_cont`(선형 보간)와 `quantile_disc`는 값이 다릅니다. 작은 스크립트로 실제 동작을 확인하고, 손으로 계산한 기준값 fixture와 대조하세요. NaN·무한대·null은 차트와 같은 규칙(`isfinite`)으로 제외하고 제외한 수를 알려 주세요.
- 중복 행 수는 "전체 열이 같은 행" 기준입니다. 파이프라인의 `drop_duplicates`(첫 행 유지)와 정의를 맞추고, null끼리 같은 값으로 보는지 명시하세요(DuckDB `GROUP BY`는 null을 한 그룹으로 묶습니다).
- 큰 테이블(최대 500만 행 × 1,000열)에서도 시간 제한 안에 끝나거나 명확히 중단되어야 합니다. 열 수가 많을 때 문장 하나에 모든 열을 넣을지 나눌지 정하세요.

### T20~T23 참고

- T20(내보내기): `GET /exports/{id}`, `POST /datasets/{id}/versions/{version_id}/export`. CSV 수식 주입(`=`, `+`, `-`, `@`, 탭, CR로 시작하는 셀) 방어 정책을 정하고 문서화하세요. 파일명·경로는 서버가 만듭니다(`<storage>/exports/<uuid>.<csv|parquet>`). DuckDB는 외부 접근이 꺼져 있어 `COPY ... TO`를 쓸 수 없으므로 Polars로 씁니다. SQL Studio 결과 내보내기를 넣을지도 이때 정하세요.
- T21(이력·버전 비교·백업): 보관한 데이터셋·파이프라인의 되돌리기와 물리 삭제를 여기서 함께 다루는 것이 자연스럽습니다(ADR-012 "결과와 한계"). `scripts/backup.ps1`, `scripts/restore.ps1`은 아직 없습니다. 복원 테스트는 반드시 깨끗한 테스트 볼륨에서 하세요.
- T22(전 구간 E2E·보안·성능): PRD 9절 데모 시나리오 전체. 월별 매출은 차트의 "기간 단위: 월별"로 낼 수 있습니다(파이프라인에는 날짜 자르기 노드가 없음). 100,000행 × 20열 벤치마크는 `docs/benchmarks/`에 실측값으로 남깁니다.
- T23(릴리스): README의 "현재 상태" 문단과 8절 "흔한 문제"는 아직 명세 단계 문구입니다. 실제 명령으로 갱신하세요.

## 검사 명령

PowerShell 기준입니다.

```powershell
# API (apps/api)
$env:UV_PYTHON_DOWNLOADS = 'never'
uv run ruff format --check .
uv run ruff check .
uv run mypy
uv run pytest -q

# Web (apps/web)
npm run lint
npm run typecheck
npm test
npm run build

# 저장소 루트
powershell -ExecutionPolicy Bypass -File scripts/check-api-contract.ps1
powershell -ExecutionPolicy Bypass -File scripts/check-docs.ps1
powershell -ExecutionPolicy Bypass -File scripts/e2e.ps1          # Docker 필요
powershell -ExecutionPolicy Bypass -File scripts/smoke-test.ps1   # 3000번 스택이 떠 있을 때
```

T18 시점 기준선: API pytest 1,592건 수집·전부 통과(1건 skip — Windows 심볼릭 링크 권한), 웹 Vitest 267건(19개 파일), Playwright 12건 통과. API 전체 테스트는 5~12분 걸립니다(속성 기반 테스트, 실제 프로세스 강제 종료 테스트 포함. Docker 빌드와 동시에 돌리면 더 느립니다). `scripts/smoke-test.ps1`은 이번 세션에서도 실행하지 않았습니다(3000번 스택을 최신 이미지로 다시 빌드하지 않았음).

API를 바꾸면 반드시 계약을 다시 만드세요:

```powershell
# apps/api
uv run python -m app.openapi_export
# apps/web
npm run gen:api
```

## 주의사항 (이전 세션들에서 실제로 겪은 것)

**환경**

- Python 3.14(uv 관리, 인터프리터 다운로드 금지), Node 24, Docker 29.9.3.
- Docker Desktop은 꺼져 있는 경우가 많고, 세션 사이에 다시 꺼지기도 합니다. `docker info`가 실패하면 `C:\Program Files\Docker\Docker\Docker Desktop.exe`를 실행하고 엔진이 뜰 때까지 기다리세요(1~2분).
- 과거에 Docker Desktop이 남은 소켓 파일 때문에 시작되지 않은 적이 있습니다. 같은 오류가 다시 나오면 사용자에게 알리고 승인받은 뒤 `%LOCALAPPDATA%\Docker\run`과 `%LOCALAPPDATA%\docker-secrets-engine` 폴더 이름을 바꾸세요. "Reset to factory defaults"는 금지입니다.
- **사용자 데이터 볼륨 `datacraft-studio_datacraft_storage`는 절대 삭제하지 마세요.** Docker 검증은 항상 별도 프로젝트 `datacraft-e2e`(포트 3100, 전용 볼륨)로 하고, `down -v`는 그 프로젝트에만 사용하세요. `scripts/e2e.ps1`이 이 방식을 따릅니다. 화면을 직접 보려면 `scripts/e2e.ps1 -Keep`으로 스택을 남긴 뒤 `http://127.0.0.1:3100`을 열고, 끝나면 `docker compose -p datacraft-e2e down -v`로 정리하세요. 남긴 스택을 최신 코드로 다시 빌드하려면 `$env:WEB_PORT='3100'; docker compose -p datacraft-e2e up --build -d`.
- 3000번 포트의 기본 스택은 오래된 이미지입니다(T15 이전 빌드). 최신 코드로 보려면 `docker compose up --build -d`가 필요하며, 이때 카탈로그가 자동 마이그레이션되고(0004까지) 그 전에 백업이 만들어집니다.

**작업 도구**

- Bash 도구에서 heredoc으로 여러 줄 스크립트나 파일 내용을 넘기면, 본문에 따옴표·역슬래시가 섞여 있을 때 셸이 깨집니다(`unexpected EOF`). 여러 줄 수정 스크립트와 테스트 파일은 **Write 도구로 파일로 써서** 실행하세요. `sed -i`의 치환 문자열에서도 역슬래시가 사라집니다.
- **백그라운드로 API 전체 테스트를 돌리는 동안에는 `apps/api`의 코드, `alembic/versions/`, `tests/`를 고치지 마세요.** 강제 종료 테스트가 새 프로세스로 앱을 다시 불러오고, 마이그레이션 테스트가 그 시점의 최신 리비전을 씁니다. 아직 어디서도 import하지 않는 새 파일을 미리 써 두는 것은 괜찮습니다.
- PowerShell의 `Select-Object -Last N`은 명령이 끝날 때까지 출력을 내보내지 않습니다. 진행 중인지 보려면 `docker ps`나 프로세스 목록을 확인하세요.
- `pytest`에 `-p no:logging`을 주면 `caplog`를 쓰는 테스트가 오류가 납니다. 출력을 줄이려면 `--tb=short`나 `Select-String`으로 거르세요.
- 웹에는 Prettier 검사가 없습니다(`npx prettier --check`는 기존 파일에서도 경고가 납니다). 기준은 ESLint와 `tsc`입니다.

**라이브러리가 예상과 다르게 동작한 부분**

- Next.js 16.4: 코드 작성 전에 `apps/web/node_modules/next/dist/docs/`의 해당 문서를 확인하세요. `cacheComponents`가 켜져 있어 `useParams`/`usePathname`을 쓰는 컴포넌트는 `Suspense` 안에 있어야 합니다. 이전에 방문한 화면이 숨겨진 채 DOM에 남으므로 Playwright에서 같은 라벨이 두 번 잡힐 수 있습니다(`.filter({ visible: true })` 사용). 숨겨졌다 다시 보이는 화면은 effect가 다시 실행되어 `useApiQuery`가 새로 불러옵니다. rewrite 프록시는 요청 본문을 기본 10MB에서 잘라내므로 `next.config.ts`의 `proxyClientMaxBodySize`로 올려 두었고, `proxyTimeout`은 300초입니다.
- shadcn/ui는 Base UI 기반(`base-nova`)이며 `cn`은 `cn` 패키지에서 옵니다. 폼 select는 네이티브 `<select>`를 씁니다.
- 생성된 TypeScript 타입(`lib/types/openapi.d.ts`)에서는 **기본값이 있는 스칼라 필드가 필수**입니다(예: `SortParams.nulls`, `BarConfig.limit`). 테스트용 객체에도 값을 채워야 합니다. `list[Any]`는 `unknown[]`로 나옵니다.
- ECharts 6.1.0: `echarts/core` + 필요한 모듈만 등록합니다. `echarts/core`의 `use`는 **다른 이름으로 import**해야 합니다(ESLint `react-hooks/rules-of-hooks`가 `use(...)` 호출을 훅으로 봅니다). SVG 렌더러를 써서 Playwright가 `svg` 안의 축 라벨 텍스트를 확인할 수 있습니다. 시간 축 눈금은 기본이 영어 월 이름이라 `axisLabel.formatter`에 `{ year: "{yyyy}년", month: "{M}월", … }` 형태를 줍니다. 툴팁은 `renderMode: "richText"`(데이터 값이 HTML이 되지 않게). jsdom에는 캔버스·ResizeObserver가 없으므로 Vitest에서는 `@/components/charts/chart-canvas`를 `vi.mock`으로 바꿉니다.
- Polars 2.1, DuckDB 2.0, sqlglot 30.31, fastexcel 0.21, Starlette 1.10(`httpx2` 테스트 클라이언트), Vitest 5, Playwright 1.65 — 기억과 API가 다를 수 있으니 불확실하면 작은 스크립트로 먼저 확인하세요.
- Polars: `LazyFrame.collect(background=True)`가 돌려주는 쿼리는 `cancel()`로 실제 중단됩니다. 취소한 뒤에는 `fetch_blocking()`으로 끝나기를 기다리고 나서 핸들을 놓으세요(그냥 버리면 Polars 작업 스레드가 패닉 메시지를 남깁니다). right join은 열 이름·순서가 다른 join과 달라서 `nodes.py`가 결과 열을 직접 구성합니다.
- DuckDB: `BEGIN TRANSACTION READ ONLY`는 DB 쓰기를 막지만 **임시 테이블 생성은 막지 않습니다**. 실행 시작 전에 보낸 `interrupt()`는 사라집니다(그래서 스토어의 감시 스레드가 반복해서 중단합니다). `get_table_names`는 CTE와 이름이 같은 시스템 뷰 참조를 놓치므로 검증에 쓰지 마세요. 정수 `/ 0`은 NULL이 아니라 Infinity입니다. `isfinite(x)`는 NaN·무한대에 false, NULL에 NULL입니다. `sum`/`avg`는 NaN이 하나라도 있으면 NaN입니다. 읽기 전용 트랜잭션에서도 `?` 매개변수를 쓸 수 있습니다. `strftime(date_trunc('month', d), '%Y-%m')`는 DATE·TIMESTAMP 모두에서 동작합니다.
- sqlglot: `FROM 'file.csv'`, `main.t`, `read_parquet(...)`를 모두 평범한 `SELECT` 트리로 파싱합니다. DuckDB의 `TIMESTAMP`는 `Type.TIMESTAMPNTZ`, `VARCHAR`는 `Type.TEXT`로 나옵니다. 다시 생성하면 `string_agg`→`LISTAGG`, `log10(x)`→`LOG(10, x)`처럼 표기가 바뀝니다(결과는 같음. `tests/test_sql_execution.py`가 원문 SQL과 결과를 대조합니다). 허용 목록(`sql_guard._ALLOWED`)을 바꾸면 `tests/sql_corpus.py`와 `tests/test_sql_guard.py`의 `ALLOWED`를 함께 늘리세요. `SELECT * FROM information_schema.tables`의 거부 사유는 `UNSUPPORTED_SYNTAX`입니다(한정자가 인자 허용 목록에서 걸림).
- fastexcel은 숫자 열 안의 `N/A` 같은 문자열을 조용히 null로 바꿉니다. `parsing.py`가 문자열로 다시 읽어 보정합니다.
- DuckDB ↔ Polars 변환에는 pyarrow가 필요합니다(설치됨). 결과는 `cursor.sql(...).to_arrow_table()`로 받습니다.
- Python 3.14의 `time.fromisoformat("24:00")`은 오류가 아닙니다. 시(hour) 범위는 직접 검사합니다.
- ruff의 한 줄 길이는 한글을 2칸으로 셉니다. 긴 한국어 메시지는 문자열을 나눠 쓰세요. 테스트에서 `assert a is not None and a.x`는 PT018로 걸립니다(둘로 나누세요).

**테스트 관례**

- 같은 파일을 다시 올리면 기본적으로 `DUPLICATE_DATA`(409)로 거부됩니다. 같은 내용을 반복해서 올리는 테스트는 `duplicate=allow`를 보내세요(`tests/test_pipelines.py`의 `import_sales`가 그렇게 합니다).
- 백엔드 테스트 클라이언트는 `tests/conftest.py`의 `client`(Origin·CSRF 헤더 포함)를 씁니다. 변경 요청에는 `Origin`과 `X-Requested-With: datacraft-web`이 필요합니다. **한 테스트에서 `client`와 `bare_client`를 같이 쓰지 마세요**(같은 앱의 lifespan이 두 번 열려 DuckDB 파일을 두 번 열게 됩니다). 다른 출처는 `headers={"Origin": "http://evil.example"}`로 흉내 내세요. 한 `TestClient`를 두 스레드에서 동시에 써도 됩니다(`tests/test_sql_api.py`의 `Background`).
- `GET /settings/limits` 응답을 통째로 비교하는 테스트(`tests/test_datasets_api.py`)와 `apps/web/lib/upload-validation.test.ts`의 `LIMITS`가 있습니다. 한도 필드를 추가하면 둘 다 고치세요.
- 마이그레이션 번호에 묶인 단정은 피하세요(백업 파일 이름은 `metadata-pre-<head>-…`라서 리비전이 늘면 바뀝니다). 새 테이블은 `tests/db/test_migrations.py`의 `CATALOG_TABLES`에 추가합니다.
- 파이프라인 실행은 비동기입니다. 테스트는 `tests/test_pipelines.py`의 `start`(202 응답), `wait_for_run`, `run`(시작 후 완료까지 대기)을 쓰세요. 실행 중 상태를 붙잡아야 하면 `tests/test_pipeline_runs.py`의 `Gate`(첫 데이터 읽기에서 멈춤)를 쓰세요.
- 속성 기반 테스트(Hypothesis)는 `derandomize=True, database=None`으로 결정적으로 돕니다.
- 실제 프로세스 강제 종료 복구 테스트는 `tests/crash_helper.py`(가져오기), `tests/crash_run_helper.py`(파이프라인 실행), `tests/test_crash_recovery.py`에 있습니다. 새 장기 작업을 추가하면 같은 방식으로 복구를 검증하세요.
- 스키마를 바꾸면 `alembic/versions/`에 새 리비전을 추가하세요. 모델과 마이그레이션이 어긋나면 `tests/db/test_migrations.py`가 실패합니다. 테이블을 다시 만드는 배치 변경은 트리거를 지우므로 주의하세요(`ADD COLUMN`은 괜찮습니다).
- Playwright: 노드 유형 이름은 팔레트 버튼과 검증 표 양쪽에 나옵니다. 팔레트는 `page.getByRole("region", { name: "노드 추가" })`로 범위를 좁히세요. SQL 시간 제한 시나리오는 실제 15초를 기다립니다(전체 약 1분 30초).

## 알려진 미완·후속 사항

- 저장 쿼리·쿼리 이력 테이블 없음(ADR-010에서 보류).
- 보관한 데이터셋·파이프라인을 되돌리는 화면·API가 없고, 물리 삭제도 없습니다(ADR-012. T21에서 다룰 후보).
- 차트는 계열 하나뿐입니다(범주별 색·누적·이중 축 없음). 대시보드에는 필터와 표 위젯이 없습니다.
- 차트는 데이터셋 버전에 고정됩니다. 파이프라인 재실행으로 새 버전이 생겨도 자동으로 따라가지 않고, 차트 편집 화면의 "최신 버전 사용"으로 옮깁니다.
- 홈 화면의 "최근 실행" 카드는 아직 자리표시입니다("저장된 대시보드" 카드는 연결됨).
- 가져오기는 여전히 요청 안에서 동기로 실행됩니다(파이프라인 실행만 백그라운드 실행기로 옮겼습니다).
- 원본 노드 카드의 데이터셋 이름은 최신 버전을 가리킬 때만 표시됩니다. 이전 버전을 고른 원본은 "데이터셋 선택됨"으로 보입니다.
- 읽기 전용 트랜잭션은 임시 테이블 생성을 막지 않습니다(ADR-009 "알려진 한계"). `CREATE` 문은 가드와 문장 종류 확인에서 거부됩니다.
- 조건이 `ON TRUE`인 JOIN은 문법상 허용되며, 큰 결과는 시간·메모리·행 한도가 막습니다.
- 브라우저가 SQL 실행 요청을 끊어도 서버 쿼리는 시간 한도까지 계속될 수 있습니다(ADR-010).
- `README.md`의 "현재 상태" 문단과 8절은 명세 단계 문구 그대로입니다(T23에서 갱신).

지금 T19부터 시작해 가능한 한 T23까지 순서대로 진행하세요.

---
