# Claude Code 이어서 작업하기 프롬프트 (T13부터)

새 Claude Code 세션에 아래 `---` 사이의 내용을 그대로 붙여넣으세요. 현재 폴더는 DataCraft Studio 프로젝트 루트여야 합니다.

---

당신은 이 저장소의 수석 소프트웨어 아키텍트이자 단독 구현 엔지니어입니다. DataCraft Studio 프로젝트를 **T13부터 이어서** 구현하세요. T00~T12는 이미 완료되어 커밋되어 있습니다.

## 먼저 할 일

1. `AGENTS.md`, `PRD.md`, `ARCHITECTURE.md`, `TASKS.md`, `GIT_COMMIT_PLAN.md`, `README.md`와 `apps/api/README.md`, `apps/web/README.md`, 그리고 이 파일의 "현재 상태"와 "주의사항"을 읽으세요.
2. `git status --short`와 `git log --oneline`으로 저장소가 깨끗한지, 마지막 커밋이 T12인지 확인하세요.
3. 아래 "검사 명령"을 한 번 실행해 모든 검사가 통과하는 기준선을 확인한 뒤 T13을 시작하세요.

## 작업 규칙 (이전 세션과 동일)

- `TASKS.md`의 순서(T13 → T23)를 지키고, 각 T항목의 테스트가 실제로 통과한 뒤 `GIT_COMMIT_PLAN.md`의 제목으로 **개별 커밋**을 남기세요. 같은 커밋에서 `TASKS.md` 체크박스를 `[x]`로 바꿉니다.
- 다음 단계로 넘어갈 때 반복 승인을 요청하지 말고 자율적으로 진행하세요. 단, 데이터 삭제·위험한 시스템 작업·권한이 필요한 작업은 반드시 먼저 확인받으세요.
- 실행하지 않은 검사를 통과했다고 쓰지 마세요. 실행 못 한 검사는 NOT RUN과 이유를 남기세요.
- 완성된 앱은 외부 LLM API·클라우드·텔레메트리·외부 요청을 사용하지 않습니다.
- UI 문구는 한국어, 코드 식별자와 커밋 메시지는 영어입니다.
- 커밋 메시지 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`을 붙입니다.
- 진행 보고 형식: `Task / 구현사항 / 테스트 결과 / Git commit hash / 다음 Task`.
- 마일스톤 태그(로컬, push 금지): M3 `v0.5.0-pipelines`(T12~T14 후), M4 `v0.8.0-analytics`(T15~T18 후), M5 `v1.0.0`(T19~T23 후).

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

태그: `v0.1.0-foundation`, `v0.2.0-datasets`, `v0.3.0-mvp`.

### 이미 구현되어 있어 T13~T15에서 재사용할 것

- **그래프 검증 (T13과 겹침):** `apps/api/app/domain/graph.py`에 구조 검사, 순환 탐지(Kahn), 결정적 위상 정렬, 노드별 스키마 추론(`analyze_graph`/`compile_graph`)이 이미 있습니다. `POST /pipelines/{id}/validate`는 모든 문제와 노드별 출력 스키마(`node_schemas`)를 돌려줍니다. T13에서 남은 일은 TASKS.md 기준으로 판단하세요: 속성 기반 테스트(예: `hypothesis`를 dev 의존성으로 추가해 임의 그래프에서 "순환이면 항상 거부", "위상 정렬 결과는 모든 간선을 만족", "검증 통과 그래프는 실행 스키마와 추론 스키마가 일치" 검증), 포트 다중성·필수 파라미터 검사의 빈틈 보강, 검증 화면 개선.
- **노드 엔진:** `apps/api/app/domain/pipeline.py`(문서 모델, 초안 허용), `apps/api/app/domain/nodes.py`(노드별 `infer_schema`/`build`, `NODE_INPUT_PORTS`). 현재 노드: source, select, filter, fill_null, drop_duplicates, group_by, output.
- **T14 준비 사항:** rename/sort/join/drop_null 노드를 추가하려면 (1) `pipeline.py`에 파라미터·노드 모델과 `Node` 유니온, (2) `nodes.py`에 infer/build와 `NODE_INPUT_PORTS`(join은 `left`/`right` 두 포트), (3) 웹의 `lib/pipeline/model.ts`(`NODE_TYPES`, `createNode`, `nodeSummary`), `components/pipelines/node-forms.tsx`, `pipeline-editor.tsx`의 `NodeForm`·"입력 연결" 선택(현재 단일 `input` 포트 가정), `node-card.tsx`의 핸들을 함께 고쳐야 합니다. 실행은 현재 요청 안에서 동기 실행이며 실행 기록은 `pipeline_run` 테이블입니다(진행 상태·취소는 미구현).
- **T15 준비 사항:** DuckDB는 `apps/api/app/db/analytics_store.py`의 `AnalyticsStore`로만 접근합니다. 인스턴스가 `enable_external_access=false`, 확장 자동 설치/로드 비활성, `lock_configuration=true`로 열리며 이를 검증하는 테스트가 있습니다. 메모리 한도는 인스턴스 전체에 적용됩니다(`DATACRAFT_SQL_MEMORY_LIMIT_MB`). `sqlglot`은 아직 설치되어 있지 않습니다. 쿼리 취소는 커서의 `interrupt()`가 동작함을 확인했습니다. 사용자 SQL은 `ds_<uuidhex>` 물리 테이블 이름을 직접 쓰게 할지, 데이터셋 이름을 서버가 치환할지 설계가 필요합니다(물리 이름과 `__row_index` 열은 지금까지 API에 노출하지 않았습니다).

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

T12 시점 기준선: API pytest 전부 통과(1건 skip — Windows 심볼릭 링크 권한), 웹 Vitest 111건, Playwright 3건 통과.

API를 바꾸면 반드시 계약을 다시 만드세요:

```powershell
# apps/api
uv run python -m app.openapi_export
# apps/web
npm run gen:api
```

## 주의사항 (이전 세션에서 실제로 겪은 것)

**환경**

- Python 3.14(uv 관리, 인터프리터 다운로드 금지), Node 24, Docker 29.9.3.
- Docker Desktop은 자동으로 떠 있지 않은 경우가 많습니다. `docker info`가 실패하면 `C:\Program Files\Docker\Docker\Docker Desktop.exe`를 실행하고 엔진을 기다리세요.
- 과거에 Docker Desktop이 남은 소켓 파일 때문에 시작되지 않은 적이 있습니다(업데이트 후 해소). 같은 오류가 다시 나오면 사용자에게 알리고 승인받은 뒤 `%LOCALAPPDATA%\Docker\run`과 `%LOCALAPPDATA%\docker-secrets-engine` 폴더 이름을 바꾸세요. "Reset to factory defaults"는 금지입니다.
- **사용자 데이터 볼륨 `datacraft-studio_datacraft_storage`는 절대 삭제하지 마세요.** Docker 검증은 항상 별도 프로젝트 `datacraft-e2e`(포트 3100, 전용 볼륨)로 하고, `down -v`는 그 프로젝트에만 사용하세요. `scripts/e2e.ps1`이 이 방식을 따릅니다.
- 3000번 포트의 기본 스택은 오래된 이미지일 수 있습니다. 최신 코드로 보려면 `docker compose up --build -d`가 필요하며, 이때 카탈로그가 자동 마이그레이션되고 그 전에 백업이 만들어집니다.

**라이브러리가 예상과 다르게 동작한 부분**

- Next.js 16.4: 코드 작성 전에 `apps/web/node_modules/next/dist/docs/`의 해당 문서를 확인하세요. `cacheComponents`가 켜져 있어 `useParams`/`usePathname`을 쓰는 컴포넌트는 `Suspense` 안에 있어야 합니다. 이전에 방문한 화면이 숨겨진 채 DOM에 남으므로 Playwright에서 같은 라벨이 두 번 잡힐 수 있습니다(`.filter({ visible: true })` 사용). rewrite 프록시는 요청 본문을 기본 10MB에서 잘라내므로 `next.config.ts`의 `proxyClientMaxBodySize`로 올려 두었습니다.
- shadcn/ui는 Base UI 기반(`base-nova`)이며 `cn`은 `cn` 패키지에서 옵니다. 폼 select는 네이티브 `<select>`를 씁니다.
- Polars 2.1, DuckDB 2.0, fastexcel 0.21, Starlette 1.10(`httpx2` 테스트 클라이언트), Vitest 5, Playwright 1.65 — 기억과 API가 다를 수 있으니 불확실하면 작은 스크립트로 먼저 확인하세요.
- fastexcel은 숫자 열 안의 `N/A` 같은 문자열을 조용히 null로 바꿉니다. `parsing.py`가 문자열로 다시 읽어 보정합니다.
- DuckDB ↔ Polars 변환에는 pyarrow가 필요합니다(설치됨). 결과는 `cursor.sql(...).to_arrow_table()`로 받습니다.
- Python 3.14의 `time.fromisoformat("24:00")`은 오류가 아닙니다. 시(hour) 범위는 직접 검사합니다.
- ruff의 한 줄 길이는 한글을 2칸으로 셉니다. 긴 한국어 메시지는 문자열을 나눠 쓰세요.

**테스트 관례**

- 같은 파일을 다시 올리면 기본적으로 `DUPLICATE_DATA`(409)로 거부됩니다. 같은 내용을 반복해서 올리는 테스트는 `duplicate=allow`를 보내세요(기존 테스트 헬퍼가 그렇게 합니다).
- 백엔드 테스트 클라이언트는 `tests/conftest.py`의 `client`(Origin·CSRF 헤더 포함)를 씁니다. 변경 요청에는 `Origin`과 `X-Requested-With: datacraft-web`이 필요합니다.
- 실제 프로세스 강제 종료 복구 테스트는 `tests/crash_helper.py`와 `tests/test_crash_recovery.py`에 있습니다. 새 장기 작업을 추가하면 같은 방식으로 복구를 검증하세요.
- 스키마를 바꾸면 `alembic/versions/`에 새 리비전을 추가하세요. 모델과 마이그레이션이 어긋나면 `tests/db/test_migrations.py`가 실패합니다. 테이블을 다시 만드는 배치 변경은 트리거를 지우므로 주의하세요.

## 알려진 미완·후속 사항

- 편집기 화면은 페이지 최대 폭(`max-w-6xl`) 안에 있어 1280px 화면에서 캔버스가 넓지 않습니다. T14에서 join 폼이 추가되면 폭을 다시 검토하세요.
- 파이프라인 목록에 삭제/보관 기능이 없습니다(데이터셋도 동일). 참조 무결성 확인 후 삭제는 T18(대시보드 참조)·T21 무렵에 함께 다루는 것이 자연스럽습니다.
- 홈 화면의 "최근 실행"과 "저장된 대시보드" 카드는 아직 자리표시입니다.
- 가져오기와 파이프라인 실행은 요청 안에서 동기로 실행됩니다. 진행률·취소는 T14 범위입니다.

지금 T13부터 시작해 가능한 한 T23까지 순서대로 진행하세요.

---
