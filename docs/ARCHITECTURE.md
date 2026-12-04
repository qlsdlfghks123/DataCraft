# ARCHITECTURE.md — DataCraft Studio 기술 설계

## 1. 핵심 설계 결정(ADR)

- **ADR-001 / Local-only:** Windows 한 대에서만 돈다. 처음에는 Docker Compose 기반이었고(외부 공개 포트 `127.0.0.1:3000` 하나), 지금 기본 설치는 Docker 없이 도는 데스크톱 앱이다(ADR-036·037, 모든 포트가 `127.0.0.1`). Compose는 개발·점검·되돌아가기용으로 남는다. 모바일/원격 클라이언트와 클라우드 서비스는 범위 밖.
- **ADR-002 / No runtime LLM — 대체됨(ADR-020):** 분석과 진단은 SQL, Polars, DuckDB, 검증 규칙 및 통계 알고리즘으로 구현한다. 모델 SDK·API 키·모델 서버를 런타임에 넣지 않는다. 핵심 기능에는 이 원칙이 그대로 남고, 선택 기능인 AI 도우미만 ADR-020이 예외로 허용한다.
- **ADR-003 / Split storage:** SQLite는 메타데이터와 작업 상태, DuckDB는 실제 데이터셋 행을 보관하며 원본과 내보내기는 볼륨 파일로 보관한다.
- **ADR-004 / Single DuckDB owner:** 단일 API 프로세스가 내장 DuckDB 파일을 관리한다. 파일을 복수 프로세스에서 동시 read/write하지 않는다. 모든 연결과 쓰기 트랜잭션은 AnalyticsStore를 통해 관리하고 쓰기는 직렬화한다. Uvicorn worker=1. 자동 재시작/별도 CLI가 DB 파일을 동시에 열지 않도록 개발 스크립트에서 명시한다.
- **ADR-005 / Transform engine:** 타입이 정의된 DAG → 검증 → 위상 정렬 → Polars LazyFrame 연산 → 결과 물리화 → DuckDB 등록 → 메타데이터 커밋 순서로 처리한다.
- **ADR-006 / Safe SQL:** 읽기 전용 쿼리만 허용. SQL AST·함수·테이블 allowlist와 DuckDB 외부 접근 비활성화를 조합한다. 검사 실패 시 거부한다.
- **ADR-007 / No operational Redis dependency:** MVP는 SQLite 기반 작업 이력과 로컬 단일 프로세스 실행기를 사용한다. 작업이 장시간 이어질 때 안전한 취소·재시작 정책을 구현하고 재시작 시 `running` 작업을 `interrupted`로 처리한다.
- **ADR-008 / Pipeline runs:** 파이프라인 실행은 API 프로세스 안의 단일 백그라운드 실행기가 순서대로 처리한다. 실행 요청은 즉시 응답하고 진행 상태·취소·수동 재시도를 제공하며, 자동 재시도는 하지 않는다. 상세: `docs/decisions/ADR-008-pipeline-run-execution.md`.
- **ADR-009 / SQL sandbox:** 사용자가 쓴 SQL 텍스트는 실행하지 않는다. 검증한 AST에서 다시 생성한 SQL만 읽기 전용 트랜잭션에서 실행하고, 테이블은 데이터셋 이름으로 쓰면 서버가 물리 테이블로 바꿔 넣는다. 상세: `docs/decisions/ADR-009-sql-sandbox.md`.
- **ADR-010 / SQL Studio API:** 쿼리는 요청 안에서 동기로 실행하고, 클라이언트가 만든 `query_id`로 다른 요청이 취소한다. 검사 엔드포인트는 거부를 정상 응답으로 돌려준다. `saved_query`·`query_history` 테이블은 보류. 상세: `docs/decisions/ADR-010-sql-studio-api.md`.
- **ADR-011 / Charts:** 차트는 닫힌 타입 설정(열·집계·기간 단위·상한)이며, 데이터는 AnalyticsStore가 그 설정에서 직접 만든 쿼리로 계산하고 반환량을 제한한다. 차트는 데이터셋 버전에 고정된다. 화면은 `/charts`. 상세: `docs/decisions/ADR-011-charts.md`.
- **ADR-012 / Dashboards and references:** 대시보드 배치는 `dashboard_widget` 행으로 저장해 외래 키가 대시보드에 올라간 차트를 지킨다. 데이터셋·파이프라인은 삭제 대신 보관하며, 차트·파이프라인·실행이 쓰는 데이터셋은 보관할 수 없다. 상세: `docs/decisions/ADR-012-dashboards-and-references.md`.
- **ADR-013 / Data quality reports:** 품질 진단은 닫힌 규칙(이상치 IQR/Z-점수, 빈 값·형식 혼합 기준)과 고정 정의로 모든 행을 계산하며, 이상치는 오류가 아니라 ‘참고’다. 결과는 버전·규칙별로 `quality_report`에 저장해 다시 계산하지 않는다. 계산은 요청 안에서 한 번에 하나, 시간 예산 하나로 묶고 넓은 표는 열을 나눠 계산한다. 상세: `docs/decisions/ADR-013-data-quality-reports.md`.
- **ADR-014 / Exports:** 내보내기는 API 프로세스가 DuckDB에서 Arrow 배치로 읽어 Polars/PyArrow로 `exports/.staging`에 쓰고, 완성된 파일만 `exports/<uuid>.<ext>`로 옮겨 `export_file`에 기록한다. CSV는 UTF-8(BOM)이며 수식으로 시작하는 글자 칸(`= + - @`, 탭, CR, 전각 문자) 앞에 작은따옴표를 붙인다. 같은 버전·형식은 다시 쓰지 않는다. SQL Studio 결과 내보내기는 넣지 않았다. 상세: `docs/decisions/ADR-014-exports.md`.
- **ADR-015 / History and backup:** 출처는 이미 있는 기록(원본 파일, 실행·리비전·정확한 입력 버전)에서 읽는다. 버전 비교는 같은 데이터셋의 두 버전 사이에서 열 변화와, 같은 이름·자료형 열 기준의 다중집합 행 차이(`EXCEPT ALL`)를 보여 준다. 보관은 되돌릴 수 있고 물리 삭제는 없다. 백업은 API를 멈춘 상태에서 볼륨 전체를 tar.gz(+SHA-256)로, 복원은 체크섬·경로 검사 후 빈 볼륨에만(교체는 `-Replace`와 사전 백업) 한다. 상세: `docs/decisions/ADR-015-history-and-backup.md`.
- **ADR-016 / v1.0.0 release scope:** v1.0.0은 PRD 범위를 ADR-008~015에서 정한 차이(대시보드 필터·표 위젯 없음, 삭제 대신 보관, 저장 쿼리 없음, SQL 결과 직접 내보내기 없음 등)와 함께 출시하며 그 목록을 한곳에 둔다. 홈 화면 "최근 실행"은 `GET /pipeline-runs`로 채우고, `.env.example`에 적은 설정은 모두 `compose.yaml`이 전달하는지 테스트로 검사한다. 상세: `docs/decisions/ADR-016-v1-release-scope.md`.
- **ADR-017 / Exact numbers:** 실수(Float64)로 정확히 담을 수 없는 숫자는 조용히 바꾸지 않는다. 논리 자료형 `decimal`(정밀 소수, `DECIMAL(38, s)`)을 두어 CSV에서 유효숫자 15자리를 넘는 소수와 Parquet Decimal을 보존하고, 담을 수 없으면 실수로 저장하며 경고한다. 차트 합계는 정확하게(정수 HUGEINT, 소수 DECIMAL) 계산하고, 그리는 위치(실수)와 표·툴팁에 보이는 정확한 값을 나눠 근삿값이면 화면에 알린다. SQL 결과의 DECIMAL도 문자열로 정확히 돌려준다. 상세: `docs/decisions/ADR-017-exact-numbers.md`.
- **ADR-018 / Unsaved edits:** 파이프라인·차트·대시보드 편집기는 저장하지 않은 내용을 이 브라우저의 `localStorage`에 초안으로 두고, 다시 열 때 복구·버리기를 묻는다. 저장하지 않은 변경이 있으면 새로고침·창 닫기에 브라우저 경고를, 앱 안 이동에 "저장하고 이동 / 변경 버리고 이동 / 계속 편집" 확인을 띄운다. 파이프라인 노드·연결 삭제는 실행 취소(Ctrl+Z)할 수 있다. 서버는 초안을 모른다. 상세: `docs/decisions/ADR-018-unsaved-edits.md`.
- **ADR-019 / Long-running work:** 가져오기는 업로드가 도착한 뒤 시간 한도(`DATACRAFT_IMPORT_TIMEOUT_SECONDS`, 웹 프록시 300초보다 짧게)를 받고 동시에 하나만 처리하며, 넘거나 겹치면 아무것도 남기지 않고 거부한다. 파이프라인은 원본 읽기와 결합 행 수 계산에서도 취소·시간 한도를 확인한다. 결과 저장(게시) 단계는 일부러 끝까지 가며 화면이 그렇게 알린다. 상세: `docs/decisions/ADR-019-long-running-work.md`.
- **ADR-020 / Optional AI assistant:** ADR-002를 대체한다. 핵심 기능은 외부 서비스 없이 동작하고, 선택 기능인 AI 도우미만 OpenAI API를 부를 수 있다. 호출은 데이터·볼륨이 없는 `ai-relay` 컨테이너(Compose 프로필 `ai`)만 하며, `api`는 internal 네트워크 `ai_link`로 중계만 부르고 인터넷에 닿지 않는다. API 키는 `ai-relay` 환경에만 있다. AI 출력은 신뢰하지 않는 입력이라 사람이 만든 SQL·그래프와 같은 검사를 거치고, 제안만 하며 실행·저장은 사용자가 한다. 상세: `docs/decisions/ADR-020-optional-ai-assistant.md`.

