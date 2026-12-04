# TASKS.md — 단계별 구현 체크리스트

## 실행 규칙

- 위에서 아래 순서대로 진행한다. 체크박스는 구현과 요구된 테스트가 실제로 통과한 경우에만 `[x]`로 바꾼다.
- 각 항목 완료 시 `GIT_COMMIT_PLAN.md`의 동일 ID 커밋을 남긴다.
- Claude Code는 매 작업 시작 전 `AGENTS.md`, `PRD.md`, `ARCHITECTURE.md`의 관련 규칙을 확인한다.
- 테스트 미실행/실패 상태를 완료라고 표시하지 않는다.
- T00~T11 = **MVP**, T12~T23 = **v1 완성**.

## Phase 0 — 문서·규약·초기 구조

- [x] **T00 — 저장소·문서·작업 기준 확정**
  - 현재 레포지토리 상태 보존, Git 확인/초기화, 6개 Markdown 가이드와 `.gitignore`, `.env.example` 추가.
  - `storage/`, `.env`, `node_modules`, Python 캐시, DB 파일, 업로드/내보내기, 테스트 아티팩트 Git 제외.
  - 수용 기준: 문서 링크 정상, Git 상태 검증, 비밀값·실데이터 미추적.
  - 테스트: `git diff --check`, Git ignore 패턴 확인.

- [x] **T01 — 프론트엔드 기본 구조**
  - Next.js/TypeScript/Tailwind/shadcn/ui 초기화, 공통 레이아웃·네비·빈 화면 생성.
  - 수용 기준: 한국어 홈·데이터셋·파이프라인·SQL·대시보드·설정 페이지 라우트 접근.
  - 테스트: 프론트 빌드, ESLint, typecheck.

- [x] **T02 — FastAPI 기본 구조**
  - FastAPI, Pydantic 설정, 요청 ID, 통일된 에러 모델, 헬스 API, pytest 기반 마련.
  - 수용 기준: `/api/v1/health` 정상, 오류 메시지에 내부 경로가 없음.
  - 테스트: pytest API 테스트, Python lint.

- [x] **T03 — Docker Compose 및 로컬 보안**
  - web/api Dockerfile, Compose, 영구 볼륨, Next `/backend` 프록시, 127.0.0.1 바인딩.
  - 수용 기준: `docker compose up --build -d` 후 `localhost:3000`, api 외부 비공개.
  - 테스트: Docker build, curl 스모크, Origin/Host 접근 정책 기본 테스트.

## Phase 1 — 파일과 DB

- [x] **T04 — SQLite 스키마·마이그레이션**
  - SQLAlchemy + Alembic으로 `file_asset`, `dataset`, `dataset_version`, `job` 등 기본 카탈로그 구현.
  - 수용 기준: 첫 부팅 자동 마이그레이션, 재시작 후 데이터 지속, 유일성/외래 키 제약.
  - 테스트: migration up/down in disposable test DB, DB unit tests.

- [x] **T05 — 안전한 파일 업로드**
  - 업로드 엔드포인트, 실제 크기 제한, 확장자·콘텐츠 검사, UUID 저장 경로, SHA-256.
  - 수용 기준: 허용 포맷 저장, 경로 순회/초과 크기/빈 파일/잘못된 파일 거부.
  - 테스트: FastAPI upload integration + malicious fixtures.

- [x] **T06 — 다중 포맷 파싱과 스키마**
  - Polars 기반 CSV/XLSX/JSON/JSONL/Parquet 지원, 컬럼명 정규화, 컬럼 타입·null 요약.
  - 수용 기준: 작은 기준 파일을 동일 스키마 규칙으로 정규화, 깨진 파일 실패 메시지.
  - 테스트: 각 포맷/CP949/중복열/빈 입력/타입 충돌.

- [x] **T07 — DuckDB AnalyticsStore와 불변 버전**
  - 단일 API 프로세스의 DuckDB 매니저, 안전한 물리 테이블 생성, SQLite/DuckDB 보상 처리.
  - 수용 기준: 수집 성공 시 불변 버전 생성, 중간 실패 시 미게시 결과 없음.
  - 테스트: 재시작, 버전 고정, 실패 주입 및 cleanup.

- [x] **T08 — 데이터셋 목록·상세·미리보기 UI**
  - `/datasets`, `/datasets/[id]`, API 계약 타입, 업로드 UI, 페이지네이션, 안전한 테이블 렌더링.
  - 수용 기준: 업로드 후 목록/열/100행 이하 미리보기/오류 표시 가능.
  - 테스트: 프론트 렌더/타입 검사, API contract 테스트.

- [x] **T09 — 검증·오류·재실행 안정성**
  - 작업 상태 저장, 실패 시 복구, 중복 업로드 정책, 오류 코드, 비정상 입력 및 restart 검증.
  - 수용 기준: 비정상 종료 후 `running` 작업이 영원히 남지 않고 데이터 손상이 없음.
  - 테스트: crash/recovery, oversized/malformed cases, restart integration.

## Phase 2 — 변환 엔진 MVP

- [x] **T10 — 핵심 Polars 노드 엔진**
  - source/select/filter/fill_null/drop_duplicates/group_by/output 구현.
  - 수용 기준: 타입 검사, null 비교 정책, 사용자 Python/SQL 임의 실행 없음.
  - 테스트: 노드별 단위 테스트, 골든 데이터셋 비교.

- [x] **T11 — 변환 결과 생성과 버전 게시**
  - 순차 그래프(기본 DAG)의 실행, immutable output 저장, pipeline run record 기반 마련.
  - 수용 기준: 원본 불변, 동일 입력/설정 → 동등 결과, 장애 시 정리.
  - 테스트: 엔진 통합, provenance, 재시작 지속성. **MVP Gate**.

## Phase 3 — 시각적 DAG

- [x] **T12 — React Flow 노드 편집기**
  - 노드 팔레트·연결·속성 폼·저장/불러오기, 키보드 지원.
  - 수용 기준: 노드·에지가 JSON으로 왕복 저장되고 UI에 다시 표시됨.
  - 테스트: 컴포넌트/타입/E2E 저장 재조회.

- [x] **T13 — DAG 검증·타입 추론**
  - 순환 탐지, 위상 정렬, 포트 다중성, 노드 파라미터·입출력 스키마 검증.
  - 수용 기준: 사이클/누락 입력/열 불일치를 실행 전에 거부.
  - 테스트: 그래프 unit + property-based tests where practical.

