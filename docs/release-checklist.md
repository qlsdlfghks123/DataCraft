# 릴리스 점검표

새 PC나 깨끗한 볼륨에서 README만 보고 설치·확인할 때, 그리고 새 버전을 태그하기 전에 보는 점검표다.
**자동 검사**가 확인하는 항목은 그 명령을 적었고, 자동으로 판정하기 어려운 항목은 **사람이 볼 항목**으로
나눴다. Docker를 쓰는 자동 검사는 모두 일회용 Compose 프로젝트 `datacraft-e2e`(포트 3100, 전용 볼륨)에서
돌며 3000번 스택과 그 데이터 볼륨(`datacraft-studio_datacraft_storage`)을 건드리지 않는다.

릴리스마다의 실제 점검 결과는 5절(v1.1.0), 6절(v1.0.1), 7절(v1.0.0 기록)에 있다. 태그는 점검한 코드에 붙이고, 이미 붙인
태그는 옮기지 않는다(고친 것은 새 패치 버전으로 낸다).

## 1. 정적 검사와 단위·통합 테스트

| 확인 | 명령 (위치) |
|---|---|
| API 형식·린트·타입 | `uv run ruff format --check .`, `uv run ruff check .`, `uv run mypy` (`apps/api`) |
| API 테스트 전체(파서, 업로드 악성 입력, SQL 보안 말뭉치, DAG, 불변 버전, 강제 종료 복구, 모든 경로의 요청 가드, 배포 설정) | `uv run pytest -q` (`apps/api`) |
| 웹 린트·타입·단위 테스트·빌드 | `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` (`apps/web`) |
| E2E 스펙 타입 | `npx --no-install tsc --noEmit` (`tests/e2e`) |
| API 계약과 웹 타입 일치 | `scripts/check-api-contract.ps1` |
| 문서 링크 | `scripts/check-docs.ps1` |
| 공백 오류·추적하면 안 되는 파일 | `git diff --check`, `git status --short` |

## 2. 설치·데모·오프라인·재시작 (`scripts/release-check.ps1`)

빈 볼륨에서 `docker compose up --build -d`로 시작해 아래를 한 번에 확인한다.

| 확인 | 자동 검사 |
|---|---|
| 두 서비스가 `healthy` | `release-check.ps1` 1단계 |
| 웹만 `127.0.0.1`에 공개, API는 호스트 포트 없음 | `release-check.ps1`, `smoke-test.ps1` |
| 다른 출처·CSRF 헤더 없는 변경 요청 거부 | `smoke-test.ps1`, `apps/api/tests/test_security_sweep.py` |
| 오프라인 점검 스택(`tests/e2e/offline.compose.yaml`이 두 컨테이너의 이름 해석을 막음)에서 두 컨테이너 모두 인터넷 이름 해석·접속 불가 | `release-check.ps1` 2단계 |
| PRD 9절 1~6단계: `sales.csv`·`products.csv` 업로드, 품질 진단(중복 행 2개, amount 빈 값 2개, region 빈 값 1개), 노드 편집기로 중복 제거 → amount 빈 값 행 제거 → products 결합(46행), 홈 화면 "최근 실행"에 그 실행, SQL 월별 합계(2026-01 603,000 / 02 546,800 / 03 621,100)와 UPDATE·`read_csv_auto` 거부, 월별 막대 차트를 대시보드에 배치, CSV 내보내기(머리글 + 46행). 브라우저가 앱 밖으로 요청하면 실패 | `tests/e2e/specs/demo.spec.ts` (3단계) |
| 나머지 화면별 E2E(편집기, SQL Studio, 차트, 대시보드, 품질, 내보내기, 이력, 편집 보호: 새로고침·이동 확인·브라우저 재시작 뒤 초안 복구·노드 삭제 실행 취소) | `tests/e2e/specs/*.spec.ts` (3단계) |
| PRD 9절 7단계: `docker compose restart` 뒤 데이터·품질 진단·파이프라인 실행 기록·SQL 답·대시보드·내보낸 파일 유지 | `demo-after-restart.spec.ts` (4단계) |
| 저장소 정합성(`/backend/health`의 `consistency`) | `release-check.ps1` 5단계 |

`scripts/e2e.ps1`은 같은 Playwright 스펙을 오프라인 오버레이 없이 돌린다.

### AI 도우미 단계 (`release-check.ps1` 6단계, 선택 기능, ADR-020)

1~5단계는 AI 도우미가 **꺼진** 스택에서 위 표 그대로 돈다. 6단계는 같은 오프라인 점검 스택에 가짜 OpenAI 서버를
얹고 도우미를 켠 채(`tests/e2e/ai.compose.yaml`, `--profile ai`, 실제 키와 OpenAI는 쓰지 않음) 아래를 확인한다.

