# Claude Code 이어서 작업하기 프롬프트 (T23부터)

새 Claude Code 세션에 아래 `---` 사이의 내용을 그대로 붙여넣으세요. 현재 폴더는 DataCraft Studio 프로젝트 루트여야 합니다.

---

당신은 이 저장소의 수석 소프트웨어 아키텍트이자 단독 구현 엔지니어입니다. DataCraft Studio 프로젝트의 **마지막 작업 T23(릴리스·문서·사용성)**을 진행하세요. T00~T22는 이미 완료되어 커밋되어 있습니다.

## 먼저 할 일

1. `AGENTS.md`, `PRD.md`, `ARCHITECTURE.md`, `TASKS.md`, `GIT_COMMIT_PLAN.md`, `README.md`, `apps/api/README.md`, `apps/web/README.md`, `docs/decisions/ADR-013`~`ADR-015`, `docs/benchmarks/README.md`, 그리고 이 파일의 "현재 상태"와 "주의사항"을 읽으세요.
2. `git status --short`와 `git log --oneline`으로 저장소가 깨끗한지, T22 커밋(`de552c5`) 뒤에 이 문서 커밋만 있는지 확인하세요. `backups/`는 Git 제외 폴더이며 그 안의 `backups/handoff-t23/`에 T23 초안이 있습니다(아래 참고).
3. 아래 "검사 명령"을 한 번 실행해 모든 검사가 통과하는 기준선을 확인한 뒤 T23을 시작하세요.

## 작업 규칙 (이전 세션과 동일)

