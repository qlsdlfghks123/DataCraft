# Claude Code 이어서 작업하기 프롬프트 (v1.1.0 이후 — 사용 흐름 개선 T30~T33)

DataCraft Studio는 `TASKS.md`의 T00~T29와 선택적 AI 도우미 T34~T39를 마치고 버전 **1.1.0**을 만들었습니다.
T34~T39는 브랜치 `feat/ai-assistant`에서 만들어 2026-11-24에 `main`으로 빨리 감기 병합했고(커밋 해시 그대로,
아래 커밋 목록), 결과 문서 커밋 `c571056`에 로컬 태그 `v1.1.0`이 있습니다(푸시하지 않음). 브랜치는 병합 뒤 지웠습니다.
다음 작업은 T30~T33(사용 흐름 개선)입니다. 새 Claude Code 세션에서 이어 갈 때 아래 `---` 사이의 내용을 그대로
붙여넣으세요. 현재 폴더는 DataCraft Studio 프로젝트 루트여야 합니다. 프로젝트 문서(AGENTS·PRD·ARCHITECTURE·TASKS·
GIT_COMMIT_PLAN·README와 이 파일)는 2026-11-24부터 모두 `docs/`에 있습니다.

---

당신은 이 저장소의 수석 소프트웨어 아키텍트이자 단독 구현 엔지니어입니다. DataCraft Studio **v1.1.0**은
`TASKS.md`의 T00~T29, T34~T39가 구현·커밋되어 있습니다. 사용자가 요청한 작업을 진행하세요. 요청이 없으면
**T30~T33을 `TASKS.md` 순서대로** 진행하세요. 새 작업은 `TASKS.md`에 T40부터 수용 기준·테스트와 함께 추가한 뒤
진행합니다. 큰 작업은 사용자가 정한 방식(`superpowers:subagent-driven-development`: Task마다 새 구현
서브에이전트, 별도 검토 서브에이전트, 마지막에 브랜치 전체 리뷰)을 쓸 수 있습니다. 서브에이전트에게는 이 파일의
"작업 규칙"·"주의사항"과 "실제 API 키를 입력·열람하지 않는다"는 규칙을 넘기고, 커밋·`TASKS.md` 체크는 이 세션이
diff와 테스트 로그를 직접 확인한 뒤 책임집니다.

## 먼저 할 일

1. `docs/AGENTS.md`, `docs/README.md`(특히 6절 "AI 도우미"),
   `docs/ARCHITECTURE.md`, `docs/TASKS.md`, `docs/decisions/ADR-009`·`ADR-010`·`ADR-016`~`ADR-019`,
   `docs/decisions/ADR-020-optional-ai-assistant.md`, `docs/reviews/2026-11-21-v1.0.1-post-review.md`,
   `docs/release-checklist.md`, `apps/api/README.md`, `apps/web/README.md`, 그리고 이 파일의 "주의사항"을 읽으세요.
   AI 도우미의 설계와 구현 계획은 `docs/superpowers/specs/2026-11-21-ai-assistant-design.md`,
   `docs/superpowers/plans/2026-11-21-ai-assistant.md`에 있습니다.
2. `git status --short`, `git branch`, `git tag`, `git log --oneline -12`로 저장소가 깨끗한지, `main`에 있는지,
   태그 `v1.1.0`(`c571056`)이 있는지 확인하세요. `backups/`, `logs/`는 Git 제외 폴더입니다.
3. 아래 "검사 명령"으로 기준선을 확인한 뒤 작업을 시작하세요.
4. 원칙 문서(AGENTS·PRD·ARCHITECTURE)는 ADR-020으로 이미 고쳐져 있습니다. 핵심 기능은 외부 서비스 없이 동작하고,
   예외는 `ai-relay`를 통한 OpenAI 호출 하나뿐입니다. 이 경계를 넓히는 변경은 하지 마세요.

## 작업 규칙

- 반복 승인을 요청하지 말고 자율적으로 진행하세요. 단, 데이터 삭제·위험한 시스템 작업·권한이 필요한 작업은
  반드시 먼저 확인받으세요.
- 실행하지 않은 검사를 통과했다고 쓰지 마세요. 실행 못 한 검사는 NOT RUN과 이유를 남기세요.
- 핵심 기능은 외부 LLM API·클라우드·텔레메트리·외부 요청 없이 동작합니다. 예외는 하나뿐입니다(ADR-020):
  Compose 프로필 `ai`로 켜는 AI 도우미가 데이터 없는 `ai-relay` 컨테이너를 통해서만 OpenAI를 부릅니다(ADR-020).
  API 컨테이너는 계속 인터넷과 끊겨 있어야 합니다.
- **실제 OpenAI API 키는 입력하거나 읽지 마세요.** 키는 사용자가 `.env`에 직접 넣습니다. 테스트는 가짜 전송·가짜
  서버만 쓰고 실제 OpenAI를 부르지 않습니다(테스트용 값 `test-key-not-secret`만 사용).