- **ADR-021 / Pipeline start guidance:** 검증 문제마다 서버가 `kind`(`incomplete` 설정 필요 / `error` 문제)를 정하고 화면은 둘을 나눠 보인다(둘 다 실행을 막음). 새 파이프라인은 원본→결과 저장 뼈대로 시작하고, 선택한 노드가 있으면 새 노드는 그 뒤에 이어 넣는다. "자동 정렬"(실행 취소 가능)과 "화면에 맞추기"를 둔다. 선택한 노드의 입력·출력 행 수는 `POST /pipelines/{id}/row-counts`가 저장하지 않은 그래프로 계산한다(실행과 같은 결합 한도, SQL 시간 한도, 한 번에 하나·새 요청 우선, 저장 없음). 상세: `docs/decisions/ADR-021-pipeline-start-guidance.md`.
- **ADR-022 / Quality summary and rows:** 품질 진단 결과는 열·항목·영향 행 수·비율·권장 확인(정리에 쓸 파이프라인 노드)의 요약 표를 먼저 보이고, 문장과 정의는 접어 둔다. GET /quality-reports/{id}/rows는 그 리포트에 있는 진단의 행을 리포트가 센 규칙·기준 그대로 원래 순서와 행 번호로 돌려준다(미리보기 행 한도, SQL 시간 한도, 읽기 전용). ADR-013의 ‘화면에 데이터 값을 보이지 않음’을 바꾼다. 상세: docs/decisions/ADR-022-quality-summary-and-rows.md.
- **ADR-023 / Conversion nodes and import preview:** 형변환(`CAST_TARGETS`의 조합만, 잘라 내지 않음)·문자 정리(고정 순서, 글자 그대로 지우기)·날짜 해석(닫힌 형식 10개)·계산 열(사칙연산·이어 붙이기, 넘치면 실패) 노드를 더한다. 모두 닫힌 목록에서 고르며 식을 실행하지 않는다. 바꿀 수 없는 값은 빈 값으로 두거나(기본) 실행을 멈춘다(개수와 예를 실행 기록에). `POST /datasets/import/preview`는 가져오기와 같은 한도·내용 검사·규칙으로 파일을 읽어 인코딩(UTF-8 → CP949 자동 선택)·시트·열·자료형·경고·처음 20행을 보여 주고 아무것도 저장하지 않는다. 가져오기는 XLSX 시트를 고를 수 있고(`sheet`), 같은 파일의 다른 시트는 중복이 아니다. 상세: `docs/decisions/ADR-023-conversion-nodes-and-import-preview.md`.
- **ADR-024 / SQL exports, saved queries and storage:** SQL 결과 파일은 SQL 실행과 같은 게이트·쿼리 자리를 쓰고 내보내기 행 한도(`DATACRAFT_SQL_EXPORT_MAX_ROWS`, 넘으면 413, 잘라 쓰지 않음)·시간·크기 한도를 따르며, CSV 수식 방어를 그대로 쓴다. 파일은 카탈로그에 남기지 않고 `exports/.sql-results`에 한 시간만 둔다(재시작·새 내보내기 때 정리, 백업 제외). 저장 쿼리(`saved_query`, 0007)는 사용자가 이름을 붙여 저장할 때만 텍스트를 보관하고 실행하지 않는다(ADR-010 결정 6을 바꿈). `GET /settings/storage`는 항목별 용량과 `backup.ps1`이 볼륨에 남긴 `last-backup.json`의 마지막 백업 시각을 보여 준다. 상세: `docs/decisions/ADR-024-sql-exports-saved-queries-and-storage.md`.
- **ADR-025 / Design tokens — 일부 대체됨(ADR-040):** 색은 `globals.css` 토큰만 쓴다. 포인트 색은 짙은 청록 하나, 상태 색은 success·warning·destructive와 각 `-soft`. ECharts용 hex 사본은 `lib/design/tokens.ts`에 두고 테스트가 CSS 값·변환·대비를 확인한다. 글꼴은 시스템 글꼴 그대로(웹 폰트 없음), 다크 모드는 ADR-041에서 추가. 상세: `docs/decisions/ADR-025-design-tokens.md`.
- **ADR-026 / Newer input versions:** 원본 노드와 차트는 계속 한 버전에 고정한다. `POST /pipelines/{id}/source-versions`가 저장하지 않은 그래프의 원본마다 읽는 버전·최신 버전·열 변화를 알리고(변경 없음), 편집기의 "모든 원본을 최신 버전으로"는 저장하지 않은 변경(실행 취소 한 번)이다. `POST /dashboards/{id}/use-latest-versions`는 설정이 최신 버전의 열과 맞는 차트만 옮기고 나머지는 이유와 함께 알린다(차트 객체가 바뀌므로 다른 대시보드에도 반영). 상세: `docs/decisions/ADR-026-newer-input-versions.md`.
- **ADR-027 / Union node:** `union`은 두 입력(`first`, `second`)의 행을 차례로 쌓는다. 열은 정확히 같은 이름끼리 맞추고(첫 번째 입력 순서, 그 뒤 두 번째에만 있는 열), `all`은 모든 열(없는 쪽은 빈 값), `common`은 공통 열만 남긴다. 자료형이 다르면 바꾸지 않고 거부하며(정밀 소수의 자릿수만 넓힘), 대소문자만 다른 이름도 거부한다. 선택한 출처 열에 입력별 값을 적는다. 상세: `docs/decisions/ADR-027-union-node.md`.
- **ADR-028 / Saved expectations:** 규칙은 닫힌 네 가지(`not_null`, `unique`, `range`, `allowed_values`)이고 결과는 규칙마다 맞지 않는 행 수뿐이다(값은 남기지 않음). 데이터셋별 규칙은 `dataset_expectation`에 저장하며 최신 버전의 열로 검사하고, 어느 버전이든 품질 진단과 같은 자리·시간 한도로 센다(결과 저장 없음). 파이프라인의 `check` 노드는 행을 그대로 넘기며 규칙이 깨지면 실행을 멈추거나(`stop`, 게시 없음) 경고한다(`warn`). 노드는 저장 규칙을 복사해 가진다. 상세: `docs/decisions/ADR-028-saved-expectations.md`.
- **ADR-029 / Dashboard filters and table widgets:** 대시보드는 공통 필터 정의(`date_range`·`number_range`·`values`, 최대 6개)를 저장하고, 보는 사람이 고른 값은 저장하지 않는다. 필터는 같은 이름의 열이 맞는 자료형으로 있는 차트에만 적용되고, 나머지 차트는 필터 없이 그리며 이유를 보인다. SQL은 서버가 저장된 정의로 만든다(확인한 열, 매개변수 값). 위젯은 차트 대신 같은 숫자를 표로 보일 수 있다(`display`). ADR-016의 "대시보드 필터·표 위젯 없음"을 바꾼다. 상세: `docs/decisions/ADR-029-dashboard-filters-and-table-widgets.md`.
- **ADR-030 / Dashboard print and chart images:** 대시보드 PDF는 브라우저 인쇄("PDF로 저장")로 만든다. 인쇄 스타일은 A4 가로에 앱 메뉴·버튼·필터 막대를 숨기고 적용한 필터를 문구로 남기며, 차트 SVG에 `viewBox`를 넣어 타일에 맞춰 줄인다. 차트 이미지는 그려진 SVG를 캔버스에 2배로 그려 PNG로 내려받는다. 서버 작업과 네트워크 요청이 없다. 상세: `docs/decisions/ADR-030-dashboard-print-and-chart-images.md`.
- **ADR-031 / Pivot and window nodes:** `pivot`은 사용자가 적은 값(최대 50개, 값마다 새 열 이름)만 열로 펼치므로 결과 열이 데이터와 무관하게 설정으로 정해진다(목록에 없는 값의 행은 제외). 칸 계산은 `group_by`와 같다. `window`는 닫힌 여섯 계산(누적합, 이전 행 값, 증감, 증감률, 순위, 비중)을 그룹(`partition_by`)과 순서(`order_by`)에 따라 새 열로 더하고, 행은 입력 순서로 되돌린다. 상세: `docs/decisions/ADR-031-pivot-and-window-nodes.md`.
- **ADR-032 / Storage reset:** 설정 화면에서 저장 데이터를 처음 설치한 상태로 되돌린다. 카탈로그의 모든 기록(스키마는 유지), 분석 데이터베이스(파일을 새로 만듦), `uploads`·`exports` 파일을 지우고 `backups` 폴더와 `.env`는 남긴다. 기본으로 먼저 `backups/before-reset`에 `backup.ps1`과 같은 구성의 `.tar.gz`·`.sha256`을 쓰며(`restore.ps1 -Replace`로 복원), 백업이 안 되면 아무것도 지우지 않는다. 확인 문구는 서버도 검사하고, 파이프라인·SQL 실행 중이면 거부한다. 상세: `docs/decisions/ADR-032-storage-reset.md`.
- **ADR-033 / Close stops Docker — 일부 대체됨(ADR-037):** 창을 닫으면 앱 컨테이너를 `stop`하고(볼륨 그대로) `docker desktop stop`, 실행 중인 WSL 배포판이 없으면 `wsl --shutdown`으로 VmmemWSL까지 내린다. 다른 컨테이너가 돌고 있으면 Docker Desktop을 끌지 묻는다(`DATACRAFT_CLOSE_MODE=ask|docker|app|none`). 처음에는 PowerShell 실행기(`scripts/open-app.ps1`)가 Edge 앱 창을 지켜봤고, 지금은 데스크톱 앱의 Docker 방식(`apps/desktop/src/stack.ts`)에만 남았다. 상세: `docs/decisions/ADR-033-close-stops-docker.md`.
- **ADR-034 / Title bar — 일부 대체됨(ADR-035, ADR-037):** 로고(`app/icon.svg`)와 앱 자체 제목 표시줄(사이드바 숨기기, 뒤로·앞으로, 현재 메뉴). 처음에는 Edge 설치형 앱의 Window Controls Overlay로 Windows 제목 표시줄을 숨겼고, 지금은 데스크톱 창의 제목 표시줄이자 브라우저 탭의 위쪽 도구 막대다. 상세: `docs/decisions/ADR-034-app-window-title-bar.md`.
- **ADR-035 / Electron desktop window:** `apps/desktop`의 Electron 창이 Edge 앱 창과 PowerShell 실행기를 대신한다(백엔드는 Docker 그대로). 프레임 없는 창이고 제목 표시줄이 preload의 `window.datacraftDesktop`으로 최소화·최대화·닫기를 그린다. 켜기·끄기는 ADR-033 순서를 `src/stack.ts`로 옮겼고, 실행 중 작업·저장 안 한 편집이 있으면 닫기 전에 묻는다. 앱 주소 밖 이동과 새 창은 막는다. 설치 파일은 electron-builder `dir` + `makensis`(현재 사용자 설치, 자동 업데이트 없음). 상세: `docs/decisions/ADR-035-electron-desktop-window.md`.
- **ADR-036 / Desktop without Docker:** 실행 환경을 담은 설치 파일에서는 Electron이 API(`python -m app.local_server api`, 127.0.0.1:8210), 웹(standalone `server.js`, 127.0.0.1:3210), 선택적으로 AI 중계(127.0.0.1:8211)를 직접 띄운다. Docker 격리는 루프백 전용, 실행마다 만드는 종료·중계 토큰, 부모 감시, Job Object 메모리 상한(4GB), storage 잠금 파일로 대신한다. 데이터는 `%LOCALAPPDATA%\DataCraftStudio\storage`이고, 처음 켤 때 Docker 볼륨에서 옮길지 묻는다(볼륨은 남김). 상세: `docs/decisions/ADR-036-desktop-without-docker.md`.
- **ADR-037 / Desktop app is the install:** 기본 설치는 데스크톱 앱(Docker 없이)이다. PowerShell 실행기와 Edge 설치형 웹 앱(매니페스트, 설치 단추, Window Controls Overlay CSS)은 지웠다. preload가 알려 주는 `window.datacraftDesktop.backend`에 따라 설정 화면의 저장 위치·백업·복원 안내가 storage 폴더용(`desktop-*.ps1`)이나 Docker 볼륨용으로 바뀐다. 데스크톱 창은 페이지를 기본 90%로 그리고(T53, Windows 배율이 큰 화면 대응) 사용자가 고른 배율을 기억한다. 상세: `docs/decisions/ADR-037-desktop-app-is-the-install.md`.
- **ADR-039 / New-version notice:** 데스크톱 앱이 electron-updater(`NsisUpdater`, `static/app-update.yml`)로 GitHub Releases의 `latest.yml`을 읽는다. 기본은 꺼져 있고, 설정의 '지금 확인'이나 '새 버전 자동 확인'(앱을 열 때와 6시간마다)을 켰을 때만 묻는다. 새 버전이 있으면 제목 표시줄 배지와 설정 카드가 알리고, 내려받기(SHA-512 확인, `%LOCALAPPDATA%\DataCraftStudio\updates`)와 설치 시점은 사용자가 고른다. 설치는 앱이 평소처럼 닫힌 뒤 설치 파일을 `--updated --force-run`으로 실행한다(진행 창만, 끝나면 새 버전을 연다). 상세: `docs/decisions/ADR-039-update-notice.md`.
- **ADR-040 / Design V2:** ADR-025의 색·글꼴·모서리를 대체한다. 연회색 바탕에 흰 둥근 카드, 주 버튼은 `--ink`(검정), 청록 `--primary`는 링크·초점·현재 메뉴·차트, 라임 `--highlight`는 성공·강조 배지. 그라데이션은 `--gradient-brand/glow/fresh` 세 토큰을 `FeatureCard`로만. 글꼴은 앱에 넣은 Pretendard Variable. 사이드바는 접으면 아이콘 레일과 말풍선. 상세: `docs/decisions/ADR-040-design-v2.md`.
- **ADR-041 / 다크 모드:** 설정의 '화면 테마'에서 밝게·어둡게·시스템 설정 따르기를 고른다(기본 밝게, `localStorage`). `<html class="dark">`와 `globals.css`의 `.dark` 블록이 같은 토큰을 어두운 값으로 바꾸고, 첫 그리기 전 스크립트가 적용한다. 차트는 `DARK_COLOR_TOKENS`로 색을 바꾸고 인쇄는 늘 밝게. 상세: `docs/decisions/ADR-041-dark-theme.md`.

