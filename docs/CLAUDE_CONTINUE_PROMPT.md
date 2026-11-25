# Claude Code 이어서 작업하기 프롬프트 (T33 이후)

DataCraft Studio는 버전 **1.1.0**(T00~T29, T34~T39) 뒤에 사용 흐름 개선 T30~T33을 모두 커밋했습니다(2026-11-25).
`docs/TASKS.md`에 남은 작업은 없습니다. 새 Claude Code 세션에서 이어 갈 때 아래 `---` 사이의 내용을 그대로
붙여넣으세요. 현재 폴더는 DataCraft Studio 프로젝트 루트여야 합니다. 프로젝트 문서(AGENTS·PRD·ARCHITECTURE·TASKS·
GIT_COMMIT_PLAN·README와 이 파일)는 모두 `docs/`에 있습니다.

---

당신은 이 저장소의 수석 소프트웨어 아키텍트이자 단독 구현 엔지니어입니다. DataCraft Studio는 `docs/TASKS.md`의
T00~T39가 모두 구현·커밋되어 있습니다. **사용자가 요청하는 작업을 진행하세요.** 새 작업은 `TASKS.md`에 T40부터 수용
기준·테스트와 함께 추가하고 `GIT_COMMIT_PLAN.md`에 커밋 제목을 적은 뒤 진행합니다. 요청이 없으면 아래 "알려진 미완·
후속 사항"에서 제안하되, 버전 올림(1.2.0)·태그·3000번 스택 업데이트·원격 push는 사용자에게 먼저 물으세요.

## 먼저 할 일

1. `docs/AGENTS.md`(루트에 없으므로 자동으로 읽히지 않음), `docs/README.md`, `docs/ARCHITECTURE.md`,
   `docs/TASKS.md`, `docs/GIT_COMMIT_PLAN.md`, 작업과 관련된 `docs/decisions/ADR-0xx`(최근 것: ADR-021 파이프라인 시작
   안내, ADR-022 품질 요약, ADR-023 변환 노드·가져오기 미리보기, ADR-024 SQL 결과 파일·저장 쿼리·저장 공간)과 이 파일의
   "주의사항"을 읽으세요.
2. `git status --short`, `git log --oneline -5`, `git tag`로 상태를 확인하세요. 기대하는 상태:
   - `main`, 최신 커밋은 T33(`aa4695e`), 그 앞 재시작 E2E 수정(`f2ecd28`)·T32(`36bba8c`)·T31(`b62df66`)·T30(`f8aa305`). 태그는 `v1.1.0`까지
     (로컬, 푸시하지 않음). T30~T33은 아직 어떤 버전 태그에도 들어 있지 않습니다.
   - 작업 트리는 깨끗해야 합니다(이 파일만 바뀌어 있을 수 있음).
   - `backups/`, `logs/`는 Git 제외 폴더입니다(검사 로그는 `logs/<작업>/`에 두세요).

## 작업 규칙

- 반복 승인을 요청하지 말고 자율적으로 진행하세요. 단, 데이터 삭제·위험한 시스템 작업·권한이 필요한 작업은
  반드시 먼저 확인받으세요.
- 실행하지 않은 검사를 통과했다고 쓰지 마세요. 실행 못 한 검사는 NOT RUN과 이유를 남기세요.
- 핵심 기능은 외부 LLM API·클라우드·텔레메트리·외부 요청 없이 동작합니다. 예외는 Compose 프로필 `ai`의 `ai-relay`를
  통한 OpenAI 호출 하나뿐입니다(ADR-020). 이 경계를 넓히지 마세요. **실제 OpenAI API 키는 입력하거나 읽지 마세요.**
  테스트는 가짜 전송·가짜 서버와 `test-key-not-secret`만 씁니다.
- UI 문구는 한국어, 코드 식별자와 커밋 메시지는 영어(커밋 메시지에 한글·굽은 따옴표를 넣지 않음). 보고는 한국어로,
  형식은 `Task / 구현사항 / 테스트 결과 / Git commit hash / 다음 Task`.
- 커밋 메시지 끝: `Co-Authored-By: Claude <실제로 작업한 모델> <noreply@anthropic.com>`(T30~T33은 Opus 5.5).
  메시지는 스크래치 폴더에 파일로 쓰고 `git commit -F <파일>`로 커밋하세요(PowerShell 인라인 문자열은 깨지기 쉬움).
