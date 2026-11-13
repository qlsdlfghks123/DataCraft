# Claude Code 이어서 작업하기 프롬프트 (T16부터)

새 Claude Code 세션에 아래 `---` 사이의 내용을 그대로 붙여넣으세요. 현재 폴더는 DataCraft Studio 프로젝트 루트여야 합니다.

---

당신은 이 저장소의 수석 소프트웨어 아키텍트이자 단독 구현 엔지니어입니다. DataCraft Studio 프로젝트를 **T16부터 이어서** 구현하세요. T00~T15는 이미 완료되어 커밋되어 있습니다.

## 먼저 할 일

1. `AGENTS.md`, `PRD.md`, `ARCHITECTURE.md`, `TASKS.md`, `GIT_COMMIT_PLAN.md`, `README.md`, `apps/api/README.md`, `apps/web/README.md`, `docs/decisions/ADR-008-pipeline-run-execution.md`, `docs/decisions/ADR-009-sql-sandbox.md`, 그리고 이 파일의 "현재 상태"와 "주의사항"을 읽으세요.
2. `git status --short`와 `git log --oneline`으로 저장소가 깨끗한지, T15 커밋(`8058d60`) 뒤에 이 문서 커밋만 있는지 확인하세요.
3. 아래 "검사 명령"을 한 번 실행해 모든 검사가 통과하는 기준선을 확인한 뒤 T16을 시작하세요.

## 작업 규칙 (이전 세션과 동일)