## 2. 시스템 구조

```mermaid
flowchart LR
  U[Windows Browser] -->|http://localhost:3000| W[Next.js Web]
  W -->|same-origin /backend/* rewrite| A[FastAPI /api/v1]
  A --> M[SQLite metadata]
  A --> S[Local originals & exports]
  A --> E[Validation / Query / Pipeline Services]
  E --> D[AnalyticsStore: DuckDB]
  E --> P[Polars LazyFrame]
  P --> D
  A -.->|optional: profile ai, internal ai_link| R[ai-relay: no data, no volume]
  R -.->|ai_egress| O[api.openai.com]
```

데스크톱 앱(기본 설치, ADR-036)에서는 그림의 `Windows Browser` 자리에 Electron 창이 있고, 웹(`127.0.0.1:3210`)·API(`127.0.0.1:8210`)·선택적 AI 중계(`127.0.0.1:8211`)가 Compose 서비스 대신 앱이 띄운 프로세스다. 구조와 같은 출처 `/backend/*` 경로는 같고, 아래는 Docker Compose로 띄울 때의 배치다.

`compose.yaml`은 기본으로 `web`, `api` 2개 서비스를 둔다. `api`는 호스트에 공개하지 않고 Compose 내부 네트워크로만 접근시킨다. 선택 기능인 AI 도우미(ADR-020)를 켜면(`.env`의 `COMPOSE_PROFILES=ai`) 세 번째 서비스 `ai-relay`가 더해진다. `api`와 `ai-relay`만 internal 네트워크 `ai_link`로 이어지고, `ai-relay`만 외부로 나가는 네트워크 `ai_egress`에 속한다. 프로필을 켜지 않으면 서비스와 네트워크 경로는 v1.0.1과 같다.