- [x] **T14 — 전체 DAG 실행과 확장 노드**
  - rename/sort/join/drop_null, 실행 이력·진행 상태·재시도 정책 완성.
  - 수용 기준: 다중 입력 join, 실행 결과·에러 조회, 작업 취소/중단 대응.
  - 테스트: cross-dataset join, crash recovery, run E2E.

## Phase 4 — SQL 및 시각화

- [x] **T15 — SQL AST 보안 게이트**
  - sqlglot allowlist, 단일 read-only SELECT, 승인된 테이블/함수, 외부 접근 비활성화.
  - 수용 기준: 악성 SQL 회귀 케이스 모두 거부; 안전 SELECT, CTE, 집계만 성공.
  - 테스트: malicious corpus, parser bypass cases, SQL query cap/timeout tests.

- [x] **T16 — SQL Studio UI와 실행 제한**
  - 쿼리 에디터, 데이터셋 브라우저, 검사/실행 API, 제한된 표 결과, 오류 설명.
  - 수용 기준: 사용자 SELECT 실행, 결과 제한/취소/타임아웃을 확인.
  - 테스트: integration + Playwright.

- [x] **T17 — 차트 빌더**
  - ECharts 막대/선/산점도/히스토그램, 축·집계 설정, 데이터 샘플/결과 수 제한.
  - 수용 기준: 저장된 차트가 재시작 후 동일 설정으로 복원.
  - 테스트: config schema, 렌더링/E2E.

- [x] **T18 — 대시보드 편집기**
  - 위젯 배치·리사이즈·저장·조회, 데이터셋 참조 무결성.
  - 수용 기준: 여러 차트가 저장된 배치로 재생성됨.
  - 테스트: API integration, UI E2E.

## Phase 5 — 품질·내보내기·안정화

- [x] **T19 — 데이터 품질 리포트**
  - 결측/중복/스키마/IQR 이상치 진단, 임계값·판정 원칙 명시.
  - 수용 기준: 기준 데이터셋에 대해 정확한 수치·설명 표시.
  - 테스트: 수학적 기준값 fixture, 통계 규칙 단위 테스트.

- [x] **T20 — CSV/Parquet 내보내기**
  - 안전한 다운로드, 원본 데이터 보존, CSV formula injection 방어 정책.
  - 수용 기준: UTF-8 CSV/Parquet 결과 검증, 경로 조작 불가.
  - 테스트: export/import roundtrip, malicious cells.

- [x] **T21 — 실행 이력·버전 비교·백업 안내**
  - 파이프라인 실행 provenance, 버전 간 행/스키마 요약 비교, 백업/복원 PowerShell 스크립트.
  - 수용 기준: 재시작과 로컬 백업/복원 후 데이터셋/파이프라인/차트 무결성.
  - 테스트: restore on clean test volume, integrity checks.

- [x] **T22 — 전 구간 E2E·보안·성능**
  - 합성 sales/products fixture, Playwright 데모 시나리오, 악성 SQL 및 경로 테스트, 100k×20 벤치마크.
  - 수용 기준: PRD 최종 데모와 독립 네트워크 없이 동작 입증; 실측 로그 문서화.
  - 테스트: pytest 전체, lint/typecheck/build, Playwright, Docker restart, network-offline smoke.

- [x] **T23 — 릴리스·문서·사용성**
  - README 최종 검증, Windows 설치/업데이트/백업/문제 해결 지침, 오류·접근성 마무리, 버전 태그.
  - 수용 기준: 새 PC/깨끗한 볼륨에서 문서만 보고 설치 가능, 필수 기능과 제외 범위 명료.
  - 테스트: clean-install acceptance, Git diff/check, manual smoke checklist.

## v1.0.0 이후

- [x] **T24 — 바탕화면 바로 가기**
  - `scripts/open-app.ps1`(Docker Desktop·앱 자동 시작, 진행 창, Edge 앱 창), `scripts/create-shortcut.ps1`(바탕화면·시작 메뉴 아이콘, `-Remove`).
  - 수용 기준: Docker Desktop이 꺼진 상태에서도 아이콘 하나로 앱 창까지 열림, 기존 컨테이너를 새로 만들지 않음(아이콘으로 업데이트되지 않음), 실패하면 한국어로 원인과 README 절을 알림.
  - 테스트: 일회용 3100 스택에서 컨테이너 없음·실행 중·멈춤·응답 없음(`-NoWindow`), 실제 아이콘으로 Docker Desktop이 꺼진 상태에서 실행.

## v1.0.0 검토 후속 (2026-11-16 검토 보고서)

T25~T29는 검토 보고서의 우선 수정 항목(P1·P2)이고 이 순서로 진행한다. T30~T33은 사용 흐름 개선 제안으로, T29 패치 릴리스 뒤에 진행한다.

- [x] **T25 — 숫자 정밀도 보존**
  - 논리 자료형 `decimal`(정밀 소수, DuckDB `DECIMAL(38,s)`) 추가. CSV 소수 열은 실수로 정확히 담을 수 없는 값(유효숫자 15자리 초과)이 있으면 정밀 소수로 저장하고, 정밀 소수로도 담을 수 없으면 실수로 저장하며 경고한다. Parquet Decimal은 그대로 보존한다.
  - 차트 합계는 정확하게 계산(정수는 128비트 정수, 정밀 소수는 DECIMAL)하고, 그리는 위치(근삿값)와 표·툴팁에 보이는 정확한 값을 나눈다. SQL 결과의 DECIMAL·HUGEINT도 정확한 값으로 돌려준다.
  - 수용 기준: `12345678901234567.89`(CSV·Parquet)와 정수 `9007199254740993`이 불러오기 → 미리보기 → 파이프라인 → SQL → 차트 표 → 내보내기에서 같은 값으로 보인다. 근삿값을 쓰는 곳은 화면에 그렇다고 표시한다.
  - 테스트: 파싱 경계값, 노드(필터·빈 값 채우기·집계·결합·정렬), SQL 결과, 차트 데이터, 내보내기 왕복, 품질 진단, 웹 단위 테스트.