| 확인 | 자동 검사 |
|---|---|
| 네 서비스(api, web, ai-relay, fake-openai)가 `healthy` | 6단계 |
| 양성 대조: API에서 `ai-relay:8100` 이름 해석·접속이 **되고**, 웹에서 `api:8000`이 **된다** (아래 "안 된다" 검사가 우연히 통과하지 않게) | 6단계 |
| 도우미를 켜도 API는 인터넷 이름 해석·접속(`1.1.1.1:443`) 불가. 이 스택은 오프라인 오버레이가 API의 이름 서버를 없애므로 이름 해석 검사는 2단계를 되풀이하고, **IP 주소로 직접 접속이 안 되는 것이 인터넷으로 가는 길이 없다는 증거**다 | 6단계 |
| API → 중계의 바깥쪽 네트워크(`fake-openai:8200`) 불가, 웹 → 중계(`ai-relay:8100`)·`fake-openai:8200` 불가 | 6단계 |
| `OPENAI_API_KEY`: api·web 컨테이너에서 `printenv`가 종료 코드 1, 중계에서는 값이 있음(양성 대조) | 6단계 |
| 중계 컨테이너에 volume·bind 마운트가 없고 `/app/storage`·`/tmp`는 tmpfs, 루트 파일 시스템 읽기 전용, healthcheck `healthy` | 6단계 (`docker inspect`) |
| `/backend/assistant/status`가 `ready`(모델 `gpt-5.4-mini`) | 6단계 |
| `smoke-test.ps1`이 AI 스택에서도 통과 | 6단계 |
| SQL·파이프라인 질문 → 제안 → 검사 → 적용 → 실행/되돌리기, "보낼 내용 보기"에 데이터 값·물리 테이블 이름 없음, 브라우저가 앱 밖으로 요청 0 | `tests/e2e/specs/assistant.spec.ts` (`DATACRAFT_E2E_AI=1`일 때만) |
| 답이 가짜 OpenAI 서버에서 왔고(서버 로그 `200 sql_answer`·`200 pipeline_answer`), api·web·중계 로그에 질문 표식과 키가 없음(양성 대조 `ai relay generate`는 있음) | 6단계 |

가짜 서버는 `Authorization` 헤더, `store: false`, 엄격한 JSON 스키마를 어기는 요청을 거부하므로 중계가 이를
빠뜨리면 이 단계가 실패한다. 다만 중계가 진짜 OpenAI로 나가지 않는다는 보장은 가짜 서버가 아니라 오버레이의 `dns`
설정과 네트워크 배치가 한다.

**점검 스크립트의 보호 장치.** 사용자의 `.env`에 `COMPOSE_PROFILES=ai`와 실제 키가 있어도 점검 스택에 중계와
키가 따라 들어오지 않게, `release-check.ps1`, `e2e.ps1`, `backup-restore-check.ps1`은 시작할 때
`COMPOSE_PROFILES`를 어떤 서비스도 쓰지 않는 이름으로 덮어쓰고(끝에 원래 값을 되돌림), `e2e.ps1`과
`release-check.ps1`은 `DATACRAFT_E2E_AI`도 지운다(AI 단계만 다시 켠다). 정리용 `down -v`는 모두 `--profile ai`와
AI 오버레이를 함께 줘서, 앞선 실행이 남긴 중계·가짜 서버도 지운다. AI 단계의 키는 오버레이에 적힌 가짜 값
`test-key-not-secret`이다.

**네트워크에 관한 주장의 범위.** 이 점검표가 확인하는 것은 (1) 앱 실행에 인터넷이 필요 없다(오프라인 점검
스택에서 데모 전체 통과), (2) 점검한 흐름에서 브라우저가 앱 밖으로 보낸 요청이 0이다(`demo.spec.ts`)의 두
가지다. 일반 배포(`compose.yaml`)에서 네트워크로 인터넷 경로가 막힌 것은 내부 `backend` 네트워크에만 있는 API
컨테이너뿐이다. 웹 컨테이너는 포트를 공개하려고 `frontend` 네트워크에도 연결되어 있어, 앱 코드에 외부 요청이
없을 뿐 네트워크로 막혀 있지는 않다. 오프라인 오버레이도 이름 해석만 막으므로 IP 주소로 직접 나가는 경로까지
막았다고 주장하지 않는다.

## 3. 데이터 보호 (`scripts/backup-restore-check.ps1`, pytest)