- `TASKS.md`의 순서(T16 → T23)를 지키고, 각 T항목의 테스트가 실제로 통과한 뒤 `GIT_COMMIT_PLAN.md`의 제목으로 **개별 커밋**을 남기세요. 같은 커밋에서 `TASKS.md` 체크박스를 `[x]`로 바꿉니다.
- 다음 단계로 넘어갈 때 반복 승인을 요청하지 말고 자율적으로 진행하세요. 단, 데이터 삭제·위험한 시스템 작업·권한이 필요한 작업은 반드시 먼저 확인받으세요.
- 실행하지 않은 검사를 통과했다고 쓰지 마세요. 실행 못 한 검사는 NOT RUN과 이유를 남기세요.
- 완성된 앱은 외부 LLM API·클라우드·텔레메트리·외부 요청을 사용하지 않습니다.
- UI 문구는 한국어, 코드 식별자와 커밋 메시지는 영어입니다. 사용자에게 하는 보고도 한국어로 하세요.
- 커밋 메시지 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`을 붙입니다.
- 진행 보고 형식: `Task / 구현사항 / 테스트 결과 / Git commit hash / 다음 Task`.
- 설계를 문서 초안과 다르게 정하면 `docs/decisions/ADR-0xx-*.md`에 근거를 남기고 `ARCHITECTURE.md`의 ADR 목록에 한 줄을 추가하세요(다음 번호는 ADR-010).
- 마일스톤 태그(로컬, push 금지): M4 `v0.8.0-analytics`(T15~T18 후), M5 `v1.0.0`(T19~T23 후).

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

태그: `v0.1.0-foundation`, `v0.2.0-datasets`, `v0.3.0-mvp`, `v0.5.0-pipelines`. 마이그레이션은 `0002`까지 있습니다.

### T16에서 할 일과 이미 준비된 것

T15는 서비스 계층까지만 만들었습니다. **SQL용 HTTP 엔드포인트와 화면은 아직 없습니다**(`/sql` 화면은 빈 자리표시). T16의 수용 기준은 "사용자 SELECT 실행, 결과 제한/취소/타임아웃을 확인", 테스트는 "integration + Playwright"입니다.

이미 있는 것(재사용):

- `apps/api/app/services/sql_guard.py` — `approve(sql, catalog, max_rows=...)`가 `ApprovedQuery(sql, tables, row_limit)`를 돌려주거나 `QueryDenied(reason, message)`를 던집니다. 사유 코드는 `DenyReason`에 있습니다.
- `apps/api/app/services/query_executor.py`
  - `load_catalog(session)` — 활성 데이터셋 이름 → `QueryTable`(이름, 열 목록, 버전). **데이터셋 브라우저용 엔드포인트의 재료**입니다(물리 테이블 이름은 응답에 넣지 마세요).
  - `check_query(session, settings, sql, max_rows=None)` — 실행 없이 검사만. `/sql/validate`용.
  - `run_query(session, store, settings, registry, sql, query_id=..., max_rows=None)` — `QueryOutcome(columns, rows, truncated, row_limit, duration_ms, tables)`. 모든 거부·실패는 `AppError`로 나옵니다(`QUERY_DENIED` 422, `QUERY_FAILED` 400, `RESOURCE_LIMIT` 408/413/429, `CANCELLED` 409).
  - `QueryRegistry(max_concurrent)` — 실행 중 쿼리의 동시 실행 한도와 `cancel(query_id)`. **아직 앱 상태에 연결되어 있지 않습니다.** `app/main.py`의 lifespan에서 `app.state.query_registry`로 하나 만들고 의존성으로 주입하세요(`app/api/v1/pipelines.py`의 `JobRunnerDep` 방식 참고).
- `AnalyticsStore.run_approved_select` — 읽기 전용 트랜잭션, 행 상한, 시간 제한, 중단.
- 설정: `sql_default_rows`(200), `sql_max_rows`(1000), `sql_timeout_seconds`(15), `sql_memory_limit_mb`(512), `sql_max_concurrent`(2). 한도 응답(`GET /settings/limits`)에 `sql_max_concurrent`는 아직 없습니다.

T16에서 정해야 할 것:

- **엔드포인트.** `ARCHITECTURE.md` 표의 `POST /sql/validate`, `POST /sql/query`에 더해 데이터셋·열 목록(예: `GET /sql/tables`)과 취소(예: `POST /sql/queries/{query_id}/cancel`)가 필요합니다. 쿼리 실행은 동기 요청이면 충분합니다(FastAPI의 `def` 엔드포인트는 스레드풀에서 돕니다). 취소를 위해 `query_id`는 **클라이언트가 만든 UUID**를 요청에 실어 보내고, 다른 요청으로 그 ID를 취소하게 하세요.
- **요청 본문 크기.** SQL은 20,000자까지입니다(`MAX_SQL_LENGTH`). Pydantic 모델에서도 길이를 제한하세요.
- **이력 테이블.** `ARCHITECTURE.md`에는 `saved_query`, `query_history`가 있습니다. 넣는다면 마이그레이션 `0003`이 필요하고, `query_history`에는 **쿼리 텍스트가 아니라 해시·행 수·시간·상태만** 저장합니다(가드 설계가 쿼리 텍스트를 로그에 남기지 않습니다). T16 수용 기준에는 없으므로 범위를 판단해 결정하고, 미루면 이 문서의 "알려진 미완"에 남기세요.
- **편집기.** 외부 CDN을 쓰지 않습니다. 의존성을 늘리지 않으려면 `<textarea>` 기반으로 충분합니다(Ctrl+Enter 실행, 레이블, 포커스 상태). 코드 편집기 라이브러리를 추가한다면 번들에 포함되는지, 텔레메트리가 없는지 확인하세요.
- **결과 표.** `apps/web/components/datasets/preview-table.tsx`의 `PreviewTable`을 재사용할 수 있습니다(값은 항상 텍스트 노드로 렌더링). 결과가 잘렸으면(`truncated`) 그 사실과 한도를 표시하세요.
- **오류 설명.** `QUERY_DENIED`는 `details[0].message`에 사유 코드가, `QUERY_FAILED`는 `details[0].message`에 DuckDB 메시지 첫 줄(내부 이름 제거됨)이 있습니다.
- **Playwright.** PRD 데모 4번: SELECT가 실행되고, `UPDATE`와 `read_csv_auto` 공격이 차단됨을 화면에서 확인하는 시나리오를 넣으세요.

### T17~T18 참고

- 차트(T17)는 `ARCHITECTURE.md` 기준으로 `dataset_version_id`에 묶입니다. ECharts는 아직 설치되어 있지 않습니다. 차트 데이터는 서버가 집계해 행 수를 제한해서 내려주는 방식을 권장합니다(임의 SQL이 아니라 닫힌 설정 → 서버 생성 쿼리).
- 대시보드(T18)에서 "데이터셋 참조 무결성"을 다룹니다. 데이터셋·파이프라인 삭제/보관 기능이 아직 없으므로 이때 함께 설계하세요.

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

T15 시점 기준선: API pytest 1,391건 수집·전부 통과(1건 skip — Windows 심볼릭 링크 권한), 웹 Vitest 168건, Playwright 4건 통과. API 전체 테스트는 몇 분 걸립니다(속성 기반 테스트, 실제 프로세스 강제 종료 테스트 포함). `scripts/smoke-test.ps1`은 지난 세션에서 실행하지 않았습니다(3000번 스택이 떠 있지 않았음).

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
- Docker Desktop은 꺼져 있는 경우가 많습니다. `docker info`가 실패하면 `C:\Program Files\Docker\Docker\Docker Desktop.exe`를 실행하고 엔진이 뜰 때까지 기다리세요(1~2분).
- 과거에 Docker Desktop이 남은 소켓 파일 때문에 시작되지 않은 적이 있습니다. 같은 오류가 다시 나오면 사용자에게 알리고 승인받은 뒤 `%LOCALAPPDATA%\Docker\run`과 `%LOCALAPPDATA%\docker-secrets-engine` 폴더 이름을 바꾸세요. "Reset to factory defaults"는 금지입니다.
- **사용자 데이터 볼륨 `datacraft-studio_datacraft_storage`는 절대 삭제하지 마세요.** Docker 검증은 항상 별도 프로젝트 `datacraft-e2e`(포트 3100, 전용 볼륨)로 하고, `down -v`는 그 프로젝트에만 사용하세요. `scripts/e2e.ps1`이 이 방식을 따릅니다. 화면을 직접 보려면 `scripts/e2e.ps1 -Keep`으로 스택을 남긴 뒤 `http://127.0.0.1:3100`을 열고, 끝나면 `docker compose -p datacraft-e2e down -v`로 정리하세요.
- 3000번 포트의 기본 스택은 오래된 이미지일 수 있습니다. 최신 코드로 보려면 `docker compose up --build -d`가 필요하며, 이때 카탈로그가 자동 마이그레이션되고 그 전에 백업이 만들어집니다.