AI 도우미의 `api` 쪽 설정: 중계 주소 `DATACRAFT_AI_RELAY_URL`(Compose가 `http://ai-relay:8100`으로 고정), 중계 응답을 기다리는 시간 `DATACRAFT_AI_TIMEOUT_SECONDS`(기본 90초, 웹 프록시 300초보다 짧게), 질문 하나에 보내는 대화·맥락 글자 수 `DATACRAFT_AI_MAX_CONTEXT_CHARS`(기본 60,000자, 넘으면 질문과 관계없는 데이터셋의 열 정보를 빼고, 그래도 넘으면 `AI_CONTEXT_TOO_LARGE` 413), 동시에 처리하는 질문 수 `DATACRAFT_AI_MAX_CONCURRENT`(기본 2). 모델·출력 토큰·OpenAI 대기 시간은 `ai-relay`의 설정이다(`.env.example`).

Next.js는 `/backend/:path*` 요청을 `http://api:8000/api/v1/:path*`로 rewrite한다. CORS는 필요하지 않으며 다른 출처를 허용하지 않는다.

### 권장 저장 위치

```text
/app/storage/
  metadata.sqlite
  analytics.duckdb
  uploads/<server_uuid>/<original_file_safe_display_only>
  exports/<server_uuid>.<csv|parquet>
  backups/
```