- UI 문구는 한국어, 코드 식별자와 커밋 메시지는 영어입니다. 사용자에게 하는 보고도 한국어로 하세요.
- 커밋 메시지 끝에는 실제로 작업한 모델 이름으로 `Co-Authored-By: Claude <모델> <noreply@anthropic.com>`을
  붙입니다(T00~T22는 Fable 5.2, T23~T29는 Opus 5.5, T34~T39는 서브에이전트 구현을 컨트롤러가 검토·커밋).
- 진행 보고 형식: `Task / 구현사항 / 테스트 결과 / Git commit hash / 다음 Task`.
- 설계를 문서와 다르게 정하면 `docs/decisions/ADR-0xx-*.md`에 근거를 남기고 `ARCHITECTURE.md`의 ADR 목록에
  한 줄을 추가하세요(다음 번호는 **ADR-021**).
- 버그를 고치면 회귀 테스트를 함께 넣으세요. 원격 push는 요청받기 전까지 하지 마세요.

## 현재 상태

| Task | 내용 | 커밋 |
|---|---|---|
| T00~T11 | 저장소·셸·API·Compose·카탈로그·업로드·파싱·DuckDB·데이터셋 화면·복구·Polars 노드·실행 (MVP) | `9768c40` … `0f8e71e` |
| T12~T14 | React Flow 편집기, DAG 검증, 확장 노드·백그라운드 실행기 | `03dd514`, `708d59a`, `5543ff7` |
| T15~T18 | SQL 보안 게이트·SQL Studio·차트·대시보드 | `8058d60`, `9808839`, `def5339`, `0f211a5` |
| T19~T21 | 품질 진단(ADR-013)·내보내기(ADR-014)·출처·버전 비교·보관 되돌리기·백업/복원(ADR-015) | `a845962`, `1d3a046`, `7b12d7a` |
| T22 | PRD 데모 E2E·오프라인/재시작 릴리스 점검·보안 스윕·100k×20 벤치마크 | `de552c5` |
| T23 | `.env` 설정 전달 수정, 홈 "최근 실행", 버전 1.0.0, 대시보드 표 보기·노드 초점 수정, README·릴리스 점검표·ADR-016 | `000089f`, `358609a`, `3eb59bf`, `1f9cd58`, `4c40228`, `c3f3e5e`, `91ddf11` |
| T24 | 바탕화면 바로 가기: `scripts/open-app.ps1`(Docker Desktop·앱 자동 시작, 진행 창, Edge 앱 창), `scripts/create-shortcut.ps1` | `557e1bd` |
| (계획) | 검토 보고서 후속 T25~T33 등록 | `0693508` |
| T25 | 숫자 정밀도: 자료형 `decimal`, 정확한 차트 합계와 정확한 값 표시, SQL DECIMAL 보존(ADR-017) | `a6a675c` |
| T26 | 편집 보호: 브라우저 초안·복구, 이탈 확인, 노드 삭제 실행 취소, 행 수 차트가 "저장 안 됨"으로 보이던 버그(ADR-018) | `b18f2eb` (+ 테스트 경쟁 수정 `784b7df`) |
| T27 | 차트 미리보기: 데이터를 그 데이터를 만든 설정과 함께 그림 | `a7c090b` |
| T28 | 긴 작업: 가져오기 시간 한도·동시 실행 1개, 파이프라인 원본 읽기·결합 행 수 계산 취소, 화면의 취소 가능 단계 구분(ADR-019) | `1f4041b` |
| T29 | 버전 1.0.1, 릴리스 점검표 정리, 점검 결과, 태그 `v1.0.1` | `dbb9d37` + 결과 문서 커밋 |
| (검토) | v1.0.1 사후검토(`docs/reviews/`), README의 ADR 범위 수정 | `6d2762b` |
| (계획) | AI 도우미 설계·구현 계획, `TASKS.md` T34~T39·`GIT_COMMIT_PLAN.md` 등록 | `771df97`까지 |
| T34 | 원칙 문서: ADR-020(선택적 외부 AI 도우미, ADR-002 대체), AGENTS·PRD·ARCHITECTURE·README 정리 | `8c62705` |
| T35 | `ai-relay` 서비스(OpenAI Responses API 중계, 데이터 없음)와 Compose 프로필 `ai`(tmpfs, 내부 네트워크 `ai_link`) | `766292b`, `6266c3f` |
| T36 | API `/assistant/*`(상태·SQL·파이프라인·보낼 내용 보기), 프롬프트 만들기, 제안 검증 | `1debf34`, `dc5c688` |
| T37 | SQL Studio의 AI 도우미 창, 설정 화면 "AI 도우미" 상태 | `21af3f2` |
| T38 | 파이프라인 편집기의 도우미 창, 그래프 제안 적용과 한 번의 실행 취소 | `4619de5` |
| T39 | 가짜 OpenAI 서버 E2E·`release-check.ps1` AI 단계(`0a051c5`), README "AI 도우미" 절·릴리스 점검표·버전 1.1.0 | `0a051c5`, `af8fccc` + 결과 문서 커밋, 태그 `v1.1.0` |