**작업 도구**

- Bash 도구에서 heredoc으로 Python 스크립트를 넘기면, 본문의 따옴표 안에 `\n` 같은 역슬래시가 있을 때 셸이 깨집니다. 여러 줄 수정 스크립트는 **파일로 써서 실행**하세요.
- `pytest`에 `-p no:logging`을 주면 `caplog`를 쓰는 테스트가 오류가 납니다. 출력을 줄이려면 `--tb=short`나 `Select-String`으로 거르세요.
- 웹에는 Prettier 검사가 없습니다(`npx prettier --check`는 기존 파일에서도 경고가 납니다). 기준은 ESLint와 `tsc`입니다.

**라이브러리가 예상과 다르게 동작한 부분**

- Next.js 16.4: 코드 작성 전에 `apps/web/node_modules/next/dist/docs/`의 해당 문서를 확인하세요. `cacheComponents`가 켜져 있어 `useParams`/`usePathname`을 쓰는 컴포넌트는 `Suspense` 안에 있어야 합니다. 이전에 방문한 화면이 숨겨진 채 DOM에 남으므로 Playwright에서 같은 라벨이 두 번 잡힐 수 있습니다(`.filter({ visible: true })` 사용). rewrite 프록시는 요청 본문을 기본 10MB에서 잘라내므로 `next.config.ts`의 `proxyClientMaxBodySize`로 올려 두었습니다.
- shadcn/ui는 Base UI 기반(`base-nova`)이며 `cn`은 `cn` 패키지에서 옵니다. 폼 select는 네이티브 `<select>`를 씁니다.
- 생성된 TypeScript 타입(`lib/types/openapi.d.ts`)에서는 **기본값이 있는 스칼라 필드가 필수**입니다(예: `SortParams.nulls`, `JoinParams.how`). 테스트용 객체에도 값을 채워야 합니다.
- Polars 2.1, DuckDB 2.0, sqlglot 30.31, fastexcel 0.21, Starlette 1.10(`httpx2` 테스트 클라이언트), Vitest 5, Playwright 1.65 — 기억과 API가 다를 수 있으니 불확실하면 작은 스크립트로 먼저 확인하세요.
- Polars: `LazyFrame.collect(background=True)`가 돌려주는 쿼리는 `cancel()`로 실제 중단됩니다. 취소한 뒤에는 `fetch_blocking()`으로 끝나기를 기다리고 나서 핸들을 놓으세요(그냥 버리면 Polars 작업 스레드가 패닉 메시지를 남깁니다). right join은 열 이름·순서가 다른 join과 달라서 `nodes.py`가 결과 열을 직접 구성합니다.
- DuckDB: `BEGIN TRANSACTION READ ONLY`는 DB 쓰기를 막지만 **임시 테이블 생성은 막지 않습니다**. 실행 시작 전에 보낸 `interrupt()`는 사라집니다(그래서 스토어의 감시 스레드가 반복해서 중단합니다). `get_table_names`는 CTE와 이름이 같은 시스템 뷰 참조를 놓치므로 검증에 쓰지 마세요. 정수 `/ 0`은 NULL이 아니라 Infinity입니다.
- sqlglot: `FROM 'file.csv'`, `main.t`, `read_parquet(...)`를 모두 평범한 `SELECT` 트리로 파싱합니다. DuckDB의 `TIMESTAMP`는 `Type.TIMESTAMPNTZ`, `VARCHAR`는 `Type.TEXT`로 나옵니다. 다시 생성하면 `string_agg`→`LISTAGG`, `log10(x)`→`LOG(10, x)`처럼 표기가 바뀝니다(결과는 같음. `tests/test_sql_execution.py`가 원문 SQL과 결과를 대조합니다). 허용 목록(`sql_guard._ALLOWED`)을 바꾸면 `tests/sql_corpus.py`와 `tests/test_sql_guard.py`의 `ALLOWED`를 함께 늘리세요.
- fastexcel은 숫자 열 안의 `N/A` 같은 문자열을 조용히 null로 바꿉니다. `parsing.py`가 문자열로 다시 읽어 보정합니다.
- DuckDB ↔ Polars 변환에는 pyarrow가 필요합니다(설치됨). 결과는 `cursor.sql(...).to_arrow_table()`로 받습니다.
- Python 3.14의 `time.fromisoformat("24:00")`은 오류가 아닙니다. 시(hour) 범위는 직접 검사합니다.
- ruff의 한 줄 길이는 한글을 2칸으로 셉니다. 긴 한국어 메시지는 문자열을 나눠 쓰세요.