| 확인 | 자동 검사 |
|---|---|
| 데이터셋·파이프라인 실행·차트·대시보드·품질 진단·내보내기를 만든 뒤 백업 → 볼륨 삭제 → 깨끗한 볼륨에 복원 → API 응답이 모두 같음 | `backup-restore-check.ps1` |
| 손상된 백업, `-Replace` 없이 데이터가 있는 볼륨에 복원은 거부 | 같은 스크립트 |
| 버전 불변, 실패한 가져오기·실행은 아무것도 게시하지 않음, 강제 종료 뒤 복구, 마이그레이션 전 카탈로그 사본 | pytest (`test_crash_recovery.py`, `tests/db/test_migrations.py` 등) |
| 숫자 정밀도: CSV·Parquet의 `12345678901234567.89`와 정수 합계 `9007199254740993`이 불러오기·미리보기·파이프라인·SQL·차트 표·내보내기에서 같은 값(ADR-017) | pytest (`test_precision_flow.py`, `test_nodes_decimal.py`, `test_parsing.py`) |
| 긴 작업: 가져오기 시간 한도(읽기·해시·적재)·동시 실행 제한, 파이프라인 원본 읽기·결합 행 수 계산의 취소, 멈춘 작업은 아무것도 남기지 않음(ADR-019) | pytest (`test_long_work.py`) |

## 4. 깨끗한 설치와 사람이 볼 항목

### 깨끗한 설치 (clean-install acceptance)

새 PC를 흉내 내려고 저장소를 새 폴더로 `git clone`해(`.env`, `node_modules`, `.venv`, 빌드 캐시 없음)
README 2절의 명령만 쓴다. 3000번 스택을 건드리지 않도록 프로젝트 이름과 포트만 바꾼다.

```powershell
git clone <저장소> datacraft-clean
cd datacraft-clean
Copy-Item .env.example .env        # WEB_PORT=3100, 한도 몇 개를 기본값과 다르게
docker compose -p datacraft-e2e up --build -d
docker compose -p datacraft-e2e ps
powershell -ExecutionPolicy Bypass -File scripts/smoke-test.ps1 -WebPort 3100 -Project datacraft-e2e
# 브라우저로 http://localhost:3100 확인 후
docker compose -p datacraft-e2e down -v
```

**주의:** 복제한 폴더에서 `-p` 없이 `docker compose`를 실행하면 `compose.yaml`의 `name: datacraft-studio`
때문에 사용자 스택과 같은 프로젝트·볼륨을 쓴다. 점검할 때는 항상 `-p datacraft-e2e`를 준다.

### 사람이 볼 항목

1. **키보드만으로:** Tab으로 왼쪽 메뉴, 홈 카드의 링크, 데이터셋 업로드 컨트롤, 파이프라인 팔레트 버튼과
   "입력 연결" 선택, 대시보드 편집의 위젯 이동·크기 버튼, 설정의 "되돌리기"에 초점 표시가 보이는지.
2. **차트 대체 표:** 차트마다 "표로 보기"로 같은 숫자를 표로 볼 수 있는지.
3. **오류 문구:** 잘못된 파일 업로드, 거부된 SQL, 미완성 파이프라인 실행, 쓰이는 데이터셋 보관에서 한국어로
   이유를 말하고 내부 경로·스택 추적이 보이지 않는지.
4. **설정 화면:** "서비스 상태"가 `정상 · v<릴리스 버전>`이고 "사용 제한" 값(가져오기 최대 처리 시간·동시에
   불러올 수 있는 파일 수 포함)이 `.env`에 적은 값과 같은지.
5. **홈 화면:** 최근 데이터셋·최근 실행·저장된 대시보드가 실제 항목을 보여 주는지.
6. **바탕화면 아이콘(`scripts/open-app.ps1`):** Docker Desktop을 끈 뒤 아이콘을 누르면 진행 창이 뜨고 앱 창이
   열리는지. 스크립트 동작은 창 없이도 확인한다:
   `powershell -ExecutionPolicy Bypass -File scripts/open-app.ps1 -Project datacraft-e2e -Port 3100 -NoWindow`
   (컨테이너 없음·실행 중·멈춤에서 `READY`, 끝나면 `docker compose -p datacraft-e2e down -v`).
   앱 창을 닫으면 앱 컨테이너가 멈추고, 다른 컨테이너가 없으면 Docker Desktop이 꺼지고 1분 안에 작업 관리자에서
   VmmemWSL이 사라지는지, 다른 컨테이너가 있으면 끌지 묻는지(ADR-033, `%LOCALAPPDATA%\DataCraftStudio\launcher.log`).
7. **편집 보호:** 차트 이름을 고친 뒤 왼쪽 메뉴를 누르면 "저장하고 이동 / 변경 버리고 이동 / 계속 편집"을 묻고,
   새로고침하면 "이 브라우저에 저장하지 않은 편집 내용이 있습니다"와 복구·버리기가 나오는지.