태그: `v0.1.0-foundation`, `v0.2.0-datasets`, `v0.3.0-mvp`, `v0.5.0-pipelines`, `v0.8.0-analytics`,
`v1.0.0`(`91ddf11`), `v1.0.1`(T29 결과 문서 커밋), `v1.1.0`(결과 문서 커밋에 붙음). 모두 로컬에만 있고 푸시하지 않았습니다. 마이그레이션은
`0006`까지(T25~T28, T34~T39는 마이그레이션 없음), ADR은 020까지 있습니다.

### T25~T29에서 생긴 것

- **자료형 `decimal`**(정밀 소수, `DECIMAL(38, s)`): `parsing.py`의 `_infer_number`(유효숫자 15자리 규칙,
  경고 `DECIMAL_KEPT`·`FLOAT_PRECISION_REDUCED`), `analytics_store.duckdb_column_type`, `nodes.py`의
  `dtype_matches`·`TableSchema.matches`·`_decimal_literal`·`_key_casts`(결합 키 소수 자릿수 맞춤). 자료형이 들어가는
  목록(웹 `COLUMN_TYPE_LABELS`, 차트 `NUMERIC`, 파이프라인 `parseLiteral`)은 `ColumnType` 유니언이 바뀌면
  타입 검사가 찾아 줍니다.
- **차트 응답**: `values`(그리는 실수)와 `exact_values`/`exact_points`(정수·정밀 소수의 정확한 문자열),
  `approximate`. 웹은 `lib/charts/option.ts`의 `displayValue`·`formatExact`로 표·툴팁에 정확한 값을 보입니다.
  차트 설정 비교는 반드시 `lib/charts/model.ts`의 `configKey`(서버의 `column: null`과 폼의 생략을 같게 봄).
- **편집 보호**: `lib/drafts.ts`(localStorage 키 `datacraft:draft:<kind>:<id|new>`), `lib/use-draft.ts`,
  `components/unsaved-changes.tsx`(`LeaveGuard`, `DraftNotice`, `leavingHref`), `components/pipelines/undo.ts`.
  "변경 버리고 이동"은 초안을 지우고 편집기 상태도 저장된 내용으로 되돌립니다(Cache Components가 화면을 보존하므로).
- **미리보기 일치**: `useApiQuery`의 `data`는 이전 키의 것일 수 있습니다. 데이터와 props를 섞지 말고, fetcher가
  요청 입력을 함께 돌려주게 하세요(`chart-builder.tsx`의 미리보기, 대시보드 `WidgetChart`).
- **긴 작업**: 설정 `DATACRAFT_IMPORT_TIMEOUT_SECONDS`(240), `DATACRAFT_IMPORT_MAX_CONCURRENT`(1) — `Settings`,
  `.env.example`, `compose.yaml` 세 곳과 `/settings/limits`(웹 설정 화면, 테스트 `LIMITS` 두 곳)에 있습니다.
  `imports.py`의 `ImportGate`·`ImportClock`, `analytics_store._stopper`(DuckDB 문장을 시간·checkpoint로 중단),
  `create_table(timeout_seconds=)`, `read_frame(checkpoint=)`, `nodes.collect_stoppable`, `join_row_count(…, checkpoint)`.
- 버전 1.0.1: `apps/api/app/__init__.py`, `pyproject.toml`, `uv.lock`, `openapi.json`(info), `apps/web/package.json`,
  `package-lock.json`(3·9행).

### T23에서 생긴 것

- `GET /pipeline-runs?limit=`: 보관하지 않은 파이프라인의 최근 실행과 이름(`RecentRunListOut`). 홈 화면
  `components/recent-runs.tsx`. 실행 상태 이름은 어디서나 `lib/pipeline/runs.ts`(`RUN_STATUS_LABELS`,
  `runStatusLabel`).
- `compose.yaml`이 `DATACRAFT_PIPELINE_TIMEOUT_SECONDS`, `DATACRAFT_PIPELINE_MAX_JOIN_ROWS`,
  `DATACRAFT_ANALYTICS_MAX_TEMP_MB`를 전달하지 않던 버그 수정. `apps/api/tests/test_deployment_config.py`가
  `.env.example`·`compose.yaml`·`Settings`의 이름과 기본값을 맞춰 봅니다. **설정을 추가하면 세 곳 모두에
  넣으세요.** 저장 위치와 허용 Host/Origin은 `compose.yaml`이 정하며 `.env.example`에 없습니다.
- 버전 1.0.0: `apps/api/app/__init__.py`, `pyproject.toml`, `uv.lock`, `openapi.json`(info), `apps/web/package.json`,
  `package-lock.json`. 설정 화면 "서비스 상태"에 보입니다.
- 대시보드 타일에서 "표로 보기"를 열면 차트가 192px 이상을 유지하고 타일이 스크롤됩니다
  (`dashboard-editor.tsx`, `[:has(>details[open])>&]:min-h-48`).
