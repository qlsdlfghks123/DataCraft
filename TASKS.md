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
- 인터넷 또는 LLM API에 런타임 필수 의존성 발생 → 아키텍처 위반, 수정 필수.
- 빌드/테스트 미실행 또는 실패 → 해당 태스크를 완료로 표시하거나 완료 커밋을 생성하지 않는다.