8. **숫자 정밀도:** `amount` 열에 `12345678901234567.89`가 있는 CSV를 불러오면 자료형이 "정밀 소수"이고
   미리보기·차트 "표로 보기"에 자릿수가 그대로 보이며, 차트 아래에 근삿값 안내가 붙는지.
9. **AI 도우미(선택): 실제 키로 질문 한 번 — 사용자가 직접.** 개발 도구와 점검 스크립트는 실제 키를 입력하거나
   읽지 않고 실제 OpenAI를 부르지 않는다. 켜려는 사용자가 README 6절대로 `.env`에 키를 넣고 SQL 화면에서 질문
   하나를 보내, (a) 설정 화면이 `연결됨 (gpt-5.4-mini)`인지, (b) "보낼 내용 보기"에 데이터 값이 없는지, (c) 답의
   SQL이 "편집기에 넣기"로 들어가고 직접 "실행"해야만 실행되는지, (d) OpenAI 대시보드에 요청이 한 건 보이는지,
   (e) 끄는 절차(`docker compose rm --stop --force ai-relay` 뒤 `docker compose up -d`) 뒤 `꺼짐`이 되는지
   확인한다.

## 5. v1.1.0 점검 결과

선택 기능인 AI 도우미(T34~T39, ADR-020)가 들어간 버전이다. 같은 개발 PC(Windows 11 Home, Intel Core 7 150U,
15.7 GB, Docker 29.9.3)에서 2026-11-24에 최종 코드(브랜치 `feat/ai-assistant`, 커밋 `af8fccc`)로 점검했다.
태그 `v1.1.0`은 이 결과를 적은 문서 커밋에 붙으며(로컬 태그, 푸시하지 않음), `af8fccc`와는 문서만 다르다. 원본
로그는 Git 밖의 `logs/t39/`에 있다(`final-*.log`가 최종 코드 기준).

v1.1.0에 들어간 것: `ai-relay` 서비스와 Compose 프로필 `ai`(T35), API `/assistant/*`와 제안 검증(T36), SQL
Studio·파이프라인 편집기의 AI 도우미 창과 설정 화면 상태(T37, T38), 가짜 OpenAI 서버 E2E와 `release-check.ps1`의
AI 단계(T39). 마이그레이션은 없다. 실제 OpenAI 키는 점검에 쓰지 않았다.

### 자동 검사

| 검사 | 결과 |
|---|---|
| `ruff format --check` / `ruff check` / `mypy` | 통과 (134개 파일 이미 형식 맞음 / 통과 / 126개 파일 문제 없음) |
| API `pytest -rfE` | **2,036 통과, 1 건너뜀**(Windows 심볼릭 링크 권한), 실패 0, 6분 25초(`2036 passed, 1 skipped in 385.83s`). v1.0.1보다 161건 많음(중계·도우미 API·프롬프트·배포 설정 시험 등). 로그 `logs/t39/api-pytest-final-fix.log` |
| 웹 `lint` / `typecheck` / `npm test` / `build` | 통과 / 통과 / **494 통과**(37개 파일) / 통과. 로그 `logs/t39/web-test-final-fix.log`, `web-build-final-fix.log` |
| `tests/e2e`: `tsc --noEmit` | 통과 |
| `check-api-contract.ps1`, `check-docs.ps1`, `git diff --check` | 통과 (OpenAPI 스냅숏과 웹 타입 일치, 문서 참조 7개 가이드 모두 확인) |
| `release-check.ps1` | **통과** (`Release check passed.`, 종료 코드 0, `PASS` 72줄·`FAIL` 0줄): 1~5단계(오프라인 스택, `smoke-test.ps1` 21항목, Playwright **26개 통과·3개 건너뜀**, 재시작 뒤 정상, `demo-after-restart` 1개 통과, 정합성)와 AI 단계(`smoke-test.ps1`이 AI 시험 스택에서도 통과, `assistant.spec.ts` 2개 통과, 답이 가짜 OpenAI 서버에서 왔고 질문·키가 api·web·중계 로그에 없음). 로그 `logs/t39/final-release-check.log` |
| `e2e.ps1` | **통과** (종료 코드 0): Playwright **26개 통과, 3개 건너뜀**(`26 passed (1.6m)`, `3 skipped`). 로그 `logs/t39/final-e2e.log` |
| `backup-restore-check.ps1` | **13/13 통과** (`All backup and restore checks passed.`, 종료 코드 0). 로그 `logs/t39/final-backup-restore-check.log` |

### 깨끗한 설치