- T23의 테스트가 실제로 통과한 뒤 `GIT_COMMIT_PLAN.md`의 제목 `docs: finalize Windows release and operations guide`로 커밋하고, 같은 커밋에서 `TASKS.md`의 T23 체크박스를 `[x]`로 바꿉니다. 코드 변경이 크면 문서 변경과 나눠 `feat(web): ...`/`fix: ...` 커밋을 먼저 남겨도 됩니다(GIT_COMMIT_PLAN 1절).
- 반복 승인을 요청하지 말고 자율적으로 진행하세요. 단, 데이터 삭제·위험한 시스템 작업·권한이 필요한 작업은 반드시 먼저 확인받으세요.
- 실행하지 않은 검사를 통과했다고 쓰지 마세요. 실행 못 한 검사는 NOT RUN과 이유를 남기세요.
- 완성된 앱은 외부 LLM API·클라우드·텔레메트리·외부 요청을 사용하지 않습니다.
- UI 문구는 한국어, 코드 식별자와 커밋 메시지는 영어입니다. 사용자에게 하는 보고도 한국어로 하세요.
- 커밋 메시지 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`을 붙입니다.
- 진행 보고 형식: `Task / 구현사항 / 테스트 결과 / Git commit hash / 다음 Task`.
- 설계를 문서와 다르게 정하면 `docs/decisions/ADR-0xx-*.md`에 근거를 남기고 `ARCHITECTURE.md`의 ADR 목록에 한 줄을 추가하세요(다음 번호는 **ADR-016**).
- **T23을 마치고 모든 게이트를 통과하면 로컬 태그 `v1.0.0`을 T23 커밋에 만드세요(push 금지).** 그 뒤 이 파일을 "완료 상태" 기준으로 갱신해 별도 `docs:` 커밋으로 남기세요.

## 현재 상태

| Task | 내용 | 커밋 |
|---|---|---|
| T00~T11 | 저장소·셸·API·Compose·카탈로그·업로드·파싱·DuckDB·데이터셋 화면·복구·Polars 노드·실행 (MVP) | `9768c40` … `0f8e71e` |
| T12~T14 | React Flow 편집기, DAG 검증, 확장 노드·백그라운드 실행기 | `03dd514`, `708d59a`, `5543ff7` |
| T15~T18 | SQL 보안 게이트·SQL Studio·차트·대시보드 | `8058d60`, `9808839`, `def5339`, `0f211a5` |
| T19 | 데이터 품질 리포트·마이그레이션 0005·ADR-013 | `a845962` |
| T20 | CSV/Parquet 내보내기·마이그레이션 0006·ADR-014 | `1d3a046` |
| T21 | 출처·버전 비교·보관 되돌리기·백업/복원 스크립트·ADR-015 | `7b12d7a` |
| T22 | PRD 데모 E2E·오프라인/재시작 릴리스 점검·보안 스윕·100k×20 벤치마크 | `de552c5` |

태그: `v0.1.0-foundation`, `v0.2.0-datasets`, `v0.3.0-mvp`, `v0.5.0-pipelines`, `v0.8.0-analytics`. 마이그레이션은 `0006`까지, ADR은 015까지 있습니다.

### T19~T22에서 생긴 것

- **품질 진단(T19, ADR-013):** `app/domain/quality.py`(닫힌 규칙 `QualityRules`, 판정·문장), `app/services/quality.py`(측정·저장, 열 배치, 한 번에 하나, 시간 예산 `DATACRAFT_QUALITY_TIMEOUT_SECONDS`), `quality_report` 테이블. `POST/GET /quality-reports`, `GET /quality-reports/{id}`. 화면: 데이터셋 상세의 "품질 진단"(`components/datasets/quality-report.tsx`, `lib/quality/model.ts`). 텍스트 형식 패턴은 파서와 공유(`app/domain/text_types.py`).
- **내보내기(T20, ADR-014):** `AnalyticsStore.read_batches`(읽기 전용 Arrow 배치), `app/services/exports.py`, `app/domain/exports.py`(CSV 수식 방어 `'` 접두, 파일 이름 정리), `export_file` 테이블, `exports/.staging` → `exports/<uuid>.<ext>`. `POST /datasets/{id}/versions/{vid}/export`, `GET /exports?dataset_version_id=`, `GET /exports/{id}`. 화면: "내보내기" 카드(`components/datasets/export-panel.tsx`). SQL 결과 내보내기는 넣지 않음.
- **이력(T21, ADR-015):** `app/services/history.py` — 출처 `GET /datasets/{id}/versions/{vid}/provenance`, 비교 `GET /datasets/{id}/compare?base=&target=`(`AnalyticsStore.rows_only_in_each`, EXCEPT ALL 다중집합), 보관 목록·되돌리기 `GET /archive`, `POST /datasets|pipelines/{id}/unarchive`. 화면: "출처"·"버전 비교" 카드(`components/datasets/version-history.tsx`), 설정의 "보관한 항목"·"백업과 복원"(`components/archive-list.tsx`). 물리 삭제는 없음(의도).
- **스크립트(모두 ASCII·영어 메시지, PowerShell 5.1 호환):** `scripts/backup.ps1`(API 멈추고 볼륨 전체 tar.gz + `.sha256`, 앱 이미지·네트워크 없음), `scripts/restore.ps1`(체크섬·경로 검사, 빈 볼륨에만, `-Replace`는 사전 백업 후, 새 볼륨에는 Compose 레이블), `scripts/backup-restore-check.ps1`, `scripts/release-check.ps1`(오프라인 오버레이 `tests/e2e/offline.compose.yaml` → 외부 차단 확인 → `smoke-test.ps1` → 모든 Playwright → `docker compose restart` → `demo-after-restart.spec.ts`), `scripts/smoke-test.ps1 -WebPort -Project`(이제 테스트 스택에도 실행 가능), `scripts/e2e.ps1`(시작 전에 테스트 볼륨을 지움).
- **T22 검사:** `tests/fixtures/sales.csv`·`products.csv`(합성 데모 데이터, 기대값은 `tests/fixtures/README.md`), `tests/e2e/specs/demo.spec.ts`(PRD 9절 1~6단계, 앱 밖 요청 0건 확인), `demo-after-restart.spec.ts`(`DEMO_AFTER_RESTART=1`일 때만), `apps/api/tests/test_security_sweep.py`(OpenAPI 문서로 모든 경로를 돌며 가드·경로 모양 ID·오류 본문 확인), `tests/perf/benchmark.py` → `docs/benchmarks/`.