- [x] **T26 — 편집 중 작업 보호**
  - 파이프라인·차트·대시보드 편집기 공통: 저장하지 않은 변경이 있으면 새로고침·창 닫기 경고, 앱 안에서 다른 화면으로 갈 때 "저장하고 이동 / 변경 버리고 이동 / 계속 편집" 확인, 브라우저 저장소에 초안 자동 저장과 다시 열 때 복구·버리기 안내. 파이프라인 노드 삭제는 실행 취소할 수 있다.
  - 수용 기준: 차트·대시보드를 고친 뒤 새로고침·창 닫기, 여러 화면을 거쳐 돌아오기, 브라우저 재시작에서 편집 내용을 복구하거나 명확히 버릴 수 있다.
  - 테스트: 초안 저장소·이동 확인·복구 컴포넌트 테스트, Playwright 시나리오.

- [x] **T27 — 차트 미리보기와 설정 일치**
  - 설정이나 버전이 바뀌면 새 요청의 데이터만 그리고, 그동안은 "다시 계산 중"을 보인다. 이전 데이터를 새 설정과 함께 그리지 않는다.
  - 수용 기준: 응답을 늦춘 상태에서 합계→평균, 버전 변경, 막대→산점도를 반복해도 새 설정에 이전 값이 붙지 않는다.
  - 테스트: 요청 훅과 차트 편집기의 지연 응답 단위 테스트.

- [x] **T28 — 긴 작업의 시간 한도·취소·동시 실행 제한**
  - 가져오기(파싱·적재)에 시간 한도와 중단 점검, 파이프라인 원본 읽기·결합 크기 계산에 중단 점검, 무거운 작업의 동시 실행 수 제한. 화면에서 취소할 수 있는 단계와 저장을 마칠 때까지 기다리는 단계를 구분해 보이고, ADR-016과 문서의 "시간 한도" 설명을 실제 동작에 맞춘다.
  - 수용 기준: 파싱·원본 읽기·결합 크기 계산·결과 저장을 각각 느리게 만든 시험에서 한도·취소·재시작 뒤 불완전한 데이터가 게시되지 않는다.
  - 테스트: 지연·실패 주입 pytest, 웹 단위 테스트.

- [x] **T29 — 패치 릴리스 v1.0.1**
  - T25~T28을 담은 버전 1.0.1(패키지·화면 버전·계약), 릴리스 점검표의 시점별 서술과 네트워크 관련 주장 범위 정리, 새 태그 `v1.0.1`(기존 `v1.0.0`은 옮기지 않음).
  - 수용 기준: `v1.0.1` 태그로 받은 깨끗한 사본만으로 문서에 적힌 기능과 실행 방법(바탕화면 실행기 포함)을 재현한다.
  - 테스트: 전체 자동 검사, `release-check.ps1`, `backup-restore-check.ps1`, 태그 사본 설치 확인.

- [x] **T30 — 파이프라인 시작 안내**
  - "설정 중·연결 필요"와 실제 오류를 구분해 표시, 새 파이프라인에 원본→결과 저장 뼈대, 자동 정렬·화면에 맞추기, 선택한 노드 근처에 입력·출력 행 수 표시.
  - 구현(ADR-021): 검증 문제의 `kind`(`incomplete`/`error`)를 서버가 정함, 선택한 노드 뒤에 넣기, 자동 정렬 실행 취소, `POST /pipelines/{id}/row-counts`(저장 없음, 결합 한도·SQL 시간 한도, 새 요청 우선).
  - 테스트: 검증 표시·뼈대 생성 단위 테스트, Playwright.

- [x] **T31 — 품질 진단 요약과 정리 작업 연결**
  - "열 / 영향 행 수 / 비율 / 권장 확인" 요약 표를 먼저 보이고 자세한 정의는 펼쳐 보기, 열에서 해당 값·행 확인으로 이동.
  - 구현(ADR-022): 권장 확인은 정리에 쓸 파이프라인 노드를 이름으로 듦, `GET /quality-reports/{id}/rows`(리포트가 센 규칙 그대로, 원래 행 번호, 미리보기 한도), 요약 표·열별 통계에서 "행 보기".
  - 테스트: 요약 계산·화면 단위 테스트.

- [x] **T32 — 형변환·문자 정리·계산열 노드와 가져오기 미리보기**
  - 형변환, 공백·기호 정리, 날짜 해석, 계산열 노드(닫힌 연산 목록, 임의 식 실행 없음). XLSX 시트 선택과 가져오기 전 자료형·인코딩 미리보기.
  - 구현(ADR-023): 노드 4종(`cast`·`clean_text`·`parse_date`·`compute`, 바꿀 수 없는 값은 빈 값 또는 실행 중단), `POST /datasets/import/preview`(저장 없음, 가져오기와 같은 한도·내용 검사, UTF-8 → CP949 자동 선택), 가져오기의 `sheet`(다른 시트는 중복 아님), 업로드 화면 미리보기·인코딩·시트 선택.
  - 테스트: 노드 골든 테스트, 그래프 검증, 업로드 미리보기 API·화면 테스트.

- [x] **T33 — SQL 결과 내보내기·저장 쿼리와 저장 공간 정보**
  - 읽기 전용 검사를 유지한 SQL 결과 CSV/Parquet 내보내기, 저장 쿼리, 항목별 사용 용량·마지막 백업 시각 표시.
  - 구현(ADR-024): `POST /sql/exports`(같은 SQL 게이트·쿼리 자리·취소, 내보내기 행 한도 `DATACRAFT_SQL_EXPORT_MAX_ROWS`·시간·크기 한도, CSV 수식 방어, 한 시간짜리 임시 파일), 저장 쿼리(`saved_query`, 마이그레이션 0007, 실행하지 않음), `GET /settings/storage`와 `backup.ps1`이 남기는 `last-backup.json`.
  - 테스트: SQL 내보내기 보안·왕복 테스트, 저장 쿼리 API·화면 테스트.

## AI 도우미 (v1.1, 2026-11-21 사용자 결정)

설계: `docs/superpowers/specs/2026-11-21-ai-assistant-design.md`(승인), 구현 계획: `docs/superpowers/plans/2026-11-21-ai-assistant.md`. T34~T39를 T30~T33보다 먼저 진행한다. T34가 원칙 문서(AGENTS·PRD·ARCHITECTURE·아래 "차단 조건")를 먼저 고치며, 그 전에는 AI 코드를 넣지 않는다.