- `af8fccc`를 저장소 밖 새 폴더로 `git clone -b feat/ai-assistant`(`.env`·`node_modules`·`.venv` 없음), `.env.example`을
  `.env`로 복사해 `WEB_PORT=3100`과 기본값이 아닌 한도 셋(가져오기 200초, 동시 가져오기 2개, 파이프라인 900초)을
  적었다. 도우미는 끈 채(`COMPOSE_PROFILES`·키 없음)다.
- `docker compose -p datacraft-e2e up --build -d`: 두 서비스 `healthy`(빌드 캐시가 있어 39초), 공개 포트는
  `127.0.0.1:3100->3000` 하나, API는 `8000/tcp`(호스트 공개 없음). `--no-cache` 빌드는 하지 않았다(이미지는
  릴리스 점검 중 같은 코드로 만들었다).
- `smoke-test.ps1 -WebPort 3100 -Project datacraft-e2e` 통과(`SMOKE TEST PASSED.`). `/backend/health`: `ok`, 버전
  **1.1.0**, 저장 공간·카탈로그·분석 저장소·정합성 모두 `ok`. `/backend/settings/limits`: 가져오기 200초, 동시
  가져오기 2개, 파이프라인 900초로 `.env` 값이 전달됨.
- `/backend/assistant/status`: `{"state":"off","model":null}`. `ai-relay` 컨테이너 없음(`docker ps -a`).
- 점검 뒤 `docker compose -p datacraft-e2e down -v`로 지웠고 복제한 폴더도 지웠다. 남은 볼륨은 사용자 볼륨
  `datacraft-studio_datacraft_storage`(와 이 프로젝트와 무관한 `supabase_*` 둘)이며 점검 전후 목록이 같다
  (`logs/t39/final-volumes-before.txt`, `final-volumes-after.txt`). `datacraft-e2e` 컨테이너·네트워크는 남지 않았다.
  로그 `logs/t39/final-clean-install.log`.
- 도우미 켜기·끄기 절차(README 6절)는 가짜 키 `test-key-not-secret`과 가짜 서버로 `release-check.ps1` AI 단계와
  `assistant.spec.ts`가 확인했다.

### 사람이 볼 항목

**NOT RUN**: 4절 1~9번은 사람이 직접 화면을 보고 확인하는 항목이라 개발 도구가 하지 않았다. 이번 버전에서 바뀐 화면
(SQL 화면·파이프라인 편집기의 도우미 창, 설정 화면의 "AI 도우미" 줄)은 컴포넌트 시험(웹 494개)과 Playwright
`assistant.spec.ts`(가짜 OpenAI 서버)로 확인했다. 4절 1~8번은 다음 사용자 확인 때 이 화면을 중심으로 본다.
**4절 9번 "실제 키로 질문 한 번"은 사용자가 자신의 키로 직접 한다**(개발 도구는 실제 키를 입력하거나 읽지 않으며
실제 OpenAI를 부르지 않는다).

### 사용하는 3000번 스택

점검은 모두 일회용 `datacraft-e2e` 스택에서 했고 사용하는 3000번 스택(프로젝트 `datacraft-studio`)과 그 볼륨은
건드리지 않았다.

2026-11-24, 사용자의 승인을 받아 3000번 스택을 v1.1.0으로 올렸다. `scripts/backup.ps1`로 먼저 백업했고
(`backups\datacraft-datacraft-studio-20261124-213122.tar.gz`, 32,026바이트, 파일 10개, SHA-256 일치) 그다음
`docker compose up --build -d`로 두 컨테이너를 다시 만들었다(둘 다 `healthy`, 새 내부 네트워크 `ai_link`만 추가됨).
올리기 전후로 데이터셋·파이프라인·최근 실행·차트·대시보드·보관 목록과 상세 5개(데이터셋 2개, 파이프라인, 차트 데이터,
대시보드)의 API 응답이 같았고, `/backend/health`의 버전만 1.0.1에서 1.1.0으로 바뀌었다. 마이그레이션은 없다.
`.env`에 도우미 줄이 없으므로 도우미는 꺼져 있다(`/backend/assistant/status`: `off`, `ai-relay` 컨테이너 없음).
기록: `logs/live-update-v1.1.0/`. 도우미를 켜는 것은 별도 단계로, 사용자가 `.env`에 키를 직접 넣는다(README 6절).

## 6. v1.0.1 점검 결과

2026-11-20~21, 같은 개발 PC(Windows 11 Home, Intel Core 7 150U, 15.7 GB, Docker 29.9.3)에서 버전 커밋
`dbb9d37`로 실행했다. 태그 `v1.0.1`은 이 결과를 적은 문서 커밋에 붙으며, `dbb9d37`과는 문서
(`docs/release-checklist.md`, `TASKS.md`, `CLAUDE_CONTINUE_PROMPT.md`)만 다르다. 원본 로그는 Git 밖의 `logs/t29/`,
작업별 로그는 `logs/t25/`, `logs/t26/`, `logs/t28/`에 있다.