- 한 Task = 한 커밋. 커밋에 `TASKS.md` 체크(`[x]`와 "구현(ADR-0xx): …" 한 줄)를 함께 넣습니다.
- 설계를 문서와 다르게 정하면 `docs/decisions/ADR-0xx-*.md`를 쓰고 `ARCHITECTURE.md` 1절 ADR 목록과 5절 API 표에
  한 줄씩 추가하세요. **다음 번호는 ADR-025**.
- 버그를 고치면 회귀 테스트를 함께 넣으세요. 원격 push는 요청받기 전까지 하지 마세요.
- API를 바꾸면 계약을 다시 만드세요: `apps/api`에서 `uv run python -m app.openapi_export`, `apps/web`에서
  `npm run gen:api`.

## 현재 상태

| Task | 내용 | 커밋 |
|---|---|---|
| T00~T29 | MVP, v1 완성, 바탕화면 실행기, v1.0.0 검토 후속(정밀 숫자·편집 보호·차트 미리보기·긴 작업), v1.0.1 | `9768c40` … `dbb9d37` |
| T34~T39 | 선택적 AI 도우미(ADR-020), 버전 1.1.0, 태그 `v1.1.0` | `8c62705` … `af8fccc`, 결과 문서 `c571056` |
| (문서) | 프로젝트 문서를 `docs/`로 이동 | `18eae18` |
| T30 | 파이프라인 시작 안내(ADR-021) | `f8aa305` |
| T31 | 품질 진단 요약과 해당 행 보기(ADR-022) | `b62df66` |
| T32 | 형변환·문자 정리·날짜 해석·계산 열 노드, XLSX 시트 선택, 가져오기 미리보기(ADR-023) | `36bba8c` |
| (수정) | `demo-after-restart.spec.ts`가 T31의 접힌 진단 문장을 펼쳐 확인 | `f2ecd28` |
| T33 | SQL 결과 파일·저장 쿼리·저장 공간 정보(ADR-024) | `aa4695e` |

마이그레이션은 `0007`(`saved_query`)까지. 화면·패키지 버전은 아직 1.1.0입니다(T30~T33을 담은 새 버전·태그는 사용자에게
물은 뒤에).

### T30·T31에서 생긴 것 (ADR-021·022)

- 검증 문제 `GraphIssueOut.kind`: `incomplete`(설정 필요) / `error`(문제). **새 노드의 "아직 고르지 않음" 검사는
  `nodes._not_set(...)`으로, 진짜 잘못은 `NodeValidationError`로 올리세요.** 웹은 `lib/pipeline/validation.ts`.
- 새 파이프라인은 `starterGraph()`(source_1 → output_1). 노드를 선택한 채 추가하면 그 뒤에 연결(`addNode`), 자동 정렬
  (`autoLayout`), 화면에 맞추기. `POST /pipelines/{id}/row-counts`(`RowCountGate`, 408·409·413). `useApiQuery`는 `null`
  키를 받습니다.
- 품질 진단 요약 표(`lib/quality/model.ts`의 `summaryRows`·`FINDING_LABELS`·`FINDING_ADVICE`), `GET
  /quality-reports/{id}/rows`(`AnalyticsStore.finding_rows`). `PreviewTable`은 `rowNumbers`·`highlightColumn`을 받습니다.

### T32에서 생긴 것 (ADR-023)

- 노드 `cast`·`clean_text`·`parse_date`·`compute`(`domain/pipeline.py`의 파라미터, `domain/nodes.py`의
  `CAST_TARGETS`·`DATE_FORMATS`·`cast_expression`·`check_conversion`). `on_error: "fail"`이면 `services/transformations.py`의
  `_evaluate`가 입력을 materialize해 확인합니다(행 수 계산은 하지 않음). 웹 폼은 `components/pipelines/node-forms.tsx`,
  AI 설명은 `domain/assistant_rules.py`의 `_NODE_NOTES`.
- `POST /datasets/import/preview`(`services/imports.py`의 `preview_upload`, 저장 없음, `PREVIEW_ROWS = 20`). **파서가
  파일을 열기 전에 반드시 `validate_staged_content`(ZIP 크기·항목 수·매크로·서명)를 거칩니다**(T32에서 이 순서가
  빠져 있던 보안 회귀를 고침, `tests/test_import_preview.py`가 지킴). 가져오기의 `sheet`(`requested_sheet_index`,
  `_same_sheet`: 같은 파일의 다른 시트는 중복이 아님).