- [x] **T34 — 선택적 외부 AI 도우미 원칙 변경**
  - ADR-020 작성(ADR-002 대체), AGENTS.md·PRD.md·ARCHITECTURE.md·README.md·TASKS.md 차단 조건·GIT_COMMIT_PLAN.md 갱신. 핵심 기능은 외부 서비스 없이 동작하고, AI 도우미만 `ai-relay`를 통해 OpenAI를 부를 수 있다.
  - 수용 기준: 원칙 문서 어디에도 "외부 AI 금지"와 "AI 도우미 허용"이 충돌하는 문장이 남지 않는다.
  - 테스트: `check-docs.ps1`, `git diff --check`.

- [x] **T35 — AI 중계 서비스와 Compose 프로필**
  - API 이미지로 실행하는 `ai-relay`(Responses API, `store: false`, 기본 모델 `gpt-5.4-mini`), 프로필 `ai`, 네트워크 `ai_link`(internal)·`ai_egress`, 키는 relay 환경에만.
  - 수용 기준: 프로필 없이 띄우면 v1.0.1과 같은 서비스·네트워크, relay에는 볼륨이 없고 저장소 모듈을 import하지 않는다, 키가 응답·로그에 없다.
  - 테스트: 가짜 전송(MockTransport) relay 시험, 배포 설정 시험, `docker compose config`.

- [x] **T36 — API 도우미 엔드포인트와 제안 검증**
  - `/assistant/status`, `/assistant/sql`, `/assistant/pipeline`, 보낼 내용 미리보기, 맥락 예산, 오류 코드, 동시 요청 한도. AI가 만든 SQL은 SQL 게이트로, 그래프는 `analyze_graph`로 검사하고 변경 요약을 만든다.
  - 수용 기준: 데이터 값·물리 테이블 이름이 맥락에 없다, 거부 말뭉치 SQL을 AI가 돌려줘도 `valid: false`, 질문·답이 로그에 없다.
  - 테스트: pytest(가짜 relay), 계약 검사.

- [x] **T37 — 도우미 창과 SQL Studio 연결**
  - 오른쪽 도우미 창(상태 안내, 맥락 칩, 보낼 내용 보기, 취소, 새 대화, 토큰 표시), SQL 제안 카드("편집기에 넣기", "되돌리기"), 설정 화면 상태 한 줄.
  - 수용 기준: 넣기만으로는 실행되지 않는다, 한 번에 한 요청, 키보드만으로 사용 가능.
  - 테스트: Vitest, lint/typecheck/build.

- [x] **T38 — 파이프라인 편집기 연결**
  - 전체 그래프 제안 카드(변경 요약, 삭제 경고, 검증 결과, 질문 뒤 캔버스 변경 경고), "캔버스에 적용"과 Ctrl+Z 한 번으로 되돌리기, 초안·이탈 확인 연동.
  - 수용 기준: 적용은 저장하지 않은 변경이 되고 한 번에 되돌릴 수 있다.
  - 테스트: Vitest, lint/typecheck/build.

- [x] **T39 — AI 검사와 v1.1.0 릴리스**
  - 가짜 OpenAI 서버로 E2E, `release-check.ps1`에 AI 프로필 단계(api 외부 접속 불가 유지, relay 볼륨 없음, web→relay 불가, api·web에 키 없음), README "AI 도우미" 절, 버전 1.1.0, 태그 `v1.1.0`.
  - 수용 기준: 프로필 없는 스택의 기존 오프라인 점검이 그대로 통과하고 AI 단계도 통과한다.
  - 테스트: 전체 자동 검사, `release-check.ps1`, `backup-restore-check.ps1`.

## 반복 보고 기능 (2026-11-29 사용자 결정)

매달 같은 파일의 새 판을 올리고 같은 분석을 다시 돌리는 흐름을 메운다. T40부터 순서대로 진행하며, 작업마다 커밋·PR·병합한다. 모두 닫힌 목록에서 고르며 식을 실행하지 않고, 외부 서비스 없이 동작한다.

- [x] **T40 — 원본을 최신 버전으로 바꿔 다시 실행**
  - 파이프라인 원본의 버전 상태와 열 변화, 편집기의 "모든 원본을 최신 버전으로"(저장하지 않은 변경, 실행 취소 한 번), 노드 카드·노드 설정의 새 버전 표시, 대시보드 차트를 최신 버전으로(맞는 차트만).
  - 구현(ADR-026): `POST /pipelines/{id}/source-versions`(변경 없음), `POST /dashboards/{id}/use-latest-versions`(한 트랜잭션, 맞지 않는 차트는 이유와 함께 그대로).
  - 수용 기준: 새 버전을 올린 뒤 편집기가 알리고, 옮겨 저장·실행하면 같은 결과 데이터셋의 새 버전이 생기며, 대시보드 차트가 그 버전을 본다. 오래된 원본도 이름이 보인다.
  - 테스트: pytest(상태·열 변화·실행·대시보드), 웹 단위 테스트(도우미 함수, 편집기, 대시보드).

- [x] **T41 — 행 이어 붙이기(union) 노드**
  - 두 입력을 세로로 쌓는 노드(셋 이상은 이어서 쌓음). 열은 이름으로 맞추고, 자료형이 어긋나면 실행 전에 거부, 출처 표시 열은 선택.
  - 구현(ADR-027): `union`(`first`·`second` 입력, `all`/`common`, 출처 열과 입력별 값), 정밀 소수는 큰 자릿수로, 대소문자만 다른 이름 거부. 노드 설정에 한쪽에만 있는 열·자료형이 다른 열 표시.
  - 수용 기준: 두 데이터셋을 쌓는 파이프라인이 실행되어 행 수와 열이 맞는 결과를 게시하고, 맞지 않는 자료형은 실행 전에 "문제"로 보인다.
  - 테스트: 노드 골든 테스트, 파이프라인 실행, 웹 단위 테스트.

- [x] **T42 — 저장하는 품질 규칙과 검사 노드**
  - 데이터셋별 기대치(빈 값 없음, 중복 없음, 범위, 허용 값)를 저장하고 버전마다 통과·실패를 보이며, 파이프라인 검사 노드가 규칙이 깨지면 결과를 게시하지 않고 멈춘다.
  - 구현(ADR-028): `dataset_expectation`(0008), `GET/PUT /datasets/{id}/expectations`(최신 버전 열로 검사), `GET .../versions/{vid}/expectations/check`(저장 없음, 품질 시간 한도), `check` 노드(`stop`/`warn`), 데이터셋 상세의 "저장된 규칙", 노드 설정의 "저장된 규칙 가져오기".
  - 수용 기준: 규칙을 어긴 버전은 규칙마다 맞지 않는 행 수가 보이고, `stop` 검사 노드가 있는 실행은 실패하며 결과를 게시하지 않는다. 결과에 데이터 값은 남지 않는다.
  - 테스트: pytest(규칙 계산·저장 API·노드 실행), 웹 단위 테스트(도우미·편집기·패널), 브라우저 확인.