v1.0.1에 들어간 것(2026-11-16 검토 보고서의 우선 수정 항목): T25 숫자 정밀도(ADR-017), T26 편집 보호(ADR-018),
T27 차트 미리보기와 설정 일치, T28 긴 작업의 시간 한도·취소·동시 실행 제한(ADR-019).

### 자동 검사

| 검사 | 결과 |
|---|---|
| `ruff format --check` / `ruff check` / `mypy` | 통과 (121개 파일 / 통과 / 113개 파일 문제 없음) |
| API `pytest -q` | **1,875 통과, 1 건너뜀**(Windows 심볼릭 링크 권한), 실패 0. v1.0.0보다 77건 많음(숫자 정밀도 파싱·노드·전 구간 시험, 긴 작업 시험 등) |
| 웹 `lint` / `typecheck` / `npm test` / `build` | 통과 / 통과 / **363 통과**(29개 파일) / 통과 |
| `tests/e2e`: `tsc --noEmit` | 통과 |
| `check-api-contract.ps1`, `check-docs.ps1`, `git diff --check` | 통과 |
| `release-check.ps1` | **11개 항목 모두 통과**: 오프라인 점검 스택 기동, API 이름 해석·접속 불가, 웹 이름 해석 불가, `127.0.0.1:3100`만 공개, API 포트 없음, `smoke-test.ps1`(21항목) 통과, Playwright **26개 통과**(1개는 재시작 뒤 실행용으로 건너뜀, 새 `unsaved-edits.spec.ts` 6개 포함), 재시작 후 정상, `demo-after-restart` 통과, 정합성 정상 |
| `backup-restore-check.ps1` | **13개 항목 모두 통과** |

작업 중 검사에서 찾아 고친 것: 저장된 "행 수" 차트가 열자마자 "저장하지 않은 변경 사항"으로 보이던 v1.0.0
버그(T26, 이탈 확인 E2E가 찾음), 시간이 다 되어 중단된 DuckDB 적재가 원인 대신 `TransactionException`을
내던 문제(T28, 단위 시험이 찾음), 부하가 있을 때 실패하던 보관 목록 테스트의 경쟁 조건(`784b7df`).

### 깨끗한 설치

- `dbb9d37`을 저장소 밖 새 폴더로 `git clone`(`.env`·`node_modules`·`.venv` 없음), `.env.example`을 `.env`로
  복사해 `WEB_PORT=3100`과 기본값이 아닌 한도 셋(가져오기 200초, 동시 가져오기 2개, 파이프라인 900초)을 적었다.
- `docker compose -p datacraft-e2e build --no-cache` 뒤 `up -d`: 빌드 시작부터 두 서비스 `healthy`까지 212초,
  공개 포트는 `127.0.0.1:3100->3000` 하나, API는 `8000/tcp`(호스트 공개 없음).
- `smoke-test.ps1 -WebPort 3100 -Project datacraft-e2e` 통과. `/backend/health`: `ok`, 버전 **1.0.1**, 저장 공간·
  카탈로그·분석 저장소·정합성 모두 `ok`. `/backend/settings/limits`: 가져오기 200초, 동시 가져오기 2개,
  파이프라인 900초로 `.env` 값이 전달됨.
- **바탕화면 실행기(`scripts/open-app.ps1 -Project datacraft-e2e -Port 3100 -NoWindow`)**: 실행 중 1초,
  멈춘 컨테이너 31초(컨테이너 ID 그대로, 새로 만들지 않음), 컨테이너 없음 32초 — 세 경우 모두 `READY`.
  v1.0.0 태그에는 없던 실행기가 이 버전에는 들어 있다.
- 점검 뒤 `docker compose -p datacraft-e2e down -v`로 지웠고, 남은 볼륨은 사용자 볼륨
  `datacraft-studio_datacraft_storage` 하나다.

### 사람이 볼 항목

이번 패치에서 바뀐 화면(편집 보호의 확인 창·초안 복구, 차트의 근삿값 안내와 정확한 값 표, 업로드의 취소 가능
단계 표시, 실행 패널의 저장 중 안내, 설정 화면의 새 한도 두 줄)은 컴포넌트 시험과 Playwright로 확인했다.
4절의 키보드·대비·문구 점검을 사람이 내장 브라우저로 다시 하지는 않았다(**NOT RUN**: 이번 변경은 새 대화상자와
안내 문장이 대부분이며, 대화상자는 Base UI `AlertDialog`의 초점 가두기·Esc 닫기를 그대로 쓴다). 다음 릴리스
점검이나 사용자 확인 때 4절 1·7·8번을 본다.

### 사용하는 3000번 스택