- 업로드 화면(`components/datasets/upload-panel.tsx`, `import-preview.tsx`): 파일을 고르면 미리보기, 인코딩·시트 선택,
  미리보기가 가져오기 자리를 쓰는 동안 "불러오기"는 기다림.
- E2E 도우미 `tests/e2e/support.ts`의 `xlsxWorkbook(sheets)`: 테스트 안에서 여러 시트 XLSX를 만듭니다(압축 없는 ZIP).

### T33에서 생긴 것 (ADR-024)

- `POST /sql/exports` {sql, query_id, format}: `query_executor.check_export_query`(같은 게이트, **화면의 행 한도가 아니라
  `DATACRAFT_SQL_EXPORT_MAX_ROWS`**, 넘으면 413), `QueryRegistry` 자리·취소(`/sql/queries/{id}/cancel`), 내보내기 시간·
  크기·디스크 한도. `AnalyticsStore.stream_approved_select`가 Arrow 배치로 읽고 `services/sql_exports.py`가
  `services/exports.py`의 `write_csv`·`write_parquet`(수식 방어)로 씁니다. 파일은 `exports/.sql-results/<id>.<ext>`에
  한 시간(`KEEP_SECONDS`), 재시작·새 내보내기 때 지움, 카탈로그 기록 없음, 백업 제외. `GET /sql/exports/{id}`.
- 저장 쿼리: 모델 `SavedQuery`, 마이그레이션 `0007_saved_queries.py`, `services/saved_queries.py`(이름 유일·100자,
  SQL 20,000자, 500개 한도, 저장할 때 실행·검사하지 않음, 로그·감사에는 ID만), `/sql/saved-queries` CRUD.
- `GET /settings/storage`(`services/storage_usage.py`): 항목별 크기·파일 수, 남은 디스크, `last-backup.json`. 이 파일은
  `scripts/backup.ps1`이 확인을 마친 뒤 API 이미지로 볼륨에 복사해 남깁니다(실패해도 백업은 성공, 경고만).
- 웹: SQL Studio 왼쪽 "저장한 쿼리"(`components/sql/saved-queries.tsx`), 결과 아래 "CSV로/Parquet로 내보내기"
  (`components/sql/sql-export.tsx`, 실행 키로 묶여 새 실행이면 사라짐), 설정 화면 `components/storage-overview.tsx`.
  "편집기에 넣기"의 되돌리기는 AI 제안과 저장 쿼리가 같은 `undo` 상태를 씁니다.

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

# E2E 스펙 타입 검사 (tests/e2e)
npx --no-install tsc --noEmit