- [x] **T43 — 대시보드 공통 필터와 표 위젯**
  - 기간·범주 필터를 같은 열을 쓰는 모든 차트에 적용(서버가 닫힌 설정에서 SQL을 만듦), 차트의 표를 위젯으로.
  - 구현(ADR-029): `dashboard.filters_json`·`dashboard_widget.display`(0009), `date_range`/`number_range`/`values`, `POST /dashboards/{id}/charts/{chart_id}/data`(맞는 차트에만 적용하고 필터별 이유), `GET .../filters/{filter_id}/values`, 편집기의 공통 필터 설정과 "표" 전환, 보기 화면의 필터 막대("적용"/"초기화").
  - 수용 기준: 기간과 값을 고르면 그 열이 있는 차트가 함께 좁혀지고, 열이 없는 차트는 필터 없이 그리며 이유를 보인다. 표 위젯은 차트와 같은 숫자를 보인다.
  - 테스트: pytest(필터 계산·API), 웹 단위 테스트(도우미·편집기), 브라우저 확인.

- [x] **T44 — 대시보드를 파일로 내보내기**
  - 인쇄용 화면으로 PDF, 차트 이미지를 PNG로. 네트워크 없이 브라우저에서 만든다.
  - 구현(ADR-030): 대시보드 보기 화면의 "인쇄 · PDF"(`window.print()`, A4 가로 인쇄 스타일, 앱 메뉴·버튼·필터 막대 숨김, 적용한 필터 문구 인쇄, 차트 SVG에 `viewBox`를 넣어 타일에 맞춤), 차트 편집 화면과 대시보드 차트 위젯의 "이미지로 저장"(SVG → 캔버스 2배 → PNG, 파일 이름은 차트 이름).
  - 수용 기준: 인쇄 대화상자의 "PDF로 저장"으로 메뉴·버튼 없이 차트가 잘리지 않은 대시보드 PDF가 나오고, 차트 이미지가 차트 이름의 PNG로 내려받아진다. 네트워크 요청이 없다.
  - 테스트: 웹 단위 테스트(파일 이름·내려받기·필터 문구·ChartView·편집기), 브라우저 확인(PNG 내려받기, `page.pdf()`).

- [x] **T45 — 보고용 계산 노드**
  - 피벗(열로 펼치기)과 누적합·전기 대비·순위 같은 창 계산. 닫힌 연산 목록.
  - 구현(ADR-031): `pivot`(index, pivot_column, 값마다 새 열 이름을 적는 values, sum/mean/min/max/count, value_column), `window`(partition_by, order_by, cumulative_sum/previous/difference/percent_change/rank/percent_of_total, 계산 뒤 입력 행 순서 유지), 편집기의 "피벗"·"누적·순위 계산" 노드와 이름 제안.
  - 수용 기준: 지역 × 월 매출표와 지역별 월 누적합·증감률·순위를 SQL 없이 파이프라인으로 만들고 실행 전에 결과 열이 보인다. 목록에 없는 값과 넘침은 조용히 바뀌지 않는다.
  - 테스트: pytest(노드 계산·설정 검사·파이프라인 실행), 웹 단위 테스트(폼·모델), 브라우저 확인.

## 설정 화면 수정 (2026-11-29 사용자 요청)

- [x] **T46 — 크기 단위와 이중 스크롤바**
  - 크기를 KiB/MiB/GiB 대신 KB/MB/GB로 표시한다(값은 1,024 기준 그대로, `.env`의 뜻은 바뀌지 않음). API의 크기 안내 문구도 같은 단위로.
  - 설정 화면에만 생기던 두 번째 세로 스크롤바: 저장 공간 표의 화면 읽기용 캡션(`sr-only`, `position: absolute`)이 위치 기준 조상이 없어 `<body>` 기준으로 배치되어 창 아래로 삐져나왔다. 스크롤하는 `<main>`을 `relative`로 해 위치 기준으로 삼는다.
  - 테스트: 웹 단위 테스트(형식), E2E `layout.spec.ts`(화면마다 문서 자체는 스크롤하지 않음; 수정 전 설정 화면에서 실패 확인).

- [x] **T47 — 저장 데이터 초기화**
  - 설정의 데이터 저장 위치에서 원본 파일·분석 데이터와 그 위에 만든 모든 것을 지워 처음 설치한 상태로. 기본으로 먼저 `backups/before-reset`에 복원 가능한 백업, 확인 대화상자와 확인 문구 입력, 서버도 문구 검사, 실행 중인 작업이 있으면 거부, `backups` 폴더는 유지(ADR-032).
  - 수용 기준: 초기화 뒤 목록이 모두 비고 일관성 점검이 정상이며 같은 파일·이름을 다시 쓸 수 있다. 백업을 풀어 띄운 앱은 초기화 전과 같은 내용을 보인다. 확인 문구가 틀리거나 백업 공간이 없거나 파이프라인이 실행 중이면 아무것도 바뀌지 않는다.
  - 테스트: pytest(`test_storage_reset.py`, 저장 공간 분류), 웹 단위 테스트(`storage-reset.test.tsx`), 브라우저 확인.

## 실행기 수정 (2026-11-29 사용자 요청)