실제 디스크에 생성하는 원본 파일명은 서버 UUID를 기준으로 하고, 사용자 파일명은 표시용 메타데이터로만 저장한다. 데스크톱 앱에서는 이 구성이 `%LOCALAPPDATA%\DataCraftStudio\storage`에 있고, Docker에서는 `/app/storage`를 named volume에 바인딩한다.

## 3. 저장소 구조

```text
datacraft-studio/
  docs/
    AGENTS.md
    PRD.md
    ARCHITECTURE.md
    TASKS.md
    GIT_COMMIT_PLAN.md
    README.md
    CLAUDE_KICKOFF_PROMPT.md
    CLAUDE_CONTINUE_PROMPT.md
    decisions/
  compose.yaml
  .gitignore
  .env.example
  apps/
    web/
      app/
        (dashboard)/
        datasets/
        pipelines/
        sql/
        dashboards/
        settings/
      components/
      lib/api/
      lib/types/
      package.json
      next.config.ts
    desktop/            # Electron 창, 설치 파일, 실행 환경 빌드 (ADR-035~037)
    api/
      app/
        main.py
        api/v1/
        core/config.py
        core/security.py
        db/sqlite.py
        db/models.py
        db/analytics_store.py
        schemas/
        services/imports.py
        services/datasets.py
        services/transformations.py
        services/sql_guard.py
        services/query_executor.py
        services/charts.py
        services/quality.py
        domain/pipeline.py
        workers/jobs.py
      alembic/
      tests/
      pyproject.toml
      Dockerfile
  tests/
    e2e/
    fixtures/
  scripts/
    backup.ps1           # Docker 볼륨
    restore.ps1
    desktop-backup.ps1   # 데스크톱 앱의 storage 폴더
    desktop-restore.ps1
    smoke-test.ps1
  docs/
    decisions/
    benchmarks/
```

구체적인 디렉터리는 구현 상황에 따라 합리적으로 정리할 수 있지만, 프론트/백/테스트/문서 경계는 유지한다.

## 4. 데이터 모델(SQLite)

마이그레이션은 SQLAlchemy + Alembic으로 관리한다. 모든 timestamp는 UTC ISO 8601 기준. 모든 ID는 UUID 문자열. 삭제는 참조 중인 파이프라인·차트를 확인한 후 수행한다.

| 테이블 | 핵심 필드 | 역할 |
|---|---|---|
| `file_asset` | `id`, `display_name`, `stored_path`, `sha256`, `size_bytes`, `format`, `created_at` | 원본 파일 기록 |
| `dataset` | `id`, `name`, `description`, `created_at`, `archived_at` | 논리 데이터셋 |
| `dataset_version` | `id`, `dataset_id`, `version_number`, `physical_table`, `source_file_id`, `parent_version_id`, `row_count`, `schema_json`, `content_sha256`, `created_at` | 불변 버전 |
| `pipeline` | `id`, `name`, `current_revision_id`, `created_at` | 분석 파이프라인 |
| `pipeline_revision` | `id`, `pipeline_id`, `revision_number`, `graph_json`, `created_at` | 그래프 스냅샷 |
| `pipeline_run` | `id`, `revision_id`, `status`, `inputs_json`, `output_version_id`, `error_code`, `started_at`, `ended_at` | 실행 이력 |
| `job` | `id`, `kind`, `status`, `progress`, `error_code`, `created_at`, `updated_at` | 비동기 상태 |
| `saved_query` | `id`, `name`(유일), `sql`, `created_at`, `updated_at` | 이름을 붙여 저장한 SQL(실행하지 않음, 마이그레이션 0007, ADR-024) |
| `query_history` | `id`, `query_hash`, `duration_ms`, `row_count`, `status`, `created_at` | 민감 값 제외 실행 이력 (보류, ADR-010·024) |
| `chart` | `id`, `name`, `dataset_version_id`, `chart_type`, `config_json`, `created_at`, `updated_at` | 차트 설정 |
| `dashboard` | `id`, `name`, `filters_json`, `created_at`, `updated_at` | 대시보드와 공통 필터 정의(ADR-029) |
| `dashboard_widget` | `id`, `dashboard_id`, `chart_id`, `x`, `y`, `w`, `h`, `display` | 대시보드의 차트 배치(12칸 격자, ADR-012), 차트/표(ADR-029) |
| `quality_report` | `id`, `dataset_version_id`, `rules_key`, `rules_json`, `results_json`, `duration_ms`, `created_at` | 품질 결과(버전·규칙별 하나, ADR-013) |
| `dataset_expectation` | `dataset_id`(PK), `rules_json`, `updated_at` | 데이터셋별 저장 규칙(ADR-028) |
| `export_file` | `id`, `dataset_version_id`, `format`, `policy_version`, `stored_path`, `file_name`, `size_bytes`, `sha256`, `row_count`, `guarded_cells`, `created_at` | 내보낸 파일(버전·형식별 하나, ADR-014) |
| `audit_event` | `id`, `event_type`, `target_id`, `metadata_json`, `created_at` | 변경 흔적, 원본 행 제외 |

`physical_table`은 애플리케이션이 생성한 `ds_<uuidhex>`만 저장하며, 정규식 검증 및 실제 카탈로그 검증을 모두 수행한다. 외래 키·인덱스·유일성(예: `(dataset_id, version_number)`)을 마이그레이션에서 구현한다.

### 두 저장소의 일관성

SQLite와 DuckDB는 분산 트랜잭션이 아니므로 다음 보상 처리 패턴을 쓴다.