- 파이프라인 노드 카드에 키보드 초점 표시(`node-card.tsx`, `[[data-id]:focus-visible>&]:ring-3`).
- `docs/release-checklist.md`: 자동 검사·깨끗한 설치·사람이 볼 항목과 점검 결과(5절 v1.1.0, 6절 v1.0.1, 7절 v1.0.0).
- `docs/decisions/ADR-016-v1-release-scope.md`: PRD와 다른 점 목록.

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

v1.1.0 기준선(2026-11-24, 최종 코드 `af8fccc`): API pytest 2,036건 통과, 1건 skip(Windows 심볼릭 링크 권한), 6분
25초. ruff format·ruff check·mypy 통과. 웹 Vitest 494건(37개 파일), lint·typecheck·build 통과. e2e
`tsc --noEmit`, `check-api-contract.ps1`, `check-docs.ps1`, `git diff --check` 통과. Docker 검사(최종 코드):
`release-check.ps1` 통과(PASS 72줄, Playwright 26개 통과·3개 건너뜀, AI 단계 포함), `e2e.ps1` 26개 통과·3개
건너뜀, `backup-restore-check.ps1` 13/13 통과, 깨끗한 설치(도우미 끔, 버전 1.1.0, `assistant/status`가 `off`, 중계
컨테이너 없음) 통과. 결과는 `docs/release-checklist.md` 5절, 원본 로그는 `logs/t39/final-*.log`(Git 제외). 이전
기준선(v1.0.1): pytest 1,875 통과, Vitest 363.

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
- Docker Desktop은 꺼져 있는 경우가 많습니다. `docker info`가 실패하면(`failed to connect to the docker API at
  npipe:...dockerDesktopLinuxEngine`) `C:\Program Files\Docker\Docker\Docker Desktop.exe`를 실행하고 1~2분
  기다리세요. 켜지면 사용자 스택(3000번)도 `restart: unless-stopped`로 함께 올라옵니다.
- 과거에 Docker Desktop이 남은 소켓 파일 때문에 시작되지 않은 적이 있습니다. 같은 오류가 다시 나오면 사용자에게
  알리고 승인받은 뒤 `%LOCALAPPDATA%\Docker\run`과 `%LOCALAPPDATA%\docker-secrets-engine` 폴더 이름을 바꾸세요.
  "Reset to factory defaults"는 금지입니다.
- **사용자 데이터 볼륨 `datacraft-studio_datacraft_storage`는 절대 삭제하지 마세요.** Docker 검증은 항상 별도
  프로젝트 `datacraft-e2e`(포트 3100, 전용 볼륨)로 하세요. 테스트 볼륨 `datacraft-e2e_datacraft_storage`는 지워도
  됩니다(스크립트들이 시작·끝에 지움). 검사 전후 `docker volume ls`로 확인하세요.
- **3000번 사용자 스택은 2026-11-21에 사용자 승인을 받아 v1.0.1로 올렸습니다**(그 전 v1.0.0, 2026-11-16).
  직전 백업은 `backups\datacraft-datacraft-studio-20261121-151953.tar.gz`(체크섬 확인). 올리기 전후로 데이터셋·
  파이프라인·실행 기록·차트·대시보드·보관 목록의 API 응답이 같았고, 차트 데이터는 새 필드(`exact_values`,
  `approximate`)만 늘었습니다(`logs/live-update/`). 다시 올릴 때도 먼저 사용자에게 묻고 `scripts/backup.ps1` 뒤
  `docker compose up --build -d`. v1.0.1은 마이그레이션이 없고, 기존 데이터셋 버전의 자료형은 바뀌지 않습니다
  (새로 불러오는 파일에만 정밀 소수 규칙 적용).
- 3000번 스택은 2026-11-24에 사용자 승인을 받아 v1.1.0으로 올렸습니다. 직전 백업은
  `backups\datacraft-datacraft-studio-20261124-213122.tar.gz`(체크섬 확인). 올리기 전후로 목록·상세 API 응답이 같았고
  버전만 바뀌었습니다(`logs/live-update-v1.1.0/`). `.env`에 도우미 줄이 없어 도우미는 꺼져 있습니다. 켜려면 사용자가
  `.env`에 `COMPOSE_PROFILES=ai`와 키를 직접 넣고 `docker compose up --build -d`(README 6절).
- 사용자는 바탕화면 "DataCraft Studio" 아이콘(T24, `scripts/open-app.ps1`)으로 앱을 엽니다. 아이콘은 Docker
  Desktop과 멈춘 컨테이너를 켜지만 컨테이너를 새로 만들지 않습니다. 실험할 때는
  `-Project datacraft-e2e -Port 3100 -NoWindow`를 쓰세요.
- 이미지 이름은 `compose.yaml`에 고정(`datacraft-studio/api:local`, `web:local`)이라 테스트 프로젝트를
  빌드해도 같은 태그가 바뀝니다. 이미 떠 있는 3000번 컨테이너는 원래 이미지 ID로 계속 돕니다.