- [x] **T48 — 앱 창을 닫으면 Docker·WSL까지 끄기**
  - DataCraft 창을 닫아도 Docker Desktop의 WSL 가상 머신(작업 관리자의 VmmemWSL, 약 2.5GB)이 남던 문제. 아이콘으로 연 창을 앱 전용 Edge 프로필로 열고 실행기가 그 창을 지켜보다가, 마지막 창이 닫히면 앱 컨테이너 정지 → Docker Desktop 종료(`docker desktop stop`) → 실행 중인 WSL 배포판이 없으면 `wsl --shutdown`(ADR-033).
  - 다른 컨테이너가 실행 중이면 Docker Desktop까지 끌지 묻는다(`DATACRAFT_CLOSE_MODE=ask`, 기본). `docker`/`app`/`none`으로 바꿀 수 있다. 다른 WSL 배포판, 볼륨, 다른 컨테이너의 데이터는 건드리지 않는다.
  - 수용 기준: 아이콘으로 열고 창을 닫으면 1분 안에 VmmemWSL이 작업 관리자에서 사라진다. 창이 두 개면 마지막 창을 닫을 때만 끈다. 끄는 중에 아이콘을 누르면 정리가 끝난 뒤 다시 열린다. `-NoWindow` 점검 동작은 그대로.
  - 테스트: 사용자 PC에서 실제 실행(창 닫기 → 컨테이너·Docker·VmmemWSL 확인, 다른 컨테이너가 있을 때 묻는 창), `launcher.log`.

- [x] **T49 — 로고와 앱 자체 제목 표시줄**
  - DataCraft 로고(청록 사각형 안의 "D", `app/icon.svg`)로 파비콘·바탕화면 아이콘·앱 아이콘·사이드바 머리를 바꾼다. 앱을 설치형 웹 앱(매니페스트)으로 만들고, 설치한 창에서는 Window Controls Overlay로 Windows 제목 표시줄 대신 앱의 제목 표시줄(사이드바 숨기기, 뒤로, 앞으로, 현재 메뉴)을 쓴다. 실행기는 설치된 앱이 있으면 그 창을 연다(ADR-034).
  - 수용 기준: 사이드바 숨기기 단추로 사이드바가 접히고 다시 펴지며 새로 고침 뒤에도 유지된다. 뒤로/앞으로는 갈 곳이 없으면 비활성화된다. 설치 후 ˄ 단추를 한 번 누르면 이후 아이콘으로 열 때 Windows 제목 표시줄 없이 열리고, 빈 곳을 끌어 창을 옮길 수 있다.
  - 테스트: `components/title-bar.test.tsx`, Chromium 설치 가능 검사(설치 오류 없음), 사용자 PC Edge에서 설치·실행.

- [x] **T50 — Electron 데스크톱 창 (1단계, 백엔드는 Docker)**
  - Edge 설치형 앱 창과 PowerShell 실행기를 `apps/desktop`의 Electron 창으로 바꾼다. 프레임 없는 창에서 앱의 제목 표시줄이 최소화·최대화·닫기까지 그리고(`window.datacraftDesktop`), 켜기·끄기는 ADR-033 순서를 그대로 옮긴다. 설치 파일은 현재 사용자에게 설치되는 NSIS(ADR-035). Docker 없이 실행(2단계)은 PC 메모리 측정 뒤 사용자가 결정한다.
  - 수용 기준: 설치 파일로 설치한 아이콘을 누르면 Windows 제목 표시줄 없는 창이 열리고 창 단추 세 개가 동작한다. 빈 곳을 끌어 옮기고 두 번 눌러 최대화한다. 창을 닫으면 ADR-033과 같은 순서로 정리되고 `launcher.log`에 `[desktop]`으로 남는다. 아이콘을 다시 누르면 열린 창이 앞으로 온다. 다른 주소로 이동하거나 새 창을 열 수 없다.
  - 테스트: `apps/desktop` `npm test`(22개), `scripts/smoke.mjs`(xvfb의 실제 Electron 창), `apps/web` `npm test`(title-bar 9개 포함 644개), lint·typecheck, 사용자 PC 설치·실행.