### T23에서 할 일 (릴리스·문서·사용성)

`TASKS.md`: "README 최종 검증, Windows 설치/업데이트/백업/문제 해결 지침, 오류·접근성 마무리, 버전 태그. 수용 기준: 새 PC/깨끗한 볼륨에서 문서만 보고 설치 가능, 필수 기능과 제외 범위 명료. 테스트: clean-install acceptance, Git diff/check, manual smoke checklist."

1. **README 전면 갱신.** 지금 README의 "현재 상태" 문단(명세 단계 문구), 2절(개발 문서 목록), 4절(개발 환경 준비: ".md 파일을 복사" 같은 명세 단계 안내), 7절(수용 테스트 "구현 완료 후"), 8절(흔한 문제 "구현 후 명령 구체화 필요")이 남아 있습니다. 이전 세션이 만든 초안이 `backups/handoff-t23/README.md`에 있습니다(Git 밖 파일). **그대로 믿지 말고** 명령·경로·화면 문구를 실제 코드와 대조한 뒤 쓰세요. 설치·실행·종료·업데이트(백업 → `git pull` → `docker compose up --build -d`, 자동 마이그레이션과 `storage/backups/` 사본)·데이터 위치·백업/복원·보안 원칙·검사 명령·흔한 문제(Docker 꺼짐, 소켓 파일 오류와 폴더 이름 바꾸기, 3000번 포트 사용 중 → `.env`의 `WEB_PORT`, 업로드 거부와 "그래도 불러오기", SQL 거부 사유, 품질/내보내기 시간 한도 `.env` 값, `API_MEMORY_LIMIT`, 보관 되돌리기)·포함하지 않는 것·문서 목록을 담으세요.
2. **릴리스 점검표.** 초안 `backups/handoff-t23/release-checklist.md`를 검토해 `docs/release-checklist.md`로 넣고(README 문서 목록에 연결), 자동 검사로 확인되는 항목과 사람이 볼 항목(키보드 초점, "표로 보기", 오류 문구, 설정 화면 한도)을 구분하세요. 사람이 볼 항목은 실제로 브라우저(내장 브라우저나 Playwright)로 확인하고 결과를 적으세요.
3. **사용성 마무리(코드).**
   - 홈 화면의 "최근 실행" 카드가 아직 자리표시입니다(`apps/web/app/page.tsx`의 `UPCOMING_SECTIONS`). 실행 기록이 있어도 "아직 실행한 파이프라인이 없습니다"라고 잘못 말합니다. 초안: `backups/handoff-t23/apply_recent_runs.py`(API `GET /pipeline-runs?limit=` — 보관하지 않은 파이프라인의 최근 실행과 이름, `RecentRunOut`/`RecentRunListOut`, 테스트 1개를 `tests/test_pipeline_runs.py` 끝에 추가), `recent-runs.tsx`·`recent-runs.test.tsx`(웹 카드와 테스트, `lib/api/pipelines.ts`에 `listRecentRuns(limit, signal)` 추가 필요). 저장소 루트에서 `uv run --project apps/api python backups/handoff-t23/apply_recent_runs.py`처럼 실행하기 전에 내용을 읽고 현재 코드와 맞는지 확인하세요. API를 바꾸면 계약을 다시 만드세요.
   - `components/datasets/version-history.tsx`가 실행 상태 이름표를 따로 정의합니다(`RUN_STATUS_LABELS`). `lib/pipeline/runs.ts`의 것을 쓰도록 정리하세요.
   - 접근성 점검: 새 화면들(품질 진단, 내보내기, 출처, 버전 비교, 보관한 항목)의 표 캡션·라벨·초점 표시·`role="status"`/`alert`를 확인하세요.