- **저장소를 다른 폴더로 clone해 검사할 때도 `compose.yaml`의 `name: datacraft-studio` 때문에 `-p` 없이
  `docker compose`를 실행하면 사용자 프로젝트·볼륨을 씁니다.** 항상 `-p datacraft-e2e`를 주세요.

- Docker Desktop은 첫 실행에서 업데이트 확인 중에 종료됐다가 다시 뜨는 경우가 있습니다. `docker info`가 한 번
  실패해도 몇 분 안에 응답하는지 다시 보세요.
- **Compose 오버레이(`-f`)의 상대 경로는 오버레이 파일 위치가 아니라 프로젝트 디렉터리(첫 `-f` 파일의 위치)
  기준입니다.** `tests/e2e/ai.compose.yaml`에서도 `./tests/e2e/fake-openai`처럼 씁니다(`config`로 확인).
- **프로필이 꺼진 서비스는 orphan이 아닙니다.** `docker compose up -d --remove-orphans`는 `ai-relay`를 지우지 않습니다.
  끄려면 `.env`의 두 줄을 지운 뒤 `docker compose rm --stop --force ai-relay`(서비스 이름을 주면 프로필 없이도 됨),
  `docker compose up -d`. 테스트 정리의 `down -v`는 `--profile ai`와 오버레이를 함께 줘야 중계·가짜 서버까지 지웁니다.
- API 이미지의 `VOLUME ["/app/storage"]` 때문에 **그 이미지를 쓰는 서비스는 덮지 않으면 익명 볼륨을 받습니다.**
  `ai-relay`는 `/app/storage`와 `/tmp`에 tmpfs를 둬서 볼륨이 없습니다(`docker inspect`의 `.Mounts`가 비어야 함,
  릴리스 점검 6단계가 확인). 같은 이미지를 쓰는 서비스를 더하면 같은 처리를 하세요.
- **테스트 스크립트는 `COMPOSE_PROFILES`를 직접 정해 둡니다**(`release-check.ps1`·`e2e.ps1`·`backup-restore-check.ps1`이
  어떤 서비스도 쓰지 않는 이름으로 덮어씀). 사용자의 `.env`에 `COMPOSE_PROFILES=ai`와 실제 키가 있어도 테스트
  스택에 중계와 키가 따라 들어가지 않게 하려는 것입니다. 새 Docker 검사 스크립트를 만들면 같은 보호를 넣으세요.
- `--profile ai`로 켠 스택을 `up -d`로만 시작하면 이미지가 없을 때 Docker Hub에서 받으려는 시도(`pull access
  denied`)가 먼저 나옵니다. 사용자 안내는 항상 `docker compose up --build -d`.

**작업 도구**

- Bash 도구에서 heredoc으로 여러 줄 스크립트나 파일 내용을 넘기면, 본문에 따옴표·역슬래시가 섞여 있을 때
  셸이 깨집니다. **T25~T28에서 실제로 `\\`가 `\`로, `\d`가 `d`로 바뀌어 정규식이 망가졌고, 작은따옴표 안의
  아포스트로피(`server's`)가 `node -e '…'`를 끊었습니다.** 여러 줄 수정은 Write/Edit 도구로 하거나, 스크립트를
  Write로 스크래치 폴더에 쓴 뒤 실행하세요. Python `pathlib.write_text`는 Windows에서 CRLF로 씁니다. 저장소는
  LF(`.ps1`만 CRLF)이므로 `write_bytes(s.encode())`나 `newline="\n"`. 수정 뒤에는 바뀐 줄을 `grep`으로 확인하세요.
- 시스템 Python(3.8)이 PATH에 있습니다. 저장소 스크립트는 `uv run --project apps/api python …`으로 돌리세요.
- **백그라운드로 API 전체 테스트를 돌리는 동안에는 `apps/api`의 코드, `alembic/versions/`, `tests/`를 고치지
  마세요.** Docker 빌드(`up --build`)가 도는 동안에는 `apps/web`, `apps/api` 소스를 고치지 마세요.
- API 전체 테스트는 Docker 작업과 동시에 돌리면 20분 이상 걸립니다(혼자면 7~10분). 출력을 파일로 받아 진행
  점(`.`, `s`, `F`, `E`)을 세거나 `-rfE`로 실패만 보세요(`addopts`에 `-q`가 있어 `-q`를 더 주면 요약 줄이 안 나옴).
  **웹 빌드·Docker와 동시에 돌리면 `test_crash_recovery`의 자식 프로세스가 120초 시간 초과로 실패할 수 있습니다**
  (T25에서 겪음, 단독 재실행에서 통과). 무거운 검사는 하나씩 돌리세요.
- 커밋을 기능별로 나눌 때 한 파일의 일부만 담아야 하면(`git add -p`는 대화형이라 못 씀) 원하는 내용을
  `git hash-object -w --stdin`으로 쓰고 `git update-index --cacheinfo`로 스테이징하세요.