1. SQLite에 `job=running`과 임시 pending 레코드 생성.
2. DuckDB 내부 트랜잭션에서 고유 테이블 생성/데이터 적재.
3. DuckDB commit 성공 후 SQLite에서 불변 버전을 `ready`로 게시.
4. 실패 시 미게시 테이블을 안전하게 제거하거나 cleanup queue에 넣는다.
5. 시작 시 `pending`/`running` 상태를 정리·재조정한다. 사용자가 불완전 버전을 조회하지 못하도록 한다.

파일/테이블/SQLite 단계 사이의 장애를 주입하는 통합 테스트가 필수다.

## 5. API 계약(초안)

JSON은 `snake_case`로 통일하고, 페이지/결과 크기 제한을 서버에서 적용한다. 기본 prefix는 `/api/v1`이며 Web에서 `/backend`로 접근한다.

| Method | Endpoint | 설명 |
|---|---|---|
| `GET` | `/health` | 앱·스토리지 기본 상태(민감 정보 비노출) |
| `POST` | `/datasets/import` | 멀티파트 업로드·입력 검사·적재 작업 생성(XLSX는 `sheet`로 시트 선택, ADR-023) |
| `POST` | `/datasets/import/preview` | 가져오기와 같은 규칙으로 읽은 인코딩·시트·열·자료형·경고·처음 20행(저장 없음, ADR-023) |
| `GET` | `/datasets` | 목록·페이지네이션 |
| `GET` | `/datasets/{id}` | 논리 데이터셋 및 버전 |
| `GET` | `/datasets/{id}/versions/{version_id}/preview` | 제한된 행 미리보기 |
| `GET` | `/datasets/{id}/versions/{version_id}/schema` | 자료형·행 수·컬럼 통계 |
| `POST` | `/pipelines` | 신규 그래프 생성 |
| `PUT` | `/pipelines/{id}` | 리비전 생성 및 갱신 |
| `POST` | `/pipelines/{id}/validate` | 정적 그래프·타입 검증(문제마다 `kind`: 설정 필요 `incomplete` / 문제 `error`) |
| `POST` | `/pipelines/{id}/row-counts` | 저장하지 않은 그래프에서 한 노드의 입력별·출력 행 수(저장 없음, ADR-021) |
| `POST` | `/pipelines/{id}/source-versions` | 저장하지 않은 그래프의 원본마다 읽는 버전·최신 버전·열 변화(변경 없음, ADR-026) |
| `POST` | `/pipelines/{id}/run` | 특정 리비전 실행을 큐에 넣음(202) |
| `GET` | `/pipelines/{id}/runs` | 실행 이력(최신순) |
| `GET` | `/pipeline-runs?limit=` | 보관하지 않은 모든 파이프라인의 최근 실행과 파이프라인 이름(홈 화면, 최신순) |
| `GET` | `/pipeline-runs/{id}` | 상태/진행/출력/오류 |
| `POST` | `/pipeline-runs/{id}/cancel` | 대기·실행 중인 실행 취소 |
| `POST` | `/pipeline-runs/{id}/retry` | 실패·중단·취소된 실행을 같은 리비전으로 다시 실행 |
| `GET` | `/sql/tables` | 쿼리할 수 있는 데이터셋 이름과 열(최신 게시 버전) |
| `POST` | `/sql/validate` | AST/테이블/function 검사(실행 없음, 거부도 200으로 응답) |
| `POST` | `/sql/query` | 제한된 결과 실행(요청 안에서 동기 실행, `query_id` 포함) |
| `POST` | `/sql/queries/{query_id}/cancel` | 실행 중인 쿼리 취소(SQL 결과 파일 만들기도) |
| `POST` | `/sql/exports` | 같은 SQL 게이트를 거친 쿼리의 전체 결과를 CSV/Parquet 임시 파일로(내보내기 행·시간·크기 한도, 쿼리 자리 사용, ADR-024) |
| `GET` | `/sql/exports/{id}` | SQL 결과 파일 다운로드(첨부, 만든 뒤 한 시간) |
| `GET` / `POST` | `/sql/saved-queries` | 저장한 쿼리 목록(최근 고친 순)·새로 저장(이름 유일, 실행하지 않음) |
| `PUT` / `DELETE` | `/sql/saved-queries/{id}` | 저장한 쿼리 바꾸기·지우기 |
| `GET` / `POST` | `/charts` | 차트 목록 / 저장 |
| `GET` / `PUT` / `DELETE` | `/charts/{id}` | 차트 조회 / 수정 / 삭제 |
| `POST` | `/charts/preview` | 저장하지 않은 설정의 차트 데이터 |
| `GET` | `/charts/{id}/data` | 저장한 차트의 데이터(집계·표본·구간, 개수 제한) |
| `GET` / `POST` | `/dashboards` | 대시보드 목록 / 생성 |
| `GET` / `PUT` / `DELETE` | `/dashboards/{id}` | 대시보드 조회 / 이름·배치 수정 / 삭제 |
| `POST` | `/dashboards/{id}/use-latest-versions` | 대시보드의 차트 중 최신 버전과 맞는 것을 최신 버전으로, 나머지는 이유와 함께(ADR-026) |
| `POST` | `/dashboards/{id}/charts/{chart_id}/data` | 고른 공통 필터를 맞는 차트에 적용한 데이터와 필터별 적용 여부(ADR-029) |
| `GET` | `/dashboards/{id}/filters/{filter_id}/values` | 값 선택 필터의 고를 값(차트들의 서로 다른 값, 최대 200개) |
| `POST` | `/datasets/{id}/archive` | 데이터셋 보관(참조가 있으면 409, 데이터는 지우지 않음) |
| `POST` | `/pipelines/{id}/archive` | 파이프라인 보관(실행 중이면 409) |
| `GET` | `/datasets/{id}/versions/{version_id}/provenance` | 버전의 출처(원본 파일 또는 파이프라인·리비전·실행·입력 버전, ADR-015) |
| `GET` | `/datasets/{id}/compare?base=&target=` | 두 버전의 열 변화와 다중집합 행 차이 |
| `GET` | `/archive` | 보관한 데이터셋·파이프라인 |
| `POST` | `/datasets/{id}/unarchive`, `/pipelines/{id}/unarchive` | 보관 되돌리기(같은 이름이 있으면 409) |
| `POST` | `/quality-reports` | 규칙 기반 점검(같은 버전·규칙이면 저장된 결과, ADR-013) |
| `GET` | `/quality-reports?dataset_version_id=` | 버전의 저장된 품질 결과 요약(최신순) |
| `GET` | `/quality-reports/{id}` | 품질 결과 전체 |
| `GET` | `/quality-reports/{id}/rows?code=&column=` | 그 리포트의 진단 하나가 센 행(원래 순서·행 번호, 미리보기 한도, ADR-022) |
| `GET`/`PUT` | `/datasets/{id}/expectations` | 데이터셋의 저장 규칙 읽기·바꾸기(최신 버전 열로 검사, ADR-028) |
| `GET` | `/datasets/{id}/versions/{vid}/expectations/check` | 버전의 규칙별 맞지 않는 행 수(저장 없음, 품질 시간 한도) |
| `GET` | `/exports/{id}` | 준비된 내보내기 다운로드(첨부, ADR-014) |
| `GET` | `/exports?dataset_version_id=` | 버전에서 만든 파일 목록(최신순) |
| `POST` | `/datasets/{id}/versions/{version_id}/export` | CSV/Parquet 내보내기 생성(같은 버전·형식이면 기존 파일) |
| `GET` | `/jobs/{id}` | 실행 진행 상황 |
| `GET` | `/settings/storage` | 저장 폴더 항목별 크기·파일 수, 디스크 남은 공간, `backup.ps1`이 남긴 마지막 백업 기록(경로 없음, ADR-024) |
| `GET` | `/assistant/status` | AI 도우미 상태: `off`(relay 없음) / `not_configured`(키 없음) / `ready`(모델 이름), ADR-020 |
| `POST` | `/assistant/sql` | SQL Studio 질문 → 답과 SQL 제안(SQL 게이트로 검사만 하고 실행하지 않음), 토큰 수 |
| `POST` | `/assistant/sql/context-preview` | `/assistant/sql`이 relay로 보낼 지시문·메시지 그대로(아무것도 보내지 않음) |
| `POST` | `/assistant/pipeline` | 파이프라인 질문 → 답과 전체 그래프 제안, 변경 요약(노드 추가·삭제·노드 설정 변경, 연결 변경, 그래프 설정 변경)과 검증 결과(저장·실행 없음, 노드 ID가 겹치는 제안은 버림) |
| `POST` | `/assistant/pipeline/context-preview` | `/assistant/pipeline`이 relay로 보낼 지시문·메시지 그대로(아무것도 보내지 않음) |