점검은 모두 일회용 `datacraft-e2e` 스택에서 했다. 사용하는 3000번 스택은 README 3절의 업데이트 절차(백업 →
받기 → 다시 빌드)로 올린다. v1.0.1에는 마이그레이션이 없고, 이미 저장된 데이터셋 버전의 자료형은 바뀌지 않는다.

## 7. v1.0.0 점검 결과 (기록)

2026-11-16, 개발 PC(Windows 11 Home, Intel Core 7 150U, 15.7 GB, Docker 29.9.3)에서 실행했다. 사람이 볼 항목을
확인하다 찾은 두 문제를 고친 뒤(`1f9cd58`, `4c40228`) 최종 코드(`c3f3e5e`, E2E 스펙 수정 포함)에서 릴리스
점검을 다시 돌렸다. 원본 로그는 Git 밖의 `logs/t23/`에 있다.

### 자동 검사

| 검사 | 결과 |
|---|---|
| T23 시작 전 기준선 | API pytest 1,774 통과·1 건너뜀, 웹 Vitest 300 통과, lint·typecheck 통과 |
| `ruff format --check` / `ruff check` / `mypy` | 통과 (118개 파일 / 통과 / 110개 파일 문제 없음) |
| API `pytest -q` | **1,798 통과, 1 건너뜀**(Windows에서 심볼릭 링크 권한이 없어 건너뛰는 업로드 경로 시험), 실패 0 |
| 웹 `lint` / `typecheck` / `npm test` / `build` | 통과 / 통과 / **305 통과**(25개 파일) / 통과 |
| `tests/e2e`: `tsc --noEmit` | 통과 |
| `check-api-contract.ps1`, `check-docs.ps1`, `git diff --check` | 통과 |
| `release-check.ps1` (최종 코드) | **11개 항목 모두 통과**: 빈 볼륨에서 빌드·기동, API·웹 컨테이너 모두 인터넷 이름 해석·접속 불가, `127.0.0.1:3100`만 공개, API 포트 없음, `smoke-test.ps1` 통과, Playwright 20개 통과(1개는 재시작 뒤 실행용으로 건너뜀), 재시작 후 정상, `demo-after-restart` 통과, 정합성 정상 |
| `release-check.ps1` 실행 기록 | 1회차(`3eb59bf` 코드): 11개 통과. 2회차(두 화면 수정 뒤): 새로 넣은 E2E 단계 두 개가 실패 — 차트 상자 locator가 안쪽 SVG까지 잡음, Delete는 *선택된* 노드만 지우는데 테스트가 선택을 풀어 둠(키보드 경로는 Tab → Enter → Delete). 대시보드 테스트가 중간에 멈추며 남긴 "E2E 매출 대시보드 …"를 `demo-after-restart`가 이름 일부로 잡아 함께 실패. 테스트를 고치고 이름을 정확히 맞추게 한 3회차에서 모두 통과 |
| `backup-restore-check.ps1` | **13개 항목 모두 통과**(백업, `-Replace` 없는 덮어쓰기·손상된 백업 거부, 깨끗한 볼륨에 복원, 모든 항목 동일, 복원 뒤 쿼리 결과). `3eb59bf` 코드에서 실행했고, 그 뒤 바뀐 것은 웹 화면 스타일과 E2E 스펙뿐이다 |

`scripts/e2e.ps1`은 따로 돌리지 않았다. 같은 Playwright 스펙 전체를 `release-check.ps1`이 오프라인
오버레이와 함께 돌렸다.

### 깨끗한 설치

- 커밋 `3eb59bf`를 새 폴더로 `git clone`(`.env`·`node_modules`·`.venv` 없음), `.env.example`을 `.env`로
  복사해 `WEB_PORT=3100`과 기본값이 아닌 한도 넷(파이프라인 900초, 결합 5,000,000행, 임시 디스크 1,024 MiB,
  품질 진단 90초)을 적었다.
- `docker compose -p datacraft-e2e build --no-cache`(새 PC처럼 빌드 캐시 없이) 뒤
  `docker compose -p datacraft-e2e up --build -d`: 시작부터 두 서비스 `healthy`까지 283초, 공개 포트는
  `127.0.0.1:3100->3000` 하나.
- `smoke-test.ps1 -WebPort 3100 -Project datacraft-e2e` 통과. `/backend/health`: `ok`, 버전 1.0.0, 저장 공간·
  카탈로그·분석 저장소·정합성 모두 `ok`. `/backend/settings/limits`와 설정 화면이 `.env` 값(900초,
  5,000,000행, 90초)을 보여 줌. 이 값은 이번에 고친 `compose.yaml` 전달 없이는 기본값으로 나왔다.