- **Windows PowerShell 5.1 함정:** (1) `$ErrorActionPreference='Stop'`에서 네이티브 명령의 stderr를
  리다이렉트하면 종료 오류가 됩니다 — 그 구간만 `'Continue'`. (2) `param()` 기본값에서 `$PSScriptRoot`가
  비어 있습니다. (3) 네이티브 인자 안의 큰따옴표가 사라집니다 — `{{json .Labels}}` + `ConvertFrom-Json`.
  (4) 함수 안에서 `& npx ...` 출력은 반환값에 섞입니다 — `| Out-Host`. (5) 중첩 `powershell -File ... *> file`의
  로그 인코딩은 환경에 따라 다릅니다(T23에서는 BOM 있는 UTF-8) — `grep -a`로 읽으세요. (6) BOM 없는 UTF-8
  `.ps1`의 한글은 깨지므로 스크립트는 ASCII로 쓰세요. 사용자에게 보일 한글 문장이 필요하면
  `open-app.ps1`처럼 UTF-8 JSON(`open-app.messages.json`)에 두고 `Get-Content -Encoding UTF8 | ConvertFrom-Json`.
- Edge가 이미 떠 있으면 `msedge --app=...`은 기존 프로세스에 창을 넘깁니다. 앱 창이 떴는지는 프로세스 명령줄이
  아니라 창 제목(EnumWindows)으로 확인하세요. 일반 Edge 창 제목에는 "- Microsoft Edge"가 붙고 앱 창에는 없습니다.
- `docker compose port api 8000`은 공개되지 않은 포트에 대해 `:0`을 출력하고 종료 코드 0입니다.
- 웹에는 Prettier 검사가 없습니다. 기준은 ESLint와 `tsc`입니다. 웹 테스트는 jest-dom 매처가 없으므로
  `toBeTruthy()`, `.textContent`, `getAttribute`로 단정하세요.
- 내장 브라우저로 화면을 볼 때: 데스크톱 기준이므로 `resize_window`로 1366×850을 주세요(턴이 끝나면
  풀림). 창이 가려지면 스크린샷이 시간 초과되니 `focusin` 기록 같은 JS 검사로 대신하세요. 이전에 연 화면이
  숨겨진 채 DOM에 남아 `get_page_text`가 엉뚱한 `<main>`을 읽을 수 있습니다.

**라이브러리가 예상과 다르게 동작한 부분**

- FastAPI 0.162: `include_router`로 넣은 경로는 `app.routes`에 보이지 않습니다. `app.openapi()["paths"]`를 쓰세요.
- Next.js 16.4: `cacheComponents`가 켜져 있어 `useParams`/`usePathname`을 쓰는 컴포넌트는 `Suspense` 안에
  있어야 합니다. 이전에 방문한 화면이 숨겨진 채 DOM에 남으므로 Playwright에서 같은 라벨이 두 번 잡힐 수
  있습니다(`.filter({ visible: true })`).
- **Tailwind 4 임의 변형에서 `_`는 공백입니다.** `[.react-flow__node:focus-visible_&]`는 `.react-flow node`가
  되어 아무것도 맞지 않습니다. 밑줄이 없는 선택자(`[[data-id]:focus-visible>&]`)를 쓰거나 `\_`로 이스케이프하고,
  빌드한 CSS(`.next/static/chunks/*.css`)에서 규칙이 생겼는지 확인하세요.
- React Flow 스타일시트는 포커스된 노드의 외곽선을 지우고(`.react-flow__node.selectable:focus-visible`) 기본
  노드 종류에만 표시를 줍니다. 사용자 정의 노드는 직접 초점 표시를 해야 합니다.
- 생성된 TypeScript 타입에서는 기본값이 있는 스칼라 필드가 필수입니다. 테스트 객체에도 값을 채우세요. **기본값이 있는
  리스트 필드는 반대로 선택 항목이 됩니다**(예: `settings_changed?: string[]`) — 읽을 때 `?? []`.
- DuckDB 2.0: `quantile_cont`는 type 7 선형 보간, `GROUP BY`/`DISTINCT`/`EXCEPT ALL`은 NULL·NaN·±0을 같은
  값으로 봄. Arrow 배치는 `cursor.sql(...).to_arrow_reader(n)`, 인터럽트는 읽는 중 `OSError`.
  `BEGIN TRANSACTION READ ONLY`는 임시 테이블 생성을 막지 않습니다.
- Polars `write_csv`: 빈 문자열은 `""`, null은 빈 칸. NaN·무한대가 있는 실수 열과 시간 열은 이 앱의 CSV
  가져오기로 다시 읽으면 문자열이 됩니다.
