# DataCraft Studio

**완성 후 외부 LLM API 없이 동작하는 로컬 데이터 분석·자동화 웹앱.**

> **현재 상태:** 이 폴더의 문서는 **개발 명세와 Claude Code 전달용 지침**입니다. 이 파일만으로 프로그램이 실행되는 것은 아닙니다. Claude Code가 `TASKS.md`에 따라 소스코드와 Docker 구성을 구현하고 검증해야 합니다.

## 1. 무엇을 만드는가?

Windows PC에서 CSV/Excel/JSON/Parquet 파일을 불러오고, 스키마를 검증하고, Polars 기반 시각적 변환 파이프라인을 만든 뒤, DuckDB 읽기 전용 SQL과 차트/대시보드로 결과를 확인하는 개인용 도구입니다. 원본·변환 결과·버전·실행 이력을 로컬 스토리지에 보관합니다.

- **LLM API:** 프로그램 실행에는 없음.
- **클라우드 DB/계정:** 없음.
- **데이터 네트워크 업로드/텔레메트리:** 없음.
- **AI 개발 도구:** Claude Fable 5.2 + Claude Code. 개발 과정에는 Claude 연결이 필요합니다.

## 2. 개발 문서

| 문서 | 역할 |
|---|---|
| `AGENTS.md` | Claude Code 작업 원칙, 보안, 테스트, Git 기준 (영어) |
| `PRD.md` | 제품 요구사항, 사용자 스토리, 성공 기준 |
| `ARCHITECTURE.md` | 구조, DB, API, DAG, SQL 보안, 테스트 설계 |
| `TASKS.md` | T00~T23 단계별 구현·수용 기준 체크리스트 |
| `GIT_COMMIT_PLAN.md` | 각 태스크의 커밋 메시지, 게이트, 태그 계획 |
| `CLAUDE_KICKOFF_PROMPT.md` | Claude Code 첫 실행 시 붙여넣을 시작 프롬프트 |

## 3. 확정 기술 스택

- Web: Next.js, TypeScript, Tailwind CSS, shadcn/ui, React Flow, Apache ECharts.
- API: Python, FastAPI, Pydantic.
- Processing: Polars, DuckDB.
- Metadata: SQLite + SQLAlchemy + Alembic.
- Testing: pytest, frontend lint/typecheck, Playwright.
- Packaging: Docker Compose, 로컬 영구 볼륨.

## 4. 개발 환경 준비(Windows)

1. Git, Docker Desktop(Compose 포함), VS Code(선택)를 설치한다.
2. 새 폴더 `datacraft-studio`를 만들고 **이 묶음의 모든 `.md` 파일**을 해당 폴더 최상위에 복사한다.
3. VS Code에서 프로젝트 폴더를 연다.
4. Claude Code에서 `CLAUDE_KICKOFF_PROMPT.md`의 프롬프트를 전달한다.
5. Claude가 `T00`부터 단계별로 개발하고 각 단계의 검증·Git 커밋을 수행하게 한다.
6. Claude가 작업 종료를 보고할 때 테스트 결과/실제 커밋 해시를 확인한다.

`AGENTS.md`는 Claude Code의 기본 파일 이름 `CLAUDE.md`와 다르므로, **처음 프롬프트에서 직접 AGENTS.md를 읽으라고 지시**한다. 원한다면 저장소 루트에 `CLAUDE.md`를 추가해 AGENTS.md를 읽도록 연결할 수 있다. 시작 프롬프트가 이 역할을 수행한다.

## 5. 실행 방법(구현 완료 후에만)

PowerShell에서 프로젝트 루트:

```powershell
docker compose up --build -d
docker compose ps
docker compose logs --tail=100
```

브라우저에서 `http://localhost:3000`을 연다.

실행 상태 점검(웹/프록시 응답, 127.0.0.1 바인딩, API 비공개, Host/Origin/CSRF 정책):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/smoke-test.ps1
```

브라우저 E2E 테스트(Playwright)는 별도의 일회용 스택(포트 3100, 전용 볼륨)에서 실행되며, 평소 사용하는 3000번 스택과 그 데이터는 건드리지 않는다:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/e2e.ps1
```

- `web`만 `127.0.0.1:3000`에 공개된다. `api`는 호스트 포트가 없고, 인터넷으로 나가는 경로가 없는 내부 네트워크(`backend`)에만 연결된다.
- 브라우저는 같은 출처의 `/backend/*`만 호출하고, Next.js 서버가 이를 `api`의 `/api/v1/*`로 전달한다.
- 포트를 바꾸려면 `.env`에 `WEB_PORT`를 지정한다(`.env.example` 참고).