- 같은 스택에 `demo.spec.ts`(PRD 9절 1~6단계) 5개 통과.
- **업데이트 절차(README 3절)**: 그 스택에서 `backup.ps1 -Project datacraft-e2e`(10개 파일, 체크섬) →
  `git pull`(`3eb59bf..1f9cd58` fast-forward) → `docker compose -p datacraft-e2e up --build -d` → 38초 뒤
  `healthy`, 데모 데이터·대시보드 그대로.

### 사람이 볼 항목 (내장 브라우저, 1366×850)

| 항목 | 결과 |
|---|---|
| 키보드 초점 | 첫 Tab에 "본문으로 건너뛰기"가 나타나고, 왼쪽 메뉴, 홈 카드의 링크(새 "최근 실행" 포함), 업로드 파일 선택, 파이프라인 이름·설정·실행 버튼과 노드 팔레트 11개, 대시보드 편집의 이동·크기·빼기 버튼 8+1개, 차트 선택, "표로 보기", 설정의 "‘월별 매출 정리’ 되돌리기"가 모두 초점 표시를 보였다. **문제 1:** 캔버스의 노드 카드는 초점을 받아도 표시가 없었다(React Flow가 노드 초점 외곽선을 지움) → `4c40228`에서 고치고 E2E 회귀 검사 추가. 연결선은 초점을 받으면 선 색이 진해진다 |
| 차트 대체 표 | 대시보드 타일에서 Enter로 "표로 보기"를 열면 2026-01 603,000 / 02 546,800 / 03 621,100으로 차트와 같은 숫자. **문제 2:** 표를 열면 타일 안 차트가 96px로 눌려 막대가 보이지 않았다 → `1f9cd58`에서 표가 열려 있는 동안 차트를 192px 이상으로 두고 타일이 스크롤되게 고침(E2E 회귀 검사 추가, 업데이트 뒤 화면에서 192px 확인) |
| 오류 문구 | 내용이 XLSX가 아닌 `.xlsx` 업로드: "파일을 불러오지 못했습니다 / 파일 내용이 XLSX 형식과 일치하지 않습니다." `read_csv_auto('/etc/passwd')`: "실행할 수 없는 쿼리입니다 / FROM 뒤에는 데이터셋 이름만 쓸 수 있습니다…", 거부 사유 `TABLE_NOT_ALLOWED`. 파이프라인이 쓰는 `sales` 보관: "이 데이터셋을 사용하는 항목이 있어 보관할 수 없습니다… 파이프라인 ‘월별 매출 정리’". 모두 요청 ID만 덧붙고 내부 경로·스택 추적 없음 |
| 설정 화면 | "서비스 상태" 분석 서버 `정상 · v1.0.0`, 나머지 `사용 가능`/`정상`. "사용 제한"이 `.env` 값과 같음 |
| 홈 화면 | 최근 데이터셋 3개(행 수), 최근 실행 "월별 매출 정리 · 46행 · 성공", 저장된 대시보드 "매출 대시보드 · 차트 1개" |
| 보관 되돌리기 | 파이프라인을 보관한 뒤 설정의 "되돌리기"를 키보드(Enter)로 눌러 "‘월별 매출 정리’을(를) 되돌렸습니다." |

### 바탕화면 아이콘 (T24, 2026-11-16)

`open-app.ps1 -Project datacraft-e2e -Port 3100 -NoWindow`로 일회용 스택에서:

| 경우 | 결과 |
|---|---|
| 컨테이너 없음 | 설치된 이미지로 만들고(`up -d --no-build`) 27초 뒤 `READY` |
| 이미 실행 중 | 0.4초에 `READY` |
| 멈춘 컨테이너 | `start`로 25초 뒤 `READY`, 컨테이너 ID 그대로(새로 만들지 않음) |
| 응답 없음(`-Port 3999 -AppTimeout 5`) | 한국어 오류 문장과 종료 코드 1 |

실제 바탕화면 아이콘: `docker desktop stop`으로 Docker Desktop을 끈 뒤 아이콘을 누르자 10초 안에 진행 창,
22초에 앱 응답, 24초에 진행 창이 닫히고 Edge 앱 창이 열렸다. 3000번 스택은 같은 v1.0.0 컨테이너로 돌아왔고
상태 검사 네 항목 모두 `ok`. 로그는 `logs/t23/open-app-check.log`.

### 알려진 한계

v1.0.0에 없는 기능과 PRD와 다른 점은 README 1절과 `docs/decisions/ADR-016-v1-release-scope.md`에 있다.
자동 점검은 모두 일회용 `datacraft-e2e` 스택에서 했다. 사용하는 3000번 스택은 점검과 별개로 README 3절의
업데이트 절차(백업 → 받기 → 다시 빌드)로 올린다.