- [x] **T51 — 데스크톱 앱을 Docker 없이 실행 (2단계)**
  - 설치 파일이 Python 3.14 실행 환경과 API 패키지(uv.lock), 웹 standalone 서버를 담고, 앱이 API·웹(·AI 중계)을 직접 띄우고 끈다. 루프백 전용, 종료 토큰, 부모 감시, Job Object 메모리 상한, storage 잠금, 중계 토큰으로 Docker 격리를 대신한다. 처음 켤 때 Docker 볼륨의 데이터를 storage 폴더로 옮길지 묻는다(볼륨은 남김). storage 폴더용 백업·복원 스크립트(ADR-036).
  - 수용 기준: Docker Desktop이 꺼진 PC에서 아이콘을 누르면 앱이 열리고 VmmemWSL이 없다. 옮긴 뒤 데이터셋·파이프라인·차트·대시보드 개수가 같고, 가져오기·파이프라인 실행·SQL·내보내기가 된다. 창을 닫으면 python.exe와 웹 프로세스가 남지 않는다.
  - 테스트: API pytest 전체(Linux), `tests/test_local_server.py`, `apps/desktop` `npm test`, `scripts/smoke.mjs --local`, Windows PC에서 API pytest 전체, PC 설치·옮기기·기능 확인·메모리 측정.
  - PC 확인(2026-11-30, ihnotebook): Windows pytest 2,389 통과·5 실패 → 두 버그 수정(PR #16: kernel32 argtypes가 없어 Job Object 호출이 OverflowError로 API가 켜지지 않음, 초기화 전 백업이 열린 DuckDB 파일을 읽지 못함) 뒤 5개 통과. 1.2.1 설치 파일은 PC로 내려받을 수 없어(.exe·.zip 모두 막힘) 설치된 1.2.0에 고친 두 파일과 .pyc만 덮어써 확인했다(원본은 `apps\desktop\release\patch-backup-1.2.0`). 1.2.1 설치 파일 자체의 PC 설치는 다음 업데이트 때 확인한다.
  - 옮기기: 14:09 첫 시작 대화상자에서 '옮기기' → 볼륨 백업 25.8MB → 14:10 storage로 옮김 → Docker·WSL 종료 → 14:11:59 Docker 없이 응답. 개수(데이터셋·파이프라인·차트·대시보드) 0/0/0/0으로 옮기기 전과 같음. health 모두 ok, SQL 200.
  - 메모리(앱이 열린 동안): Electron 프로세스 5개 WS 494MB / Private 277MB, API(python) 179 / 155MB, 합계 WS 673MB / Private 432MB. VmmemWSL 없음(1단계에서는 VmmemWSL만 2.5~3.1GB). 여유 메모리 4.0GB / 16GB.
  - 창 닫기: API가 종료 요청으로 멈추고(강제 종료 없음) 20초 뒤 python·웹 프로세스, 3210·8210·8211 포트가 없고 storage 잠금이 풀림. 다시 켜면 5초 만에 응답.
  - 기능: 시험 CSV(5행) 가져오기 201, 미리보기, 필터 파이프라인 실행 succeeded(3행), SQL 200, CSV 내보내기·내려받기(체크섬 일치). 시험 항목은 보관 처리(사용자 승인).
  - 남은 것(3단계): 기록 문구 정리(이 PR), AGENTS.md·PRD·README 설치 절차 개정, 예전 실행기·PWA 코드 정리 → T52.

## 데스크톱 앱 3단계 (2026-12-01 사용자 요청)

- [x] **T52 — 데스크톱 앱을 기본 설치로: 설치 안내 개정과 예전 실행기·설치형 웹 앱 정리 (3단계)**
  - PowerShell 실행기(`scripts/open-app.ps1`, `open-app.messages.json`, `create-shortcut.ps1`)와 Edge 설치형 웹 앱(매니페스트·매니페스트 아이콘·"앱으로 설치" 단추·Window Controls Overlay CSS)을 지운다. ADR-033의 끄기 순서는 데스크톱 앱의 Docker 방식에 남는다. AGENTS.md·PRD·README·ARCHITECTURE·점검표를 '데스크톱 앱(Docker 없이)이 기본, Compose는 개발·점검·되돌아가기용'으로 고친다. 설정 화면의 저장 위치·백업과 복원·초기화 뒤 복원 명령은 데스크톱 창이 알려 주는 실행 방식(`backend`)에 맞춰 storage 폴더와 `desktop-*.ps1`을 보인다(ADR-037).
  - 수용 기준: 저장소에 실행기 스크립트와 매니페스트가 없고, 문서의 첫 설치 절차에 Docker가 없다. Docker 없이 실행하는 데스크톱 창의 설정 화면은 `%LOCALAPPDATA%\DataCraftStudio\storage`와 `desktop-backup.ps1`·`desktop-restore.ps1`을, 브라우저 탭은 Docker 볼륨과 `backup.ps1`·`restore.ps1`을 보인다. 초기화 뒤 데스크톱 복원 명령은 백업을 저장 폴더 밖으로 먼저 복사한다.
  - 테스트: 웹 `title-bar.test.tsx`, `storage-reset.test.tsx`(데스크톱 안내), `display-zoom.test.tsx`(저장 위치·백업 안내), lint·typecheck, API `test_deployment_config.py`, 사용자 PC 설치 확인.
  - PC 확인(2026-12-01, ihnotebook): 사용자가 1.3.0 설치 파일로 설치해 확인(화면 크기 괜찮음). 같은 날 사용자 요청으로 예전 방식의 흔적(Docker 볼륨과 DataCraft 컨테이너·네트워크, Edge 앱 전용 프로필 325MB)을 지움. 옮기기 백업과 Docker 이미지는 남김.

- [x] **T53 — 데스크톱 창의 기본 화면 크기 90%와 화면 크기 설정**
  - 사용자 PC(Windows 배율 150%, 창 너비 약 1270px)에서 글자·여백·사이드바가 크게 보이던 문제. Windows 배율 때문에 페이지가 쓰는 너비가 약 1280 CSS px로, 설계 기준(1440px)보다 좁다. 데스크톱 창이 페이지를 기본 90%로 그리고, Ctrl + 마우스 휠·Ctrl + `+`/`-`·설정 화면의 "화면 크기"(67~150%)로 바꾸며, 값을 `settings.json`의 `zoom`에 기억한다. Ctrl + `0`은 기본 90%로 돌아간다.
  - 수용 기준: 새로 설치한 창이 90%로 열리고, 고른 크기가 창을 닫았다 다시 열어도 유지되며, 시작 화면에서 앱으로 넘어갈 때도 같은 크기다. 브라우저 탭에는 "화면 크기"가 보이지 않는다.
  - 테스트: `apps/desktop` `npm test`(`zoom.test.ts`), 웹 `display-zoom.test.tsx`, `scripts/smoke.mjs --local`, 사용자 PC 설치 확인.
  - PC 확인(2026-12-01, ihnotebook): 사용자가 1.3.0 설치 파일로 설치해 확인(화면 크기 괜찮음). 같은 날 사용자 요청으로 예전 방식의 흔적(Docker 볼륨과 DataCraft 컨테이너·네트워크, Edge 앱 전용 프로필 325MB)을 지움. 옮기기 백업과 Docker 이미지는 남김.

## 소개·배포 웹사이트 (2026-12-01 사용자 요청)

- [x] **T54 — 소개·다운로드 웹사이트(`apps/site`)와 GitHub Pages 배포, MIT 라이선스**
  - 정적 사이트 4쪽(메인·다운로드·변경 기록·개인정보)을 Next.js 정적 내보내기 + Tailwind 4 + shadcn(Base UI)로 만들고, 히어로와 FAQ는 21st.dev 컴포넌트(Hero with Mockup, Accordion)를 앱 토큰에 맞춰 쓴다. 설치 파일은 GitHub Releases, 릴리스 정보는 빌드 때 읽는다. `.github/workflows/site.yml`이 Pages에 배포한다. 루트 `LICENSE`(MIT)와 `README.md`를 둔다(ADR-038).
  - 수용 기준: `npm run build`가 `out/`에 4쪽을 만들고, 데스크톱(1440px)·모바일(390px)에서 가로 스크롤이 없으며, 페이지가 다른 출처로 요청을 보내지 않는다. 릴리스가 없으면 다운로드 버튼이 Releases 페이지로 가고, 있으면 최신 설치 파일·버전·크기·SHA-256을 보인다.
  - 테스트: `apps/site` `npm run lint`, `npm run typecheck`, `npm test`(릴리스 정보 변환 5개), 저장한 릴리스 응답으로 빌드한 페이지를 Playwright로 열어 외부 요청 0건·콘솔 오류 0건·가로 넘침 0 확인.
  - 남은 것: 첫 공개 릴리스는 설치 파일의 프로젝트 폴더 의존을 없앤 뒤 낸다. Pages 소스를 'GitHub Actions'로 켜야 배포된다.

## 데스크톱 앱 새 버전 알림 (2026-12-03 사용자 요청)

- [ ] **T55 — 데스크톱 앱의 새 버전 확인·알림과 다시 시작해서 업데이트(ADR-039)**
  - electron-updater(`NsisUpdater`)로 GitHub Releases의 `latest.yml`을 읽는다. 자동 확인은 기본 꺼짐(사용자 결정 2026-12-03)이고 설정 화면 "앱 버전과 업데이트"에서 켜거나 '지금 확인'을 누른다. 새 버전은 제목 표시줄 배지와 설정 카드가 알리고, 내려받기와 설치 시점은 사용자가 고른다. 설치 파일은 `--updated --force-run`이면 앱 파일이 풀릴 때까지 기다리고 진행 창만 보인 뒤 새 버전을 연다. `make-installer.mjs`가 릴리스용 `latest.yml`과 `SHA256SUMS.txt`를 만든다. 데스크톱 1.4.0.
  - 수용 기준: 켜기 전에는 아무 요청도 없다. 확인하면 새 버전을 배지와 카드에 보이고, 내려받기는 SHA-512를 확인하며, '다시 시작해서 업데이트'는 실행 중 작업을 묻고 평소처럼 서버를 끈 뒤 설치 파일을 실행한다. 릴리스가 없거나 인터넷이 없으면 이유를 한국어로 보인다. 브라우저 탭에는 카드와 배지가 없다.
  - 테스트: `apps/desktop` `npm test`(`update.test.ts`), 웹 `app-update.test.tsx`, `xvfb-run -a node scripts/smoke.mjs --update`(시험 피드로 확인→배지→내려받기→닫고 설치 파일 실행). 설치 파일의 업데이트 모드(기다리기·진행 창·다시 열기)는 PC에서 확인한다.

## UI/UX 디자인 V2 (2026-12-04 사용자 요청)

- [ ] **T56 — 디자인 V2: Figma Riff 참고 시안으로 UI/UX 대폭 개선(ADR-040)**
  - Figma 시안(`i7rP045PMGDRRsUooRiS4D`, 'V2 시안')을 사용자가 승인했다(검은 버튼, 청록은 브랜드·차트, 라임 강조,
    Pretendard). 1차(PR #23): 공통 토큰·Pretendard·버튼(알약)·카드·입력, 아이콘 레일로 접히는 사이드바(말풍선), 홈 재구성(요약
    숫자, 7일 추이, SQL 카드, 성공률, 이어서 작업하기, 최근 목록). 2차: 빈 화면 카드, 입력·선택 상자 높이(36px)와 모서리,
    카드 제목, 데이터셋 상세의 구역 이동을 알약 막대로, 파일 놓는 곳, SQL 결과 자리, 설정 화면 2열(넓을 때).
  - 수용 기준: 기존 기능과 접근 이름이 그대로이고, 접은 사이드바에서 메뉴 이름이 마우스·키보드 초점에 말풍선으로 보이며,
    밖으로 나가는 요청이 없다(글꼴은 앱 안의 파일). 홈 숫자는 기존 목록 API로만 계산한다.
  - 테스트: `apps/web` `npm run lint`, `npm run typecheck`, `npm test`(`lib/home/summary.test.ts`,
    `components/home/home-overview.test.tsx`, 토큰 대비 테스트 추가), 로컬 API+`next dev`에서 홈·접힌 사이드바·데이터셋·
    파이프라인 편집기 화면 확인.

- [ ] **T57 — 다크 모드: 설정에서 밝게·어둡게·시스템 설정 따르기(ADR-041)**
  - 사용자가 밤에도 쓰기 좋게 Claude 앱처럼 어두운 화면을 고를 수 있게 해 달라고 요청(2026-12-04). Figma 'Home · 다크'
    시안. 설정 '화면 테마' 카드, `.dark` 토큰, 첫 그리기 전 적용 스크립트, 차트·파이프라인 캔버스 색, 인쇄는 밝게.
  - 수용 기준: 고른 테마가 바로 적용되고 다시 열어도 유지되며, 시스템 설정 따르기는 Windows 설정 변경을 따라간다. 어두운
    화면의 글자 대비가 4.5:1 이상이다. 기본값은 밝게라 기존 화면과 접근 이름은 그대로다.
  - 테스트: `apps/web` `npm run lint`, `npm run typecheck`, `npm test`(`components/theme-card.test.tsx`, 토큰·차트
    색 테스트 추가), 로컬 API+`next dev`에서 홈·설정·데이터셋·SQL·차트·파이프라인 편집기를 어둡게 확인.

## 소개 사이트 3차 디자인 (2026-12-04 사용자 요청)

- [ ] **T58 — 소개·다운로드 사이트를 Figma 시안 '사이트 V3 시안'으로 다시 디자인**
  - 사용자가 보여 준 Figma 커뮤니티 제품 소개 템플릿의 구성을 따르고, 색은 앱 디자인 V2(검은 알약 단추, 청록 브랜드,
    라임 강조)를 쓴다. 시안(`i7rP045PMGDRRsUooRiS4D` 노드 12:83)은 사용자가 승인했다(2026-12-04). 홈은 히어로(세리프
    제목, 앱 창과 연청록 띠), 파일 형식 띠, 기능 4칸, 넓은 데이터셋 화면, 규칙 목록, 비교표, 개인정보 문장과 다크 화면,
    설치 3단계, FAQ(펼침 목록), 마무리 내려받기 순서다. 제목 글꼴 Noto Serif KR(OFL)을 `app/fonts`에 넣고, 스크린샷은
    앱 1.5.0 V2 화면 webp로 바꾼다.
  - 수용 기준: 외부 요청 0건(글꼴·그림 모두 사이트 파일), 1440px·390px에서 가로 넘침 없음, 기존 쪽(다운로드·변경
    기록·개인정보)이 같은 머리글·바닥글·토큰을 쓴다.
  - 테스트: `apps/site` `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` 뒤 Playwright로 홈·하위 쪽
    화면과 외부 요청·콘솔 오류 확인.

## 작업별 기록 템플릿

```text
Task: Txx
Change summary:
Tests run and results:
Not run + why:
Security / migration implications:
Commit hash:
Next task:
```

## 차단 조건

- SQL 무해성 검증 실패 → SQL Studio를 출시하지 않고 수정한다.
- 원본 데이터 손상/불변성 위반 → 다음 단계 진행 금지.
- 핵심 기능이 인터넷 또는 LLM API에 의존하게 됨 → 아키텍처 위반, 수정 필수.
- 빌드/테스트 미실행 또는 실패 → 해당 태스크를 완료로 표시하거나 완료 커밋을 생성하지 않는다.