종료(영구 데이터는 보존):

```powershell
docker compose down
```

**주의:** `docker compose down -v`는 영구 볼륨을 삭제할 수 있으므로 사용하지 않는다. 백업 전에는 `docker volume rm`, DB 파일 삭제, 초기화 스크립트를 실행하지 않는다.

### 백업과 복원

데이터 볼륨 전체를 `backups\` 폴더에 `.tar.gz`와 체크섬(`.sha256`)으로 저장한다. 백업하는 동안 API가 몇 초 멈췄다가 다시 시작된다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/backup.ps1
```

복원은 체크섬과 내용(상대 경로, 링크 없음, 데이터베이스 파일 포함)을 확인한 뒤 빈 볼륨에만 한다. 데이터가 있는 볼륨을 바꾸려면 `-Replace`를 주며, 그때도 먼저 현재 데이터를 백업한다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\datacraft-datacraft-studio-<시각>.tar.gz
```

백업·복원 자체의 검증은 일회용 테스트 스택(`datacraft-e2e`, 포트 3100)에서만 한다:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/backup-restore-check.ps1
```

## 6. 데이터 저장과 보안

- 애플리케이션의 원본/내보내기/SQLite/DuckDB 파일은 로컬 Docker 볼륨에 저장한다.
- 웹 포트는 `127.0.0.1:3000`에만 노출한다. 공개 서버에 배포하지 않는다.
- SQL Studio는 서버의 검증을 통과한 SELECT만 허용한다. 내장 DuckDB가 지원하는 모든 SQL을 무제한 허용하지 않는다.
- 사용자가 올린 데이터는 별도의 보안 규칙을 거쳐 처리하며, 임의 파일 시스템 경로를 쿼리에서 읽지 못하게 한다.
- 업로드 데이터는 Git 저장소에 포함하지 않는다.

## 7. 수용 테스트(구현 완료 후)

1. CSV 업로드, 데이터셋 목록/미리보기/스키마 확인.
2. 전처리 DAG 실행, 새 불변 결과 버전 생성.
3. 내부 데이터셋을 대상으로 SELECT SQL 실행.
4. `DROP TABLE`, `read_csv_auto`, 다중 statement 거부 확인.
5. 저장된 차트와 대시보드 재조회.
6. CSV/Parquet 내보내기, 새 데이터로 재실행.
7. Compose 재시작 후 데이터 보존.
8. 준비된 컨테이너 이미지로 외부 인터넷 없이 핵심 기능 동작.
9. pytest, 타입 검사, lint, Playwright, 보안 테스트 통과.

## 8. 흔한 문제(구현 후 README에 명령 구체화 필요)

- **Docker Desktop이 꺼져 있음:** Docker Desktop을 실행하고 엔진 상태를 확인한다.
- **Docker Desktop이 `...dockerInference` 또는 `...engine.sock: The file cannot be accessed by the system` 오류로 시작되지 않음:** 이전 실행이 남긴 소켓 파일을 Docker가 지우지 못하는 경우다. Docker Desktop을 완전히 종료한 뒤 `%LOCALAPPDATA%\Docker\run` 폴더와 `%LOCALAPPDATA%\docker-secrets-engine` 폴더의 이름을 바꾸고(예: `run.old`) 다시 실행한다. **"Reset to factory defaults"는 이미지와 볼륨(앱 데이터)을 삭제하므로 누르지 않는다.** Docker Desktop을 최신 버전으로 업데이트하는 것을 권장한다.
- **3000번 포트 사용 중:** 포트 점유 앱을 종료하거나 명시적으로 로컬 호스트 매핑을 수정한다.
- **볼륨 권한/데이터 잠금:** 앱 프로세스가 한 번에 하나만 DuckDB 파일을 쓰도록 확인한다.
- **큰 파일 처리 실패:** `PRD.md`의 파일 크기/메모리 제한과 디스크 여유 공간을 확인한다.
- **SQL 거부:** 이 앱은 파일 읽기 함수와 변경 SQL을 허용하지 않는다. 쿼리 AST 및 카탈로그 참조를 확인한다.

## 9. 라이선스 및 오픈소스

소스코드 공개 여부와 라이선스는 소유자가 결정한다. Claude Code는 의존성 라이선스를 확인하고, 별도의 명시적인 라이선스 지시가 없다면 임의의 프로젝트 라이선스를 선언하지 않는다.