- ruff는 한글을 2칸으로 셉니다. `assert a and b`는 PT018로 걸립니다.
- Polars 2.1 `Decimal`: 결합 키는 소수 자릿수까지 같아야 합니다(`_key_casts`). 문자열을 작은 자릿수의
  `Decimal`로 `cast`하면 **반올림**합니다(가장 긴 소수 자릿수를 쓰세요). `fill_null(Decimal)`은 자릿수를 넓힙니다.
  합계가 38자리를 넘으면 `ComputeError`(감싸지 않음). Python `str(Decimal)`은 `1E-7`처럼 지수 표기가 되므로
  `format(value, "f")`.
- DuckDB: `sum(BIGINT)`는 HUGEINT, `sum(DECIMAL(38,s))`는 넘치면 `OutOfRangeException`. 문장이 인터럽트되면
  트랜잭션은 `ROLLBACK`만 받습니다(`unregister`도 실패하므로 `contextlib.suppress`).
- React 19 ESLint(`react-hooks`): effect 안의 동기 `setState`(`set-state-in-effect`)와 컴포넌트 밖 변수 재대입
  (`globals`)이 오류입니다. 저장소 읽기처럼 마운트 뒤 한 번 할 일은 `setTimeout(…, 0)` 콜백에서 하세요.
- Next.js `cacheComponents`가 보존한 숨겨진 화면은 effect가 해제됩니다(이탈 확인 리스너도 꺼짐). 다시 보이면
  상태는 그대로이므로 "버리기"는 상태도 되돌려야 합니다.
- Playwright `page.reload()`에서 `beforeunload` 대화상자는 기본으로 닫혀(머무름) 새로고침이 안 됩니다.
  `page.on("dialog", d => d.accept())`. 웹 단위 테스트의 파일 선택은 `userEvent.upload`(직접 `files` 배열을
  넣으면 `files.item`이 없음). `vitest.setup.ts`가 테스트마다 `localStorage`를 비웁니다.

**테스트 관례**

- 같은 파일을 다시 올리면 `DUPLICATE_DATA`(409)입니다. 반복 업로드 테스트는 `duplicate=allow`.
- 백엔드 테스트 클라이언트는 `tests/conftest.py`의 `client`. 한 테스트에서 `client`와 `bare_client`를 같이 쓰지
  마세요.
- `GET /settings/limits` 응답을 통째로 비교하는 테스트(`tests/test_datasets_api.py`)와
  `apps/web/lib/upload-validation.test.ts`의 `LIMITS`가 있습니다. 한도 필드를 추가하면 둘 다 고치세요.
- 새 테이블은 `tests/db/test_migrations.py`의 `CATALOG_TABLES`에 추가합니다.
- 파이프라인 실행은 비동기입니다(`start`, `wait_for_run`, `run`).
- Playwright 스펙들은 한 실행에서 순서대로 같은 볼륨을 씁니다. "최근 N개" 같은 목록은 다른 스펙의 데이터가
  섞이므로 그 데이터를 만든 바로 뒤에 확인하세요(`demo.spec.ts`의 홈 "최근 실행" 확인처럼).
- `demo.spec.ts`는 빈 볼륨을 전제로 합니다. SQL 시간 제한 시나리오는 실제 15초를 기다립니다.

## AI 도우미에 대해 알아 둘 것 (T34~T39, ADR-020)

- **구조:** 브라우저 → `web` → `api` → (내부 네트워크 `ai_link`) → `ai-relay` → OpenAI. 중계만 인터넷으로 나가는
  네트워크(`ai_egress`)에 있고 데이터 볼륨이 없습니다(tmpfs, 읽기 전용 파일 시스템). `api`는 계속 인터넷에 못 나가고
  `web`은 중계에 못 갑니다. 키 `OPENAI_API_KEY`는 중계 컨테이너 환경에만 있습니다(브라우저·api·web·로그·백업·화면에 없음).
- **켜기:** 저장소 루트 `.env`에 `COMPOSE_PROFILES=ai`와 `OPENAI_API_KEY=<사용자 키>`를 적고 `docker compose up --build -d`.
  **끄기:** 두 줄을 지우고 `docker compose rm --stop --force ai-relay`, 그다음 `docker compose up -d`. 바탕화면 실행기
  (`open-app.ps1`)와 `backup.ps1`은 `.env`를 따르며 중계가 있어도 그대로 동작합니다(Task 9에서 확인). 설정 화면의
  "AI 도우미" 상태: `꺼짐` / `API 키 없음` / `연결됨 (모델)`. 사용자 설명은 README 6절. **키는 사용자가 `.env`에 직접
  넣습니다. 열람·입력·로그 출력 금지.**
- **API:** `GET /assistant/status`, `POST /assistant/sql`, `/assistant/pipeline`, 같은 경로의 `…/context-preview`.
  AI의 답(SQL, 그래프)은 신뢰하지 않는 입력으로 사람이 쓴 것과 같은 SQL 게이트·`PipelineGraph`·`analyze_graph`를 거치며
  서버가 유효성을 정합니다. 저장·실행은 사용자 동작으로만. 보내는 것: 데이터셋 이름·행 수·열 이름·자료형, 사용자의
  SQL·그래프(필터 값 포함), 질문, 최근 대화. 보내지 않는 것: 행·미리보기·쿼리 결과·품질 진단 값·파일 경로·물리 테이블 이름.
  OpenAI 요청은 `store: false`. 로그에는 질문·맥락·답·SQL·키를 쓰지 않습니다(테스트가 확인).