4. **깨끗한 설치 검증(clean-install acceptance).** README에 쓴 명령만으로 빈 볼륨에서 설치·확인되는지 보이세요. 사용자 스택(3000번, 볼륨 `datacraft-studio_datacraft_storage`)을 건드리지 않으려면 테스트 프로젝트로 하세요: `scripts/release-check.ps1`(빈 볼륨에서 시작) + `scripts/backup-restore-check.ps1`. 3000번 스택을 최신 이미지로 다시 빌드하려면(`docker compose up --build -d`, 카탈로그가 0006까지 자동 마이그레이션되고 그 전에 사본이 생김) **먼저 사용자에게 물어보고**, 하기 전에 `scripts/backup.ps1`로 백업하세요.
5. 모든 검사 통과 후 `TASKS.md` T23 `[x]`, 커밋, `v1.0.0` 태그(로컬), 이 파일 갱신 커밋.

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

# 저장소 루트 (Docker 필요한 것은 모두 일회용 프로젝트 datacraft-e2e, 포트 3100)
powershell -ExecutionPolicy Bypass -File scripts/check-api-contract.ps1
powershell -ExecutionPolicy Bypass -File scripts/check-docs.ps1
powershell -ExecutionPolicy Bypass -File scripts/e2e.ps1
powershell -ExecutionPolicy Bypass -File scripts/backup-restore-check.ps1
powershell -ExecutionPolicy Bypass -File scripts/release-check.ps1
```

T22 시점 기준선: API pytest 1,775건 수집 — 1,774건 통과, 1건 skip(Windows 심볼릭 링크 권한), ruff·mypy 통과. 웹 Vitest 300건(24개 파일), lint·typecheck·build 통과. Playwright 스펙 21개(전체 실행 시 20개 통과, `demo-after-restart`는 재시작 단계에서 따로 통과). `backup-restore-check.ps1` 13항목, `release-check.ps1` 31항목(오프라인·스모크·전체 Playwright·재시작 후 보존) 모두 통과. 계약·문서 검사 통과. 벤치마크는 `docs/benchmarks/README.md`. `scripts/smoke-test.ps1`은 테스트 스택(3100)에서만 실행했습니다. 주의: 이 세션이 끝날 때 Docker Desktop이 다시 꺼져 있었습니다.

API를 바꾸면 반드시 계약을 다시 만드세요:

```powershell
# apps/api
uv run python -m app.openapi_export
# apps/web
npm run gen:api
```

## 주의사항 (이전 세션들에서 실제로 겪은 것)

**환경**

- Python 3.14(uv 관리, 인터프리터 다운로드 금지), Node 24, Docker 29.9.3. 개발 PC: Intel Core 7 150U, 15.7 GB.
- Docker Desktop은 꺼져 있는 경우가 많고, 세션 사이(사용량 한도로 멈춘 동안 포함)에 다시 꺼지기도 합니다. `docker info`가 실패하면(`failed to connect to the docker API at npipe:...dockerDesktopLinuxEngine`) `C:\Program Files\Docker\Docker\Docker Desktop.exe`를 실행하고 엔진이 뜰 때까지 기다리세요(1~2분).
- 과거에 Docker Desktop이 남은 소켓 파일 때문에 시작되지 않은 적이 있습니다. 같은 오류가 다시 나오면 사용자에게 알리고 승인받은 뒤 `%LOCALAPPDATA%\Docker\run`과 `%LOCALAPPDATA%\docker-secrets-engine` 폴더 이름을 바꾸세요. "Reset to factory defaults"는 금지입니다.
- **사용자 데이터 볼륨 `datacraft-studio_datacraft_storage`는 절대 삭제하지 마세요.** Docker 검증은 항상 별도 프로젝트 `datacraft-e2e`(포트 3100, 전용 볼륨)로 하세요. 테스트 볼륨 `datacraft-e2e_datacraft_storage`는 지워도 됩니다(스크립트들이 시작·끝에 지움).
- 3000번 포트의 기본 스택은 오래된 이미지입니다(T15 이전 빌드). 위 4번 참고.
- **테스트 볼륨 레이블:** `docker volume create`로 만든 볼륨에는 Compose 레이블이 없어 `down -v`가 지우지 않습니다. 그래서 한때 테스트 볼륨이 남아 다음 검사(데모의 `sales`가 `sales (2)`가 됨, 벤치마크 수치)에 섞였습니다. 지금은 `restore.ps1`이 레이블을 붙이고 검사 스크립트가 이름으로 지웁니다. 검사 전후 `docker volume ls`로 확인하는 습관을 들이세요.

**작업 도구**

- Bash 도구에서 heredoc으로 여러 줄 스크립트나 파일 내용을 넘기면, 본문에 따옴표·역슬래시가 섞여 있을 때 셸이 깨집니다. 여러 줄 수정은 Write 도구나 Python 스크립트로 하세요. Python `pathlib.write_text`는 Windows에서 CRLF로 씁니다. 저장소는 LF(`.ps1`만 CRLF)이므로 `write_bytes(s.encode())`나 `newline="\n"`을 쓰세요.
- **백그라운드로 API 전체 테스트를 돌리는 동안에는 `apps/api`의 코드, `alembic/versions/`, `tests/`를 고치지 마세요.** Docker 빌드(`up --build`)가 도는 동안에는 `apps/web`, `apps/api` 소스를 고치지 마세요(빌드 컨텍스트에 섞임).
- API 전체 테스트는 Docker 작업과 동시에 돌리면 15~25분 걸립니다(혼자면 7~10분). pytest는 `addopts = -q`라서 요약 줄이 안 나올 수 있습니다. 출력을 파일로 받아 진행 점(`.`, `s`, `F`, `E`)을 세거나 `-rfE`로 실패만 보세요.
- **Windows PowerShell 5.1 함정:** (1) `$ErrorActionPreference='Stop'`에서 네이티브 명령의 stderr를 리다이렉트(`2>$null`, `2>&1`, `*>`)하면 종료 오류가 됩니다 — 그 구간만 `'Continue'`로 바꾸세요. (2) `param()` 기본값에서 `$PSScriptRoot`가 비어 있습니다 — 본문에서 계산하세요. (3) 네이티브 인자 안의 큰따옴표가 사라집니다(`docker inspect --format '{{index .Labels "x"}}'` 실패) — `{{json .Labels}}` + `ConvertFrom-Json`을 쓰세요. (4) 함수 안에서 `& npx ...` 출력은 반환값에 섞입니다 — `| Out-Host`. (5) 중첩 `powershell -File ... *> file`의 로그는 UTF-16LE입니다. (6) BOM 없는 UTF-8 `.ps1`의 한글은 깨지므로 스크립트는 ASCII로 쓰세요.
- `docker compose port api 8000`은 공개되지 않은 포트에 대해 `:0`을 출력하고 종료 코드 0입니다.
- 웹에는 Prettier 검사가 없습니다. 기준은 ESLint와 `tsc`입니다. 웹 테스트는 jest-dom 매처가 없으므로 `toBeTruthy()`, `.textContent`, `getAttribute`로 단정하세요.

**라이브러리가 예상과 다르게 동작한 부분**

- FastAPI 0.162: `include_router`로 넣은 경로는 지연 마운트되어 `app.routes`에 보이지 않습니다. 경로 목록이 필요하면 `app.openapi()["paths"]`를 쓰세요(`test_security_sweep.py`).
- Next.js 16.4: `cacheComponents`가 켜져 있어 `useParams`/`usePathname`을 쓰는 컴포넌트는 `Suspense` 안에 있어야 합니다. 이전에 방문한 화면이 숨겨진 채 DOM에 남으므로 Playwright에서 같은 라벨이 두 번 잡힐 수 있습니다(`.filter({ visible: true })`). 대시보드의 "추가할 차트" 옵션은 `<차트 이름> · <종류>` 형식입니다.
- 생성된 TypeScript 타입에서는 기본값이 있는 스칼라 필드가 필수입니다. 테스트 객체에도 값을 채우세요.
- DuckDB 2.0: `quantile_cont`는 type 7 선형 보간(DECIMAL 입력은 반올림되므로 DOUBLE로 바꿔 계산), `GROUP BY`/`DISTINCT`/`EXCEPT ALL`은 NULL·NaN·±0을 같은 값으로 봄(Polars `unique`와 같음). Arrow 배치는 `cursor.sql(...).to_arrow_reader(n)`(배치 크기는 불규칙), 인터럽트는 읽는 중 `OSError`로 나옵니다. `BEGIN TRANSACTION READ ONLY`는 임시 테이블 생성을 막지 않습니다.
- Polars `write_csv`: 빈 문자열은 `""`, null은 빈 칸. `%.f`는 소수부가 0이면 생략. NaN·무한대가 있는 실수 열과 시간 열은 이 앱의 CSV 가져오기로 다시 읽으면 문자열이 됩니다.
- ruff는 한글을 2칸으로 셉니다. `assert a and b`는 PT018로 걸립니다.

**테스트 관례**

- 같은 파일을 다시 올리면 `DUPLICATE_DATA`(409)입니다. 반복 업로드 테스트는 `duplicate=allow`(`tests/test_pipelines.py`의 `import_sales`).
- 백엔드 테스트 클라이언트는 `tests/conftest.py`의 `client`. 한 테스트에서 `client`와 `bare_client`를 같이 쓰지 마세요.
- `GET /settings/limits` 응답을 통째로 비교하는 테스트(`tests/test_datasets_api.py`)와 `apps/web/lib/upload-validation.test.ts`의 `LIMITS`가 있습니다. 한도 필드를 추가하면 둘 다 고치세요.
- 새 테이블은 `tests/db/test_migrations.py`의 `CATALOG_TABLES`에 추가합니다. 마이그레이션 번호에 묶인 단정은 피하세요.
- 파이프라인 실행은 비동기입니다(`start`, `wait_for_run`, `run`).
- Playwright 데모(`demo.spec.ts`)는 빈 볼륨을 전제로 합니다(데이터셋 이름 `sales`, `products`, `매출 결합` 등). `e2e.ps1`과 `release-check.ps1`이 시작 전에 테스트 볼륨을 지웁니다. SQL 시간 제한 시나리오는 실제 15초를 기다립니다.

## 알려진 미완·후속 사항

- 저장 쿼리·쿼리 이력 없음(ADR-010), SQL 결과 직접 내보내기 없음(ADR-014).
- 데이터 물리 삭제 없음(보관과 되돌리기만, ADR-015). 내보낸 파일을 지우는 기능도 없음.
- 차트는 계열 하나뿐, 대시보드에 필터·표 위젯 없음. 차트는 데이터셋 버전에 고정.
- 홈 화면 "최근 실행" 카드는 자리표시(T23에서 처리 예정).
- 가져오기·품질 진단·내보내기는 요청 안에서 동기로 실행되며 취소 버튼이 없고 시간 한도로만 멈춥니다.
- 품질 진단: 고유값 개수·키 중복 없음, 날짜/날짜·시간 혼합은 형식 혼합으로 보지 않음(ADR-013).
- 오프라인 점검은 두 컨테이너의 외부 이름 해석·접속 차단과 브라우저 요청 차단으로 보입니다. 웹 컨테이너가 IP 주소로 직접 나가는 경로까지 막지는 않습니다(앱 코드에는 외부 요청이 없음).
- `scripts/smoke-test.ps1`은 테스트 스택(3100)에서만 실행했습니다. 3000번 스택은 오래된 이미지입니다.

지금 T23을 시작하세요.

---