모든 엔드포인트는 Pydantic response model, 일관된 오류 코드(`INVALID_FORMAT`, `QUERY_DENIED`, `PIPELINE_CYCLE`, `RESOURCE_LIMIT`, `INTERNAL_ERROR` 등), 요청 ID, 상태코드를 가져야 한다. 오류 응답에 내부 파일 경로와 traceback을 담지 않는다.

## 6. 파이프라인 그래프 스키마

```json
{
  "schema_version": 1,
  "nodes": [
    {"id": "n1", "type": "source", "params": {"dataset_version_id": "<uuid>"}},
    {"id": "n2", "type": "filter", "params": {"column": "amount", "operator": "gte", "value": 0}},
    {"id": "n3", "type": "output", "params": {"dataset_name": "filtered_sales"}}
  ],
  "edges": [
    {"source": "n1", "target": "n2", "target_handle": "input"},
    {"source": "n2", "target": "n3", "target_handle": "input"}
  ],
  "settings": {"on_null_comparison": "exclude"}
}
```

### 노드 타입 / 파라미터

- `source`: 존재하는 정확한 dataset_version_id 필요.
- `select`: columns: string[]; 빈 선택 금지.
- `filter`: column, operator(`eq`,`ne`,`gt`,`gte`,`lt`,`lte`,`in`,`is_null`,`not_null`), typed value; 사용자 식 문자열을 실행하지 않음.
- `fill_null`: column, typed replacement; 스키마 검사.
- `drop_duplicates`: subset columns[] 또는 전체 열.
- `group_by`: keys[] 및 aggregations (`sum`,`mean`,`min`,`max`,`count`) 명시.
- `rename`: 기존 열→새 열 매핑, 중복 방지.
- `sort`: column + asc/desc, null 위치 정책.
- `join`: left/right 입력 핸들, join keys, inner/left/right/full; 중복키에 의한 행 급증 경고.
- `drop_null`: selected columns[].
- `cast`: column, to(`CAST_TARGETS`에 있는 자료형), scale(정밀 소수 0~18), on_error(`null`/`fail`); 소수를 잘라 정수로 만들지 않음(ADR-023).
- `clean_text`: columns[](문자열), remove_characters(글자 그대로), trim, collapse_spaces, case(`keep`/`lower`/`upper`), blank_to_null; 고정 순서.
- `parse_date`: column(문자열), format(닫힌 형식 10개), new_column(비우면 제자리), on_error.
- `compute`: new_column, operation(`add`,`subtract`,`multiply`,`divide`,`concat`), left, right_column 또는 right_value, separator; 정수가 넘치거나 정밀 소수가 38자리를 넘으면 실행 실패.
- `union`: first/second 입력 핸들, columns(`all`/`common`), source_column(선택), first_label, second_label; 같은 이름의 열은 자료형이 같아야 함(ADR-027).
- `check`: rules[](`not_null`/`unique`/`range`/`allowed_values`, 최대 20개), on_fail(`stop`/`warn`); 행은 그대로 넘기고 규칙별 맞지 않는 행 수만 기록(ADR-028).
- `pivot`: index[](최대 10), pivot_column(문자열·정수·참거짓·날짜), values[]({value, name}, 최대 50), function(`sum`/`mean`/`min`/`max`/`count`), value_column(`count`면 선택); 목록에 없는 값의 행은 제외(ADR-031).
- `window`: partition_by[], order_by[](정렬 키), calculations[]({function, column, new_column, descending}, 최대 20; `cumulative_sum`/`previous`/`difference`/`percent_change`는 order_by 필요); 행 순서는 입력 그대로(ADR-031).
- `output`: result dataset name, output destination.

서버는 노드 ID 유일성, 에지 존재, 포트 수, 위상 정렬, 순환, 타입 및 필수 열 존재를 검증한다. 노드별 구현은 별도 registry를 사용하되 임의 Python 코드를 실행하는 플러그인 구조는 허용하지 않는다.

## 7. DuckDB 및 SQL 보안 모델

### 사용자 SQL 검증 순서