**테스트 관례**

- 같은 파일을 다시 올리면 기본적으로 `DUPLICATE_DATA`(409)로 거부됩니다. 같은 내용을 반복해서 올리는 테스트는 `duplicate=allow`를 보내세요(`tests/test_pipelines.py`의 `import_sales`가 그렇게 합니다).
- 백엔드 테스트 클라이언트는 `tests/conftest.py`의 `client`(Origin·CSRF 헤더 포함)를 씁니다. 변경 요청에는 `Origin`과 `X-Requested-With: datacraft-web`이 필요합니다. **한 테스트에서 `client`와 `bare_client`를 같이 쓰지 마세요**(같은 앱의 lifespan이 두 번 열려 DuckDB 파일을 두 번 열게 됩니다). 다른 출처는 `headers={"Origin": "http://evil.example"}`로 흉내 내세요.
- 파이프라인 실행은 비동기입니다. 테스트는 `tests/test_pipelines.py`의 `start`(202 응답), `wait_for_run`, `run`(시작 후 완료까지 대기)을 쓰세요. 실행 중 상태를 붙잡아야 하면 `tests/test_pipeline_runs.py`의 `Gate`(첫 데이터 읽기에서 멈춤)를 쓰세요.
- 속성 기반 테스트(Hypothesis)는 `derandomize=True, database=None`으로 결정적으로 돕니다.
- 실제 프로세스 강제 종료 복구 테스트는 `tests/crash_helper.py`(가져오기), `tests/crash_run_helper.py`(파이프라인 실행), `tests/test_crash_recovery.py`에 있습니다. 새 장기 작업을 추가하면 같은 방식으로 복구를 검증하세요.
- 스키마를 바꾸면 `alembic/versions/`에 새 리비전을 추가하세요. 모델과 마이그레이션이 어긋나면 `tests/db/test_migrations.py`가 실패합니다. 테이블을 다시 만드는 배치 변경은 트리거를 지우므로 주의하세요(`ADD COLUMN`은 괜찮습니다).
- Playwright: 노드 유형 이름은 팔레트 버튼과 검증 표 양쪽에 나옵니다. 팔레트는 `page.getByRole("region", { name: "노드 추가" })`로 범위를 좁히세요.

## 알려진 미완·후속 사항

- SQL Studio: HTTP API와 화면 없음(T16). 저장 쿼리·쿼리 이력 테이블 없음.
- 파이프라인·데이터셋 목록에 삭제/보관 기능이 없습니다. 참조 무결성 확인 후 삭제는 T18(대시보드 참조)·T21 무렵에 함께 다루는 것이 자연스럽습니다.
- 홈 화면의 "최근 실행"과 "저장된 대시보드" 카드는 아직 자리표시입니다.
- 가져오기는 여전히 요청 안에서 동기로 실행됩니다(파이프라인 실행만 백그라운드 실행기로 옮겼습니다).
- 원본 노드 카드의 데이터셋 이름은 최신 버전을 가리킬 때만 표시됩니다. 이전 버전을 고른 원본은 "데이터셋 선택됨"으로 보입니다.
- 읽기 전용 트랜잭션은 임시 테이블 생성을 막지 않습니다(ADR-009 "알려진 한계"). `CREATE` 문은 가드와 문장 종류 확인에서 거부됩니다.
- 조건이 `ON TRUE`인 JOIN은 문법상 허용되며, 큰 결과는 시간·메모리·행 한도가 막습니다.

지금 T16부터 시작해 가능한 한 T23까지 순서대로 진행하세요.

---