- **설정:** 중계 설정은 `RelaySettings`(`apps/api/app/ai_relay/config.py`), api 쪽은 `Settings.ai_*`. `.env.example`·`compose.yaml`·설정
  클래스 세 곳을 `test_deployment_config.py`가 맞춰 봅니다(릴레이 변수는 `ai-relay` 블록 기준).
- **모델:** 기본 `gpt-5.4-mini`(질문 한 번 약 $0.014). `DATACRAFT_AI_MODEL`로 바꿉니다. `gpt-5-mini`·`gpt-5-nano`는
  OpenAI가 **2026-12-11 종료 예정**이니 새로 쓰지 마세요. 지원 목록은 OpenAI 문서에서 다시 확인하세요.
- **테스트:** 단위·통합은 가짜 전송(`MockTransport`)만 씁니다. E2E는 `tests/e2e/ai.compose.yaml`의 가짜 OpenAI 서버
  (`tests/e2e/fake-openai/server.mjs`)와 `DATACRAFT_E2E_AI=1`(`assistant.spec.ts`)로, 키는 `test-key-not-secret`뿐입니다.
  실제 OpenAI는 어떤 검사도 부르지 않습니다.
- **원격 저장소 없음·백업이 같은 디스크**(사후검토 R1)는 여전히 사용자에게 권고할 사항입니다.

## 알려진 미완·후속 사항 (ADR-016~019, `TASKS.md` T30~T39)

- 다음 작업(`TASKS.md`): T30 파이프라인 시작 안내, T31 품질 진단 요약·정리 연결, T32 형변환·문자 정리·계산열 노드와 가져오기
  미리보기(XLSX 시트 선택 포함), T33 SQL 결과 내보내기·저장 쿼리·저장 공간 정보.
- 저장 쿼리·쿼리 이력 없음(ADR-010), SQL 결과 직접 내보내기 없음(ADR-014) — T33.
- 데이터 물리 삭제 없음(보관과 되돌리기만, ADR-015). 내보낸 파일을 지우는 기능도 없음.
- 차트는 계열 하나뿐, 대시보드에 필터·표 위젯 없음. 차트는 데이터셋 버전에 고정.
- 가져오기는 업로드가 끝난 뒤 취소할 수 없고 시간 한도(240초)로 멈춤. 파일 읽기 한 번은 중간에 끊지 못함.
  품질 진단·내보내기도 시간 한도로만 멈춤(ADR-019).
- JSON의 숫자는 읽을 때 64비트 실수(ADR-017). 실수 ↔ 정밀 소수 형변환 노드 없음(T32).
- 실행 취소는 파이프라인 노드·연결 삭제에만 있음(ADR-018).
- 품질 진단: 고유값 개수·키 중복 없음, 날짜/날짜·시간 혼합은 형식 혼합으로 보지 않음(ADR-013).
- `GET /pipeline-runs`에는 페이지 이동이 없음(홈 화면용 최근 목록).
- 오프라인 점검은 두 컨테이너의 외부 이름 해석·접속 차단과 브라우저 요청 차단으로 보입니다. 웹 컨테이너가
  IP 주소로 직접 나가는 경로까지 막지는 않습니다(앱 코드에는 외부 요청이 없음). AI 도우미를 켠 스택에서도 api의
  인터넷 경로는 없다는 것을 릴리스 점검 6단계가 IP 직접 접속으로 확인합니다.
- AI 도우미는 제안만 하며 실제 OpenAI 키로 하는 질문 한 번은 사용자가 직접 확인해야 합니다(릴리스 점검표 4절 9번,
  개발 도구는 키를 쓰지 않음). 사용하는 3000번 스택은 v1.1.0이며 도우미는 꺼져 있습니다. 도우미를 켜는 것은
  사용자가 `.env`에 키를 넣은 뒤 `docker compose up --build -d`입니다.
- 도우미 대화 기록은 이 브라우저의 `sessionStorage`에만 있고(서버 저장 없음), 스트리밍·취소 시 요금 방지·여러 모델 비교는
  없습니다. `include_columns`를 꺼도 결합 관련 검증 문장에 열 이름이 들어갈 수 있습니다(Task 4 검토 메모).
- 바탕화면 아이콘은 Edge 앱 창일 뿐이고 실제로는 localhost에 접속합니다. Docker 없는 설치형 데스크톱 앱
  (Electron 등)은 검토만 했습니다: API가 Windows에서 그대로 돌고 웹은 Node만 있으면 되므로 가능하지만,
  패키징·보안 경계(Docker 격리 대체)·백업과 검사 스크립트·AGENTS/PRD 범위를 바꾸는 큰 작업입니다.

---