# 저장소 루트 (Docker가 필요한 것은 모두 일회용 프로젝트 datacraft-e2e, 포트 3100)
powershell -ExecutionPolicy Bypass -File scripts/check-api-contract.ps1
powershell -ExecutionPolicy Bypass -File scripts/check-docs.ps1
powershell -ExecutionPolicy Bypass -File scripts/e2e.ps1
powershell -ExecutionPolicy Bypass -File scripts/backup-restore-check.ps1
powershell -ExecutionPolicy Bypass -File scripts/release-check.ps1
```

기준선(T33 커밋 `aa4695e`, 2026-11-25): API pytest 2,256건 통과·2건 건너뜀(둘 다 Windows의 링크 권한, 약 25분),
ruff·mypy 통과. 웹 Vitest 554건(40개 파일), lint·typecheck·build 통과. `check-api-contract.ps1`·`check-docs.ps1`
통과. `backup-restore-check.ps1` 16개 항목 통과(저장 쿼리 복원, 백업 기록 표시 포함). `release-check.ps1` 통과
(PASS 72·FAIL 0: Playwright 31개 통과·3개 건너뜀, 재시작 뒤 1개, AI 단계 `assistant.spec.ts` 2개 — T30에서 고친
이 스펙이 처음으로 실행되어 통과). T32 시점 `e2e.ps1`은 29개 통과·3개 건너뜀. 로그는 `logs/t32/`, `logs/t33/`(Git 제외).
T33 세션의 첫 `release-check.ps1`은 `demo-after-restart.spec.ts` 하나가 T31의 접힌 진단 문장 때문에 실패했고
(`logs/t33/release-check-1-failed.log`), `f2ecd28`로 고친 뒤 다시 돌려 통과했습니다.

## 주의사항 (이전 세션들에서 실제로 겪은 것)

**환경**

- Python 3.14(uv 관리, 인터프리터 다운로드 금지), Node 24, Docker 29.9.3. 시스템 Python(3.8)이 PATH에 있으니 저장소
  스크립트는 `uv run --project apps/api python …`, 내려받은 파일을 읽는 스크립트는 `-I`.
- Docker Desktop이 꺼져 있으면 `C:\Program Files\Docker\Docker\Docker Desktop.exe`를 실행하고 1~2분 기다리세요. 남은
  소켓 파일 때문에 시작되지 않으면 사용자 승인 뒤 `%LOCALAPPDATA%\Docker\run`, `%LOCALAPPDATA%\docker-secrets-engine`
  이름을 바꿉니다. "Reset to factory defaults" 금지.
- **사용자 데이터 볼륨 `datacraft-studio_datacraft_storage`는 절대 삭제하지 마세요.** Docker 검증은 항상 일회용 프로젝트
  `datacraft-e2e`(포트 3100)로 하고 검사 전후 `docker volume ls`로 확인하세요. 다른 폴더에서 `docker compose`를 쓸 때도
  `-p datacraft-e2e`. 같은 Docker에 사용자의 다른 프로젝트(supabase `toeic-insight` 컨테이너들)가 돌고 있을 수 있으니
  건드리지 마세요.
- 3000번 사용자 스택은 v1.1.0이며 AI 도우미는 꺼져 있습니다. 올릴 때는 사용자에게 묻고 `scripts/backup.ps1` 뒤
  `docker compose up --build -d`. 이미지 이름이 `compose.yaml`에 고정이라 테스트 프로젝트를 빌드해도 태그가 바뀌지만
  떠 있는 3000번 컨테이너는 원래 이미지로 계속 돕니다.
- Compose 오버레이(`-f`)의 상대 경로는 첫 `-f` 파일 위치 기준. 프로필이 꺼진 서비스는 orphan이 아님. 테스트 스크립트는
  `COMPOSE_PROFILES`를 직접 덮어씀(새 Docker 검사 스크립트도 같게).

**작업 도구 (이번 세션에서 새로 겪은 것 포함)**

- **PowerShell 작은따옴표 문자열 안의 굽은 따옴표(‘ ’)는 따옴표로 해석되어 명령이 깨집니다.** 한글 문장·굽은 따옴표가
  든 수정은 Edit/Write 도구로 하세요(`@' … '@` here-string은 괜찮았음).
- **`[IO.File]::ReadAllText/WriteAllBytes`의 상대 경로는 PowerShell 위치가 아니라 프로세스 현재 폴더 기준**입니다. 항상
  절대 경로를 쓰세요. 저장소는 LF(`.ps1`만 CRLF)이므로 `[Text.UTF8Encoding]::new($false)`로 쓰고 here-string은
  `.Replace("`r`n", "`n")`.
- **`IndexOf`/첫 일치로 블록을 바꾸면 같은 키가 앞에 또 있을 때 엉뚱한 곳을 바꿉니다**(T32에서 `FINDING_LABELS`를
  `FINDING_ADVICE`로 착각해 덮었다가 되돌림). 고유한 앞뒤 문맥을 넣어 바꾸고 `git diff --stat`으로 확인하세요.
- Bash heredoc에 따옴표·역슬래시가 섞이면 망가집니다. 여러 줄 수정은 Edit/Write. heredoc 안의 Python 문자열에
  `"\\n"`(역슬래시 두 개)을 쓰면 실제 줄바꿈이 되어 TS 파일이 깨진 적이 있습니다(T33). Bash에서 `python3 -`를 부르면 Windows에서
  입력을 기다리며 멈춥니다(쓰지 말 것).
- `.ps1`은 저장소에서 CRLF로 체크아웃됩니다(`.gitattributes`). Edit 도구가 LF로 바꿀 수 있으니 고친 뒤 CRLF로
  되돌리고, 스크립트는 ASCII만 쓰세요.
- 백그라운드 API 전체 테스트(`run_in_background`) 중에는 `apps/api` 코드·테스트를 고치지 마세요. Docker 빌드 중에는
  `apps/web`, `apps/api`를 고치지 마세요(빌드에 섞임). 무거운 검사는 하나씩. pytest 출력을 파일로 받으면 72개 단위로만
  써져 충돌 복구 시험 구간(약 17%)에서 몇 분간 멈춘 것처럼 보입니다(정상).
- 커밋을 기능별로 나눌 때 한 파일의 일부만 담아야 하면 `git hash-object -w --stdin` + `git update-index --cacheinfo`.
- Windows PowerShell 5.1 함정: `$ErrorActionPreference='Stop'`에서 네이티브 stderr 리다이렉트는 종료 오류, `param()`
  기본값의 `$PSScriptRoot`는 비어 있음, 네이티브 인자 안의 큰따옴표가 사라짐, BOM 없는 UTF-8 `.ps1`의 한글은 깨짐
  (스크립트는 ASCII로, 한글 문장은 UTF-8 JSON에), 중첩 `powershell -File … *> file` 로그는 `Get-Content -Encoding UTF8`.
- 웹에는 Prettier 검사가 없습니다(ESLint·`tsc`가 기준). 웹 테스트는 jest-dom 매처가 없어 `toBeTruthy()`,
  `.textContent`, `getAttribute`로 단정. `getAllByRole`은 역할에 정규식을 받지 않음(`querySelectorAll("th, td")`).
  접근 가능한 이름은 공백이 접혀서 `메모 (확인할 열)`이 `메모(확인할 열)`로 계산됨.

**라이브러리 동작**

- FastAPI 0.162: `include_router` 경로는 `app.routes`에 안 보임 → `app.openapi()["paths"]`.
- Next.js 16.4 `cacheComponents`: `useParams`/`usePathname`은 `Suspense` 안, 이전 화면이 숨겨진 채 DOM에 남음
  (Playwright `.filter({ visible: true })`), 보존된 화면은 effect가 해제됨.
- Tailwind 4 임의 변형에서 `_`는 공백. React Flow 사용자 정의 노드는 직접 초점 표시. **React Flow는 연결선(edge)도
  포커스 가능하고 Tab 순서에서 노드보다 먼저 옵니다**(T30 E2E에서 겪음). `fitView`는 `setNodes` 뒤에 불러도 다음 갱신에
  맞춰 실행됨(12.12).
- 생성된 TS 타입: 기본값이 있는 스칼라 필드는 필수, 기본값이 있는 리스트는 선택(`?? []`). `list[list[Any]]` 응답은
  `unknown[][]`이라 `as Cell[][]`.
- DuckDB 2.0: `quantile_cont`는 type 7, `GROUP BY`/`PARTITION BY`/`DISTINCT`는 NULL·NaN·±0을 같은 값으로 봄,
  인터럽트된 트랜잭션은 `ROLLBACK`만 받음, 아주 짧은 쿼리는 시간 한도 감시보다 먼저 끝나므로 408 시험은 저장소 메서드를
  가로채 `QueryInterrupted(timed_out=True)`를 올리세요.
- **Polars 2.1**: Int64 덧셈·곱셈은 넘치면 조용히 돌아감(→ Int128 + `cast(Int64, strict=True)`), 실수 → 정수 cast는
  소수를 자름, Decimal 곱셈·나눗셈은 큰 자릿수만 남겨 자릿수를 잃음(곱셈은 자릿수 합으로 먼저 cast), 문자열 → Boolean
  cast는 지원 안 함, `strptime("%Y%m%d")`는 7자리도 읽음, `pl.lit(정수)`는 Int32, 실수 → 문자열은 `1e+20`처럼 지수 표기,
  날짜·시간 → 문자열은 `dt.to_string("%Y-%m-%d %H:%M:%S%.f")`. 문자열을 작은 자릿수의 Decimal로 cast하면 반올림(짝수
  쪽). `write_csv`: 빈 문자열 `""`, null 빈 칸.
- SQL 게이트는 `CROSS JOIN`·쉼표 결합을 거부합니다(테스트 쿼리는 `JOIN … ON`). DuckDB 2.0의 스트리밍 읽기는
  `cursor.sql(sql).to_arrow_reader(n)`(커서의 `fetch_record_batch`는 없음). Arrow에는 같은 열 이름이 겹칠 수 있지만
  Polars는 받지 않습니다(SQL 결과 파일은 `_2`를 붙임).
- ruff는 한글을 2칸으로 셈, `assert a and b`는 PT018, `zip(x, x[1:])`는 `itertools.pairwise` 권고. mypy는
  `x in SUPPORTED_ENCODINGS` 뒤의 `cast`를 불필요하다고 함.

**테스트 관례**

- 같은 파일을 다시 올리면 `DUPLICATE_DATA`(409) → 반복 업로드 테스트는 `duplicate=allow`(T32부터 XLSX는 같은 시트일
  때만 중복). 백엔드 테스트 클라이언트는 `tests/conftest.py`의 `client`(`client`와 `bare_client`를 같이 쓰지 않음).
  설정은 `app.state.settings.<이름> = …`로 테스트 안에서 바꿀 수 있음.
- 파이프라인 실행은 비동기(`tests/test_pipelines.py`의 `start`, `wait_for_run`, `run`, `create_pipeline`, `import_sales`,
  `preview`). 노드 단위 테스트 도우미는 `tests/test_nodes.py`의 `node`, `run`, `fails`, `schema_of`, `PEOPLE`.
- `GET /settings/limits` 전체 비교(`tests/test_datasets_api.py`)와 `apps/web/lib/upload-validation.test.ts`의 `LIMITS`:
  한도 필드를 더하면 둘 다 고치세요. 새 테이블은 `tests/db/test_migrations.py`의 `CATALOG_TABLES`.
- 설정을 추가하면 `Settings`, `.env.example`, `compose.yaml` 세 곳(`tests/test_deployment_config.py`가 맞춰 봄).
  한도를 `GET /settings/limits`에 더하면 `tests/test_datasets_api.py`, `apps/web/lib/upload-validation.test.ts`,
  `components/datasets/upload-panel.test.tsx`의 `LIMITS`와 `components/limits-list.tsx`도 고치세요.
- Playwright 스펙들은 한 실행에서 같은 볼륨을 순서대로 씀. `demo.spec.ts`는 빈 볼륨 전제. 새 파이프라인은 뼈대(원본 →
  결과 저장)로 시작하므로 스펙에서 "데이터 원본"·"결과 저장"을 새로 추가하지 말고 기존 카드를 눌러 설정하세요.

## AI 도우미 (ADR-020) 요약

- 구조: 브라우저 → `web` → `api` → (internal `ai_link`) → `ai-relay` → OpenAI. 키 `OPENAI_API_KEY`는 중계 환경에만.
  켜기는 사용자가 `.env`에 `COMPOSE_PROFILES=ai`와 키를 넣고 `docker compose up --build -d`(README 6절).
- AI 출력은 신뢰하지 않는 입력: SQL 게이트·`PipelineGraph`·`analyze_graph`를 거침. 새 노드를 더하면
  `domain/assistant_rules.py`의 `_NODE_NOTES`에 설명을 더하세요(T32에서 4개 더함).
- 테스트는 가짜 전송·가짜 OpenAI 서버(`tests/e2e/fake-openai/server.mjs`)뿐.

## 알려진 미완·후속 사항

- 버전: T30~T33은 아직 버전 1.1.0 화면·태그에 들어 있지 않습니다. 1.2.0 릴리스(버전 올림, `release-check.ps1`,
  `backup-restore-check.ps1`, 태그)는 사용자에게 물은 뒤 진행하세요. 3000번 사용자 스택도 아직 v1.1.0입니다.
- 데이터 물리 삭제 없음(보관과 되돌리기만), 내보낸 파일 삭제 기능 없음(설정 화면에서 용량은 보임). 차트는 계열
  하나, 대시보드 필터·표 위젯 없음.
- 가져오기는 업로드가 끝난 뒤 취소할 수 없고 시간 한도(240초)로 멈춤. 미리보기는 파일 전체를 읽으므로 큰 파일은
  미리보기와 가져오기에 두 번 걸립니다. JSON 숫자는 64비트 실수(ADR-017).
- SQL 결과 파일은 한 시간만 남고 목록이 없습니다. SQL 실행 이력은 없습니다(ADR-010·024).
- 실행 취소는 파이프라인 노드·연결 삭제, AI 제안 적용, 자동 정렬, "편집기에 넣기"에만(ADR-018, ADR-021, ADR-024).
- 품질 진단: 고유값 개수·키 중복 없음. 해당 행 보기는 100행까지(ADR-022).
- 행 수 계산(T30)은 선택할 때마다 원본을 다시 읽음(캐시 없음).
- 원격 저장소 없음·백업이 같은 디스크(사후검토 R1)는 사용자에게 권고할 사항.

---