1. 본문 크기와 허용된 데이터셋 컨텍스트를 확인한다.
2. `sqlglot`(DuckDB dialect)로 파싱하고 반드시 **하나의 statement**만 허용한다.
3. 최상위가 `SELECT`/`WITH ... SELECT` 또는 해당 SELECT들의 안전한 UNION인지 확인한다.
4. 모든 AST node, function, table reference를 allowlist로 검증한다. SQL 주석·CTE alias·스키마/quoted identifier를 우회 수단으로 사용하지 못하게 처리한다. 미지원 구문은 차단한다.
5. 쿼리의 테이블은 **데이터셋 이름**으로 쓴다. 서버가 등록된 데이터셋의 최신 게시 버전(`ds_<uuidhex>`)으로 바꿔 넣으며, 물리 이름을 직접 쓰는 것은 거부한다. CTE는 범위를 따로 해석하고 서버가 만든 이름으로 바꾼다(ADR-009).
6. 파일/URL 읽기 함수, extension, pragma, attach, copy, 변경문 및 임의 사용자 정의 함수는 모두 거부한다.
7. DuckDB 연결은 `enable_external_access=false`, `autoload_known_extensions=false`, `autoinstall_known_extensions=false` 등 지원되는 보안 설정으로 초기화하고, 설정 성공을 확인한다. 연결 구성과 DuckDB 버전의 실제 동작을 테스트한다.
8. 결과 반환 상한 및 메모리 제한을 적용하고, 실행 시간 제한 시 쿼리 interrupt/cancel을 요청한다. 인터럽트 불가 시 해당 작업을 실패 처리하고 서비스 가용성을 보존한다.
9. 실행 결과는 페이지네이션/행 상한과 JSON 안전 직렬화를 거쳐 반환한다. 임의 쿼리 텍스트를 외부에 송신하지 않는다.

`LIMIT`만 뒤에 추가하는 방식이나 문자열/정규식 필터링만으로 보안을 보장하지 않는다. DuckDB에 대한 임의 함수 호출을 막으려면 SQL AST의 **허용 목록**과 연결 권한을 함께 검증해야 한다. 보안 검증이 불충분하다면 SQL Studio 기능을 잠그고 완료로 간주하지 않는다.

### 위험 사례 회귀 테스트

`DROP TABLE`, `UPDATE`, `CREATE`, `INSERT`, `DELETE`, 다중 statement, `read_csv_auto('/etc/passwd')`, `read_parquet('http://...')`, `ATTACH`, `COPY`, `PRAGMA`, `INSTALL`, `LOAD`, 스키마 외 참조, 우회 CTE 및 quoted identifier 변형, 과도한 cross join, 깊은 중첩을 거부하거나 제한해야 한다.

## 8. 데이터 적재 및 분석

- 업로드는 스풀 스트리밍으로 크기를 제한하고 SHA-256을 계산한다. 콘텐츠 기반 형식 검증 후 UUID 경로에 저장한다.
- Polars로 파일을 파싱하고 명시된 문자셋/타입 정책에 따라 오류·유실 정보를 기록한다.
- 정규화된 데이터를 AnalyticsStore를 통해 DuckDB의 새 고유 테이블로 적재한다. 같은 디스크 파일에 다른 프로세스가 동시 연결하지 않도록 한다.
- 미리보기는 서버 생성 SELECT + 안정된 행 순서를 사용한다. 일관된 순서가 필요하면 ingest 시 내부 `__row_index`를 생성한다.
- 대용량 입력은 스트리밍/배치 처리를 우선하고, 메모리 상한을 넘으면 작업을 명확하게 중단한다.
- 결과 데이터셋은 immutable 저장; `dataset_version`으로 출처·실행 리비전·해시를 추적한다.

## 9. 화면 레이아웃

- 공통 좌측 네비: 홈 / 데이터셋 / 파이프라인 / SQL / 차트 / 대시보드 / 설정.
- 파일 업로드: 드래그 앤 드롭, 확장자/크기/유효성 안내, 파싱 경고 및 진행률.
- 데이터셋 상세: 열 타입 배지, 결측치 표시, 페이지 단위 테이블, 원본/결과 버전 목록.
- 파이프라인: 중앙 노드 캔버스, 좌측 노드 팔레트, 우측 파라미터 패널, 하단 실행 로그.
- SQL: 왼쪽 사용 가능 테이블과 열, 중앙 편집기, 하단 그리드, 오류 이유 표시.
- 차트/대시보드: 사용자 선택 축·집계·표현식 제한, 저장된 위젯과 요약 표.
- 오류/빈 화면/로딩 상태가 모두 존재해야 하며 반응형은 최소 1280px 데스크톱 우선.

## 10. 테스트 전략

- **단위:** 파서, 타입 변환, 그래프 검증, SQL AST 정책, 통계 규칙, 경로 생성.
- **통합:** SQLite ↔ DuckDB 일관성, 업로드 실패 복구, 버전 불변성, 작업 취소/재시작.
- **보안:** 위험 SQL, 경로 순회, 대형 입력, 임의 웹 Origin, XSS 표시 문자열, CSV 수식 삽입 대응.
- **E2E:** 파일 업로드 → 변환 → SQL → 차트 → 내보내기 → 재시작 후 재조회.
- **오프라인:** 의존성을 준비한 뒤 외부 네트워크 없이 핵심 사용 흐름 실행.
- **성능:** 100,000행 × 20열 샘플로 업로드/조회/집계의 메모리·시간을 기록하고 실제 기기·환경을 문서화한다.

구현된 검사(T22): `apps/api/tests/test_security_sweep.py`는 앱이 제공하는 모든 경로(OpenAPI 문서 기준)를 돌며
요청 가드·경로 모양 ID·오류 본문을 확인한다. `tests/e2e/specs/demo.spec.ts`는 PRD 9절 데모 전체를 브라우저로
실행하며 앱 밖으로 나가는 요청이 하나도 없음을 확인하고, `scripts/release-check.ps1`은 인터넷 이름 해석과 접속이
막힌 스택(`tests/e2e/offline.compose.yaml`)에서 모든 Playwright 스펙과 `smoke-test.ps1`을 돌린 뒤 재시작 후
`demo-after-restart.spec.ts`로 데이터 보존을 확인한다. `scripts/backup-restore-check.ps1`은 백업·복원을,
`tests/perf/benchmark.py`는 100,000행 × 20열 실측(`docs/benchmarks/`)을 맡는다. 이 검사들은 모두 일회용
프로젝트 `datacraft-e2e`(포트 3100)만 쓴다.

## 11. 구현 우선순위

`TASKS.md`의 T00~T23을 순서대로 수행한다. T00~T11은 MVP, T12~T23은 v1 확장이다. 한 작업의 수용 조건이 충족되기 전 다음 단계로 넘어가지 않는다. 발견된 중요한 아키텍처 변경은 `docs/decisions/ADR-xxx.md`에 근거와 테스트 계획을 남긴다.
