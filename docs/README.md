# DataCraft Studio

**Windows PC 한 대에서 외부 서비스 없이 동작하는 로컬 데이터 분석 앱.** 설치 파일 하나로 설치하는 데스크톱 앱이며
Docker 없이 실행됩니다(2절).

> **현재 상태: v1.1.0.** `TASKS.md`의 T00~T29와 T34~T39(AI 도우미)가 구현·검증되었습니다. 파일을 불러와
> 검증하고, 시각적 파이프라인으로 정리하고, 읽기 전용 SQL과 차트·대시보드로 확인하고, CSV/Parquet로
> 내보내고, 데이터를 백업·복원할 수 있습니다. 기본 설치(AI 도우미를 켜지 않은 경우)에서는 실행 중에 외부 LLM
> API, 클라우드, 계정, 텔레메트리, 인터넷 연결을 쓰지 않습니다(데스크톱 앱의 업데이트 확인은 설정에서 직접 누르거나 켤 때만,
> 3절). 데스크톱 설치 파일은 실행 환경을 모두 담고 있어
> 인터넷이 필요 없고, Docker로 실행할 때만 이미지를 처음 만들 때(패키지 내려받기) 인터넷이 필요합니다. 선택 기능인
> AI 도우미(6절)를 켠 경우에만 중계가 OpenAI API를 부릅니다.

## 1. 할 수 있는 일

| 화면 | 기능 |
|---|---|
| 홈 `/` | 최근 데이터셋, 최근 파이프라인 실행, 저장한 대시보드 |
| 데이터셋 `/datasets` | CSV(UTF-8 또는 CP949)·XLSX·JSON·JSONL·Parquet 업로드, 저장하기 전 **미리보기**(인코딩 자동 선택, XLSX 시트 선택, 열 이름·자료형·빈 값 수·처음 20행), 열 이름·자료형 정리, 바뀌지 않는(불변) 버전, 미리보기. 상세 화면에서 **품질 진단**(빈 값·중복 행·형식 혼합·범위·사분위수·IQR/Z-점수 이상치, 열·영향 행 수·비율·권장 확인 요약 표와 해당 행 보기), **저장된 규칙**(빈 값 없음·중복 없음·범위·허용 값을 저장해 버전마다 검사), **출처**, **버전 비교**, **CSV/Parquet 내보내기**, 보관 |
| 파이프라인 `/pipelines` | 노드 편집기: 데이터 원본·열 선택·열 이름 바꾸기·형변환·문자 정리·날짜 해석·계산 열·행 필터·빈 값 채우기·빈 값 행 제거·중복 제거·정렬·묶어서 집계·**피벗**·**누적·순위 계산**·결합·행 이어 붙이기·규칙 검사·결과 저장(모두 정해진 목록에서 고르며 식을 실행하지 않음). 새 파이프라인은 원본→결과 저장 뼈대로 시작, 선택한 노드 뒤에 넣기, 자동 정렬·화면에 맞추기, 선택한 노드의 입력·출력 행 수. 실행 전 검증("설정 필요"와 "문제"를 나눠 표시: 순환·연결·자료형), 백그라운드 실행, 취소·다시 시도, 실행 기록. 원본 데이터셋에 새 버전이 올라오면 알리고 "모든 원본을 최신 버전으로" 한 번에 옮김(실행 취소 가능) |
| SQL `/sql` | 검사를 통과한 읽기 전용 `SELECT`/`WITH ... SELECT` 한 문장만 실행. 행 수·시간·메모리·동시 실행 제한, 실행 취소, 거부 사유 표시. **결과 전체를 CSV/Parquet 파일로 받기**(최대 100만 행, 한 시간 동안), 이름을 붙인 **저장한 쿼리** |
| 차트 `/charts` | 막대·선·산점도·히스토그램, 집계와 기간 단위(년/월/일), 같은 숫자를 표로 보는 "표로 보기" |
| 대시보드 `/dashboards` | 12칸 격자에 차트 배치·이동·크기 변경(마우스 또는 버튼·키보드). **공통 필터**(기간·숫자 범위·값 선택)를 같은 열이 있는 모든 차트에 함께 적용, 위젯을 차트 대신 **표**로 보이기. **인쇄 · PDF**(A4 가로, 메뉴·버튼 없이)와 차트별 **이미지로 저장**(PNG). 새 버전이 있는 차트를 알리고 "모두 최신 버전으로" 옮김(새 열과 맞지 않는 차트는 그대로 두고 이유를 보임) |
| 편집 보호 | 파이프라인·차트·대시보드 편집기는 저장하지 않은 내용을 이 브라우저에 초안으로 두어 새로고침·브라우저 재시작 뒤 복구할 수 있고, 다른 화면으로 갈 때 "저장하고 이동 / 변경 버리고 이동 / 계속 편집"을 묻습니다. 파이프라인에서 지운 노드와 "자동 정렬"은 "실행 취소"(Ctrl+Z)로 되돌립니다 |
| AI 도우미 (선택) | SQL 화면과 파이프라인 편집기의 "AI 도우미" 창에서 질문하면 SQL이나 파이프라인 그래프를 **제안**합니다. 기본은 꺼짐이며 켜는 방법·보내는 데이터·비용은 6절 |
| 설정 `/settings` | 서비스 상태(AI 도우미 상태 포함), 서버가 실제로 적용 중인 사용 제한, 데이터 저장 위치, 백업·복원 방법, 보관한 항목 되돌리기 |

**포함하지 않는 것:** 일반 LLM 챗봇·AI 보고서(AI 도우미는 SQL·그래프 제안만 합니다), 로그인·다중 사용자·협업, 공개 인터넷 호스팅,
외부 데이터 자동 수집, 예약(스케줄) 실행, 데이터 물리 삭제(보관과 되돌리기만 있음), 내보낸 파일 삭제,
SQL 실행 이력, 내보낸 SQL 결과 파일의 목록(한 시간 뒤 지워짐), 대시보드 필터 값의 저장,
여러 계열 차트, 모바일 화면.

**숫자 정밀도:** 실수로 정확히 담을 수 없는 숫자(유효숫자 15자리 초과)는 "정밀 소수" 자료형으로 자릿수를
그대로 보존합니다(Parquet Decimal 포함). 담을 수 없으면 불러올 때 경고합니다. 차트는 위치를 실수로 그리고,
그 값이 정확한 값과 다르면 차트 아래에 알리며 툴팁과 "표로 보기"에 정확한 값을 보여 줍니다. JSON의 숫자는
읽을 때 64비트 실수가 되므로, 자릿수가 긴 숫자는 CSV나 Parquet으로 불러오세요(ADR-017).

## 2. 설치 (Windows 10/11)

기본 설치는 **데스크톱 앱**입니다(ADR-035~037). 설치 파일 하나에 실행 환경(Python과 분석 패키지, 웹 서버)이 들어
있어 Docker Desktop 없이, 인터넷 없이 실행됩니다. Docker Compose로 띄우는 방법은 개발·자동 점검과 브라우저 탭에서
쓰는 경우를 위해 남아 있습니다(아래 'Docker로 실행').

### 준비물

- Windows 10(1803 이후) 또는 11, 64비트. 관리자 권한은 필요 없습니다.
- 이 저장소(프로젝트 폴더). 앱이 `.env` 설정을 여기서 읽고, 백업·복원 스크립트도 여기에 있습니다. Git으로 받거나
  압축본을 풉니다.
- 메모리 8 GB 이상 권장(분석 서버 메모리 상한 기본 4 GB). 디스크 여유 공간: 설치 폴더 약 1 GB와, 불러올 데이터의 몇 배.

### 설치와 첫 실행

1. `DataCraft-Studio-Setup-<버전>.exe`를 실행합니다. 현재 사용자에게 설치되고(`%LOCALAPPDATA%\Programs\DataCraft Studio`),
   바탕화면과 시작 메뉴에 "DataCraft Studio" 아이콘이 생깁니다. Windows가 'Windows의 PC 보호' 창을 띄우면 '추가 정보 →
   실행'을 누릅니다(서명하지 않은 설치 파일).
2. 처음 켤 때 한 번 프로젝트 폴더(`compose.yaml`이 있는 이 폴더)를 고릅니다. 다음부터는 바로 엽니다.
3. 예전에 Docker로 쓰던 데이터가 있으면 처음 켤 때 옮길지 묻습니다(3절 '데스크톱 앱').
4. 몇 초 뒤 앱 창이 열립니다. 설정 화면의 "서비스 상태"에서 분석 서버가 `정상`, 저장 공간·데이터베이스가 `사용 가능`,
   저장 데이터 일관성이 `정상`인지 봅니다.

(선택) 저장소에 든 합성 예제 `tests/fixtures/sales.csv`, `tests/fixtures/products.csv`를 데이터셋 화면에서 올려 봅니다.
기대값은 `tests/fixtures/README.md`에 있습니다. 설치 파일을 직접 만드는 방법은 `apps/desktop/README.md`(`npm run dist`)에
있습니다.

### Docker로 실행 (개발·점검·브라우저용)

Docker Desktop(Compose 포함, WSL 2 백엔드)과 최신 Chromium 계열 브라우저(Edge, Chrome)가 필요합니다. 프로젝트 폴더의
PowerShell에서:

```powershell
docker compose up --build -d
docker compose ps
```

처음 빌드는 패키지를 내려받느라 몇 분 걸립니다(이미지 약 1.2 GB). `docker compose ps`에서 `api`와 `web`이 모두
`(healthy)`가 되면 브라우저에서 **http://localhost:3000** 을 엽니다. 웹·프록시 응답, `127.0.0.1` 바인딩, API 비공개,
Host/Origin/CSRF 정책은 아래 명령으로 한 번에 점검합니다(데이터를 바꾸지 않음).

```powershell
powershell -ExecutionPolicy Bypass -File scripts/smoke-test.ps1
```

데스크톱 앱과 Docker는 데이터를 따로 둡니다(4절). 한 PC에서 두 방식을 번갈아 쓰면 데이터가 갈라집니다.

### 처음 쓰는 순서

1. **데이터셋** → 파일을 끌어다 놓거나 고르면 "불러오기 전 미리보기"가 열 이름·자료형·빈 값 수·처음 20행을
   보여 줍니다(아직 저장하지 않음). CSV 문자 인코딩은 파일 내용으로 골라 두고, 한글이 깨져 보이면 바꿉니다.
   시트가 여러 개인 XLSX는 "불러올 시트"를 고릅니다. 확인한 뒤 "불러오기"를 누릅니다.
2. 데이터셋 상세에서 열·미리보기를 보고 **품질 진단**의 "진단 실행"을 누릅니다. 요약 표에서 열마다 영향 행 수와 권장 확인을 보고, "행 보기"로 그 행을 원래 행 번호와 함께 확인합니다(자세한 문장과 정의는 펼쳐 봅니다).
3. **파이프라인** → "새 파이프라인"을 만들면 "데이터 원본"과 "결과 저장"이 이미 연결된 캔버스가 열립니다.
   원본 노드를 눌러 데이터셋을 고르고, 원본을 선택한 채로 "노드 추가"의 버튼을 누르면 그 노드 바로 뒤에
   연결된 채로 들어갑니다(다른 곳에 이으려면 "노드 설정"의 "입력 연결"이나 마우스로 점을 끌어 잇습니다).
   "결과 저장" 노드에 결과 이름을 적고 "저장 후 실행"을 누르면 그 이름의 새 데이터셋 버전이 됩니다.
   검증 결과는 아직 고르지 않은 것을 "설정 필요", 고쳐야 할 것을 "문제"로 나눠 보이고, 선택한 노드의
   입력·출력 행 수를 노드와 "노드 설정"에 보입니다. "자동 정렬"(실행 취소 가능)과 "화면에 맞추기"로 캔버스를
   정리합니다. 키보드로는 Tab으로 노드에 가서 Enter로 고르고 Delete로 지웁니다.
4. **SQL** → 테이블 자리에 데이터셋 이름을 씁니다(`SELECT * FROM "매출 정리"`). Ctrl+Enter로 실행합니다.
   결과 아래 "CSV로 내보내기"는 방금 실행한 쿼리의 전체 결과를 파일로 만들고(화면의 행 수 제한과 무관),
   왼쪽 "저장한 쿼리"에 이름을 적어 두면 다음에 "편집기에 넣기"로 다시 씁니다.
5. **차트** → 데이터셋 버전과 축·집계를 고르고 저장합니다. **대시보드** → 저장한 차트를 배치합니다.
6. 데이터셋 상세의 **내보내기**에서 CSV 또는 Parquet 파일을 만들고 내려받습니다.
7. **다음 달 파일**은 데이터셋 상세의 "새 버전 추가"로 올립니다. 파이프라인 편집기가 "원본 N개에 새 버전이
   있습니다"를 보이면 "모든 원본을 최신 버전으로"를 누르고 저장 후 실행합니다(결과는 같은 결과 데이터셋의 새
   버전). 대시보드에서 "모두 최신 버전으로"를 누르면 차트가 새 결과를 봅니다.
8. 데이터셋 상세의 **저장된 규칙**에 "빈 값 없음·중복 없음·값의 범위·허용 값 목록"을 저장해 두면 버전마다
   "버전 N 검사"로 규칙별 맞지 않는 행 수를 봅니다. 파이프라인에 **규칙 검사** 노드를 넣고 "저장된 규칙
   가져오기"를 누르면 같은 규칙으로 실행 중에 검사해, 맞지 않으면 실행을 멈추거나(결과 저장 안 함) 경고만 남깁니다.
9. 대시보드 "편집"의 **공통 필터**에서 열(예: 날짜, 지역)을 골라 필터를 저장하면, 대시보드 위의 필터 막대에서
   기간이나 값을 고르고 "적용"을 눌러 그 열이 있는 모든 차트를 함께 좁혀 봅니다. 위젯의 "표" 버튼은 차트 대신
   숫자 표를 보입니다.
10. 대시보드의 **인쇄 · PDF**를 누르고 인쇄 대화상자에서 "PDF로 저장"을 고르면 보고서용 PDF가 됩니다. 차트 하나만
    필요하면 차트 아래 **이미지로 저장**으로 PNG를 받습니다(차트 편집 화면에도 있음).
11. 보고용 표는 파이프라인의 **피벗**(예: 월 값을 열로 펼쳐 지역 × 월 매출표)과 **누적·순위 계산**(지역별 월
    누적합, 전월 대비 증감률, 순위, 비중)으로 SQL 없이 만듭니다. 피벗은 펼칠 값을 직접 적으며(쉼표로 한 번에
    추가), 목록에 없는 값의 행은 결과에 들어가지 않습니다.

## 3. 시작·종료·업데이트

### 데스크톱 앱

아이콘을 누르면 앱이 분석 서버(API)와 웹 서버를 직접 띄우고(`127.0.0.1:8210`, `3210`) 창을 엽니다. Docker Desktop과
WSL을 켜지 않으므로 VmmemWSL이 생기지 않고, 켜는 데 몇 초면 됩니다. 아이콘을 다시 누르면 열린 창이 앞으로 옵니다.

**창을 닫으면 앱도 꺼집니다.** 분석 서버는 하던 일을 정리하고 저장소를 닫은 뒤 끝나며, 다른 프로그램과 Docker는
건드리지 않습니다. 실행 중인 가져오기·파이프라인이 있거나 저장하지 않은 편집이 있으면 닫기 전에 묻습니다.

**창.** Windows 제목 표시줄 대신 앱의 제목 표시줄이 사이드바 접기(아이콘만 남김), 뒤로·앞으로, 최소화·최대화·닫기를 그립니다.
빈 곳을 끌어 창을 옮기고 두 번 눌러 최대화합니다. 뒤로·앞으로는 Alt+←/→와 마우스 옆 단추로, 새로 고침은 F5로 합니다.

**화면 크기(T53).** 앱은 기본으로 90% 크기로 그립니다. Windows의 배율(디스플레이 설정의 '배율', 노트북은 흔히 150%)이
크면 앱이 쓰는 화면 너비가 좁아져 글자와 여백이 크게 보이기 때문입니다. 설정 화면의 "화면 크기"에서 67~150% 중에
고르거나 Ctrl + 마우스 휠, Ctrl + `+`/`-`로 바꾸며, Ctrl + `0`은 기본(90%)으로 돌아갑니다. 고른 크기는 다음에 열 때도
유지됩니다.

**처음 켤 때 데이터 옮기기.** 저장 폴더(`%LOCALAPPDATA%\DataCraftStudio\storage`)가 비어 있고 Docker가 설치돼 있으면
Docker에 있는 데이터를 옮길지 묻습니다. '옮기기'는 Docker Desktop을 한 번 켜서 `scripts/backup.ps1`로 볼륨을 복사하고
(`%LOCALAPPDATA%\DataCraftStudio\backups`에 .tar.gz와 .sha256이 남음), 체크섬을 확인한 뒤 저장 폴더에 풀고 Docker를 다시
끕니다. Docker 볼륨은 지우지 않습니다. '빈 상태로 시작'은 아무것도 옮기지 않습니다.

**기록.** 켜기·끄기는 `%LOCALAPPDATA%\DataCraftStudio\launcher.log`(`[desktop]`), 각 서버의 기록은 같은 폴더의
`logs\api.log`·`web.log`·`relay.log`에 남습니다(데이터 값·쿼리 문장은 기록하지 않음).

**새 버전 알림(T55).** 설정 화면의 "앱 버전과 업데이트"에서 '지금 확인'을 누르면 GitHub Releases에 최신 버전을
묻습니다. '새 버전 자동 확인'을 켜면 앱을 열 때와 6시간마다 확인하고, 새 버전이 있으면 제목 표시줄 오른쪽에 '새 버전 1.5.0' 같은
표시가 뜹니다(기본은 꺼짐이라 켜기 전에는 인터넷에 묻지 않습니다). 보내는 것은 요청뿐이고 데이터나 사용 기록은 보내지
않습니다. '내려받기'를 누르면 설치 파일을 `%LOCALAPPDATA%\DataCraftStudio\updates`에 받아 릴리스의 SHA-512와 맞춰 보고,
'다시 시작해서 업데이트'를 누르면 앱을 평소처럼 닫은 뒤(실행 중인 작업이 있으면 먼저 묻습니다) 설치 진행 창만 띄워 덮어
설치하고 새 버전을 엽니다. 받은 설치 파일은 새 버전이 처음 켜질 때 지웁니다.

**업데이트.** 위 알림으로 하거나, 앱을 닫고 백업한 뒤(4절) 새 설치 파일을 실행해 덮어 설치합니다. 저장 폴더와 설정은 그대로이고, 분석
서버가 시작할 때 카탈로그를 최신 스키마로 자동 마이그레이션합니다(바꾸기 전 사본은 저장 폴더의 `backups\`). 프로젝트
폴더의 스크립트도 새 버전으로 받으려면 `git pull`을 합니다. `docker compose up --build -d`는 필요 없습니다. 업데이트 뒤
문제가 있으면 이전 설치 파일로 다시 설치하고 업데이트 전 백업을 `-Replace`로 복원합니다.

**제거.** Windows 설정 → 앱에서 "DataCraft Studio"를 제거합니다. 저장 폴더, 기록, 프로젝트 폴더, Docker 볼륨은 지우지
않습니다(완전히 지우기는 4절).

**Docker 방식으로 돌아가기.** `%LOCALAPPDATA%\DataCraftStudio\desktop\settings.json`의 `backend`를 `"docker"`로 바꾸면
데스크톱 앱이 Docker Desktop과 Compose 스택을 켜고 `http://localhost:<WEB_PORT>`를 엽니다(ADR-035). 이때 창을 닫으면
`.env`의 `DATACRAFT_CLOSE_MODE`대로 정리합니다(ADR-033). 옮긴 뒤 두 방식을 번갈아 쓰면 데이터가 갈라집니다.

| `DATACRAFT_CLOSE_MODE` | Docker 방식에서 창을 닫으면 |
| --- | --- |
| `ask` (기본) | 앱 컨테이너를 멈추고 Docker Desktop·WSL까지 끕니다. 다른 컨테이너가 돌고 있으면 Docker Desktop을 끌지 묻습니다. |
| `docker` | 묻지 않고 앱, Docker Desktop, WSL을 끕니다(다른 컨테이너도 멈춤). |
| `app` | 앱 컨테이너를 멈추고, 다른 컨테이너가 없을 때만 Docker Desktop·WSL을 끕니다. |
| `none` | 아무것도 끄지 않습니다. |

### Docker로 실행할 때

프로젝트 폴더의 PowerShell에서:

```powershell
docker compose up -d                  # 시작(이미 만든 이미지 사용)
docker compose down                   # 종료(데이터는 그대로)
docker compose ps                     # 상태
docker compose logs --tail=100 api    # API 로그(데이터 값·쿼리 문장은 기록하지 않음)
```

컨테이너는 `restart: unless-stopped`라서 `docker compose down`으로 멈추지 않는 한 Docker Desktop이 켜질 때 함께
시작됩니다. 업데이트는 먼저 백업하고 새 코드를 받아 다시 빌드합니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/backup.ps1
git pull
docker compose up --build -d
```

API가 시작할 때 카탈로그(SQLite)가 최신 스키마로 자동 마이그레이션되며, 스키마를 바꾸기 전에 기존 카탈로그 사본을
데이터 볼륨 안의 `backups/` 폴더(`/app/storage/backups/`)에 남깁니다. 기존 데이터를 지우는 마이그레이션은 없습니다.
업데이트 뒤 문제가 있으면 이전 코드로 돌아가(`git checkout <이전 태그>`, `docker compose up --build -d`) 업데이트 전에
만든 백업을 `-Replace`로 복원합니다(4절).

**주의:** `docker compose down -v`는 데이터 볼륨을 지우므로 쓰지 않습니다. Docker Desktop의 "Reset to factory
defaults"도 이미지와 볼륨(앱 데이터)을 지웁니다.

### 예전 실행기와 Edge 앱 창에서 옮겨 온 경우

바탕화면 아이콘 실행기(`scripts/open-app.ps1`, `create-shortcut.ps1`)와 Edge 설치형 앱 창(ADR-033, ADR-034)은 데스크톱
앱으로 바뀌어 없어졌습니다(ADR-037). 데스크톱 앱 설치 파일이 같은 이름의 바탕화면·시작 메뉴 아이콘을 덮어씁니다. 예전
방식이 남긴 것은 앱이 쓰지 않으므로 원하면 지웁니다.

- **앱 전용 Edge 프로필:** `%LOCALAPPDATA%\DataCraftStudio\edge-datacraft-studio` 폴더. Edge 창을 모두 닫은 뒤 폴더를
  지웁니다. 그 프로필에 설치한 DataCraft 웹 앱도 함께 사라집니다. 시작 메뉴에 Edge가 만든 DataCraft 항목이 따로 남아
  있으면 그 항목을 마우스 오른쪽 단추로 눌러 '제거'합니다.
- **Docker 볼륨:** `datacraft-studio_datacraft_storage`(옮기기 전 데이터). 데스크톱 앱으로 옮긴 데이터를 확인한 뒤에만
  4절 '완전히 지우기'의 Docker 명령으로 지웁니다. Docker를 더 쓰지 않으면 Docker Desktop을 제거해도 됩니다.

## 4. 데이터 저장 위치와 백업·복원

데이터는 실행 방식마다 한곳에 있고 폴더 구성은 같습니다. 데스크톱 앱(Docker 없이)은
`%LOCALAPPDATA%\DataCraftStudio\storage` 폴더에, Docker로 실행하면 볼륨 `datacraft-studio_datacraft_storage`(컨테이너 안
`/app/storage`)에 둡니다. 설치·업데이트·제거는 어느 쪽도 지우지 않습니다.

| 위치 | 내용 |
|---|---|
| `metadata.sqlite` | 카탈로그: 데이터셋·버전·파이프라인·실행 기록·차트·대시보드·품질 진단·저장 규칙·내보내기 기록·저장한 쿼리 |
| `analytics.duckdb` | 분석 데이터(버전마다 서버가 만든 `ds_<uuid>` 테이블) |
| `uploads/<uuid>/` | 올린 원본 파일. 사용자가 붙인 파일 이름은 표시용으로만 씁니다 |
| `exports/<uuid>.<csv\|parquet>` | 내보낸 파일 |
| `exports/.sql-results/` | SQL 결과 파일(한 시간 뒤·앱 재시작 때 지워짐, 백업에서 뺌) |
| `backups/` | 마이그레이션 전 카탈로그 사본 |
| `backups/before-reset/` | 설정 화면에서 저장 데이터를 초기화하기 전에 만든 백업(`.tar.gz`와 `.sha256`) |
| `last-backup.json` | 백업 스크립트가 남긴 마지막 백업 기록(시각·파일 이름·크기) |
| `.datacraft.lock` | 데스크톱 앱이 실행 중이라는 표시(분석 서버가 잠가 둠) |

설정 화면의 "데이터 저장 위치"에서 항목별 사용 용량, 디스크 남은 공간, 마지막 백업 시각을 볼 수 있고, 아래 백업·복원
명령도 실행 방식에 맞춰 보여 줍니다.

### 백업과 복원 (데스크톱 앱)

**앱을 닫은 뒤** 프로젝트 폴더의 PowerShell에서 실행합니다. 앱이 실행 중이면(잠금 파일) 아무것도 바꾸지 않고 멈춥니다.
백업은 저장 폴더 전체를 `%LOCALAPPDATA%\DataCraftStudio\backups`에 `.tar.gz`와 체크섬 파일(`.sha256`)로 저장합니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/desktop-backup.ps1
powershell -ExecutionPolicy Bypass -File scripts/desktop-backup.ps1 -OutDir D:\datacraft-backups   # 다른 위치
```

복원은 체크섬과 내용(상대 경로만, 링크 없음, 두 데이터베이스 파일 포함)을 확인한 뒤 **빈 저장 폴더에만** 합니다.
데이터가 있는 폴더를 바꾸려면 `-Replace`를 줍니다. 그때도 바꾸기 전에 현재 데이터를 자동으로 백업합니다. 보관 파일
형식이 `backup.ps1`과 같아서 Docker 볼륨의 백업도 이 명령으로 복원됩니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/desktop-restore.ps1 -Archive "$env:LOCALAPPDATA\DataCraftStudio\backups\<파일>.tar.gz"
powershell -ExecutionPolicy Bypass -File scripts/desktop-restore.ps1 -Archive "$env:LOCALAPPDATA\DataCraftStudio\backups\<파일>.tar.gz" -Replace
```

다른 PC로 옮길 때: 새 PC에 2절대로 설치하고 앱을 한 번 열었다 닫은 뒤, 백업 파일과 `.sha256` 파일을 복사해
`-Replace`로 복원합니다.

### 백업과 복원 (Docker로 실행할 때)

볼륨 전체를 저장소의 `backups\` 폴더(Git 제외)에 `.tar.gz`와 체크섬 파일(`.sha256`)로 저장합니다.
두 데이터베이스를 일관된 상태로 담기 위해 복사하는 몇 초 동안 API를 멈췄다가 다시 시작합니다.
이미 있는 API 이미지만 쓰며 아무것도 내려받지 않습니다. 백업을 확인한 뒤 볼륨에 `last-backup.json`(시각·
파일 이름·크기, 폴더 경로는 남기지 않음)을 남겨 설정 화면이 마지막 백업 시각을 보여 줍니다. 복원한 데이터에는
그 백업을 만들 때 있던 기록(그보다 앞선 백업)이 보입니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/backup.ps1
powershell -ExecutionPolicy Bypass -File scripts/backup.ps1 -OutDir D:\datacraft-backups   # 다른 위치
```

복원은 체크섬과 내용을 확인한 뒤 **빈 볼륨에만** 합니다. 데이터가 있는 볼륨을 바꾸려면 `-Replace`를 줍니다. 그때도
바꾸기 전에 현재 데이터를 자동으로 백업합니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\datacraft-datacraft-studio-<시각>.tar.gz
powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\datacraft-datacraft-studio-<시각>.tar.gz -Replace
```

다른 PC로 옮길 때: 새 PC에서 `docker compose up --build -d`를 한 번 실행한 뒤(이미지 준비), 백업 파일과 `.sha256`
파일을 `backups\`에 복사해 `-Replace`로 복원합니다.

### 저장 데이터 초기화 (설정 화면)

설정 → 데이터 저장 위치 → "저장 데이터 초기화…"는 원본 파일, 분석 데이터, 그리고 이것으로 만든 데이터셋·
파이프라인·차트·대시보드·저장한 쿼리·품질 진단·내보낸 파일을 모두 지워 처음 설치한 상태로 되돌립니다.
`backups` 폴더와 `.env` 설정은 남습니다. 확인 대화상자에서 지울 항목의 개수를 보여 주고, `데이터 초기화`를
그대로 입력해야 실행됩니다. 파이프라인이나 SQL 쿼리가 실행 중이면 초기화하지 않습니다.

기본으로 먼저 지울 데이터 전체를 저장 공간의 `backups/before-reset/`에 백업합니다(위 백업과 같은 구성). 디스크 공간이
모자라 백업할 수 없으면 아무것도 지우지 않습니다. 복원은 저장 공간 전체를 바꾸므로 그 안의 백업도 사라집니다. 그래서
되돌릴 때는 백업 파일을 저장 공간 밖으로 먼저 꺼낸 뒤 복원하며, 초기화가 끝나면 화면에 이 두 명령이 그대로 나옵니다.
데스크톱 앱에서는 앱을 닫은 뒤 실행합니다.

```powershell
# 데스크톱 앱
New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\DataCraftStudio\backups" | Out-Null; Copy-Item "$env:LOCALAPPDATA\DataCraftStudio\storage\backups\before-reset\datacraft-before-reset-<시각>.tar.gz*" "$env:LOCALAPPDATA\DataCraftStudio\backups"
powershell -ExecutionPolicy Bypass -File scripts/desktop-restore.ps1 -Archive "$env:LOCALAPPDATA\DataCraftStudio\backups\datacraft-before-reset-<시각>.tar.gz" -Replace

# Docker
New-Item -ItemType Directory -Force backups | Out-Null; docker compose cp api:/app/storage/backups/before-reset/. backups
powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\datacraft-before-reset-<시각>.tar.gz -Replace
```

필요 없어진 초기화 전 백업은 데스크톱 앱에서는 탐색기로 그 폴더의 파일을 지우고, Docker에서는
`docker compose exec api rm /app/storage/backups/before-reset/<파일>`으로 지웁니다.

### 완전히 지우기

먼저 백업한 뒤에만 합니다. 아래는 모든 데이터를 되돌릴 수 없게 지웁니다.

- **데스크톱 앱:** 앱을 제거한 뒤 `%LOCALAPPDATA%\DataCraftStudio` 폴더를 지웁니다(저장 폴더, 기록, 창 설정, 옮기기 백업이
  모두 들어 있음).
- **Docker:** 프로젝트 폴더에서 아래 두 명령을 실행합니다. 두 번째 명령이 데이터를 지웁니다.

```powershell
docker compose down
docker volume rm datacraft-studio_datacraft_storage
```

## 5. 설정 바꾸기 (`.env`)

프로젝트 폴더의 `.env.example`을 `.env`로 복사해 값을 바꾼 뒤, 데스크톱 앱은 창을 닫았다 다시 열고 Docker는
`docker compose up -d`로 다시 시작합니다. `.env`는 Git에서 제외됩니다. API 키나 계정은 필요 없습니다(선택 기능인 AI 도우미만 OpenAI 키가 필요하며 6절). 설정 화면의 "사용 제한"에 서버가 실제로 적용 중인 값이 나옵니다.
화면은 크기를 Windows 탐색기처럼 KB·MB·GB(1 KB = 1,024바이트)로 표시합니다. 아래 표의 MiB와 같은 크기이므로
`.env` 값의 뜻은 그대로입니다(예: 52428800바이트는 화면에 50 MB).

| 값 | 기본 | 뜻 |
|---|---|---|
| `WEB_PORT` | `3000` | Docker로 실행할 때 `127.0.0.1`에 공개할 웹 포트(허용 Host/Origin도 함께 바뀜). 데스크톱 앱은 3210·8210·8211로 고정 |
| `API_MEMORY_LIMIT` | `4g` | 분석 서버 메모리 상한. Docker는 컨테이너가 재시작되고, 데스크톱 앱은 서버가 끝난 뒤 앱이 다시 띄웁니다(하던 작업은 "중단됨") |
| `DATACRAFT_MAX_UPLOAD_BYTES` / `DATACRAFT_MAX_PARQUET_UPLOAD_BYTES` | 50 MiB / 100 MiB | 업로드 파일 크기. 128 MB를 넘기려면 `apps/web/next.config.ts`의 `proxyClientMaxBodySize`도 올리고 다시 빌드 |
| `DATACRAFT_IMPORT_TIMEOUT_SECONDS` | `240` | 파일 하나를 읽고 검사해 저장하는 시간 한도(업로드가 끝난 뒤부터). 웹 프록시의 300초보다 짧게 둡니다 |
| `DATACRAFT_IMPORT_MAX_CONCURRENT` | `1` | 동시에 불러올 수 있는 파일 수(넘으면 거부) |
| `DATACRAFT_PIPELINE_TIMEOUT_SECONDS` | `600` | 파이프라인 실행 시간 한도 |
| `DATACRAFT_PIPELINE_MAX_JOIN_ROWS` | `10000000` | 결합 결과 행 수 한도(실행 전에 계산) |
| `DATACRAFT_SQL_TIMEOUT_SECONDS` | `15` | SQL·차트 데이터·버전 비교 시간 한도 |
| `DATACRAFT_SQL_DEFAULT_ROWS` / `DATACRAFT_SQL_MAX_ROWS` | `200` / `1000` | SQL 결과 행 수 |
| `DATACRAFT_SQL_MEMORY_LIMIT_MB` | `512` | 분석 엔진(DuckDB) 메모리 한도 |
| `DATACRAFT_SQL_MAX_CONCURRENT` | `2` | 동시에 실행할 수 있는 SQL 수 |
| `DATACRAFT_ANALYTICS_MAX_TEMP_MB` | `2048` | 분석 엔진이 메모리에 안 들어가는 데이터에 쓸 임시 디스크 |
| `DATACRAFT_QUALITY_TIMEOUT_SECONDS` | `60` | 품질 진단 계산 시간 한도 |
| `DATACRAFT_EXPORT_TIMEOUT_SECONDS` / `DATACRAFT_MAX_EXPORT_BYTES` | `120` / 2 GiB | 내보내기 시간·파일 크기 한도(SQL 결과 파일도 같음) |
| `DATACRAFT_SQL_EXPORT_MAX_ROWS` | `1000000` | SQL 결과 파일의 최대 행 수(넘으면 잘라서 만들지 않고 거부) |

나머지 값과 설명은 `.env.example`에 있습니다.

## 6. AI 도우미 (선택, 기본은 꺼짐)

SQL 화면과 파이프라인 편집기에서 한국어로 질문하면 AI가 **SQL 또는 파이프라인 그래프를 제안**해 주는 선택
기능입니다(ADR-020, v1.1). 켜지 않으면 이 절의 어떤 것도 동작하지 않고 앱은 지금까지처럼 외부 연결 없이 쓰입니다.

- **제안만 합니다.** AI는 쿼리를 실행하거나 파이프라인을 실행·저장하지 않습니다. SQL 제안은 "편집기에 넣기"를
  눌러야 편집기에 들어가고(바로 아래 "되돌리기"가 있음) 실행은 직접 합니다. 파이프라인 제안은 변경 요약(삭제가
  있으면 맨 위에 경고)을 보고 "캔버스에 적용"을 눌러야 바뀌며, 저장하지 않은 변경으로 남고 Ctrl+Z 한 번으로
  통째로 되돌립니다. 저장과 실행도 직접 합니다.
- **AI의 답도 검사합니다.** 제안한 SQL은 사람이 쓴 SQL과 같은 SQL 검사(7절 보안 원칙)를, 제안한 그래프는 같은
  파이프라인 검증을 거치며 결과(통과/거부 사유)가 제안 카드에 함께 보입니다.
- **API 키는 사용자가 직접 넣습니다.** OpenAI API 키(https://platform.openai.com)가 필요합니다. 개발 도구나
  이 저장소의 어떤 스크립트도 키를 입력하지 않습니다.

### 켜기

프로젝트 폴더의 `.env`(없으면 `.env.example`을 복사)에 아래 두 줄을 적습니다. `<...>` 자리에 본인의 키를 넣습니다.

```text
COMPOSE_PROFILES=ai
OPENAI_API_KEY=<여기에 본인의 OpenAI API 키>
```

데스크톱 앱은 창을 닫았다 다시 열면 됩니다. 앱이 두 줄을 읽어 중계 프로세스(`127.0.0.1:8211`)를 함께 띄우고, 키는
그 프로세스의 환경에만 넘깁니다(ADR-036). Docker로 실행할 때는:

```powershell
docker compose up --build -d
docker compose ps        # api, web, ai-relay 가 모두 (healthy)
```

`--build`를 빼지 마세요. 이미지가 없을 때 `up -d`만 하면 먼저 Docker Hub에서 받으려는 시도가 나오고(`pull access denied` 같은 메시지) 그 뒤에야 빌드합니다.
설정 화면의 "AI 도우미" 상태가 `연결됨 (gpt-5.4-mini)`이면 켜진 것입니다. 상태는 세 가지입니다: `꺼짐`(중계
없음), `API 키 없음`(중계는 있으나 키가 비어 있음), `연결됨 (모델 이름)`. 백업 스크립트도 `.env`를 따르므로 중계가
있어도 그대로 동작합니다.

### 끄기

1. `.env`에서 위 두 줄(`COMPOSE_PROFILES=ai`, `OPENAI_API_KEY=...`)을 지웁니다.
2. 데스크톱 앱은 창을 닫았다 다시 열면 끝입니다. Docker는 중계 컨테이너를 멈추고 지운 뒤(`docker compose rm --stop --force ai-relay`)
   `docker compose up -d`를 실행합니다.

**`docker compose up -d --remove-orphans`로는 꺼지지 않습니다.** 프로필이 꺼진 서비스는 "고아(orphan) 컨테이너"로
취급되지 않아 중계가 키를 가진 채 계속 실행됩니다. Docker에서는 위 2번의 `rm`을 꼭 하세요. 끈 뒤 설정 화면이 `꺼짐`이면 됩니다.

### 무엇이 OpenAI로 나가는가

질문할 때마다 아래만 `ai-relay`를 거쳐 OpenAI로 보냅니다. 창의 **"보낼 내용 보기"**가 실제로 보낼 내용을 그대로
보여 줍니다(아무것도 보내지 않고 키만 빠짐). 현재 SQL, 마지막 오류, 데이터셋 열 정보는 창에서 끌 수 있습니다.

| 보냄 | 보내지 않음 |
|---|---|
| 데이터셋 이름·행 수·열 이름·자료형 | **데이터 행, 미리보기 값, 쿼리 결과, 품질 진단 값** |
| 편집기의 SQL, 또는 파이프라인 그래프 전체 — 직접 쓴 SQL이나 필터 조건 안의 값(리터럴)도 그대로 포함 | 파일 이름·경로, 서버가 만든 물리 테이블 이름(`ds_<uuid>`) |
| 마지막 SQL 오류 사유, 그래프 검증 문제 | API 키(키는 중계 컨테이너 안에만 있음) |
| 질문과 최근 대화(최대 10턴) | |

- 파일 이름은 보내지 않지만 데이터셋 이름은 보냅니다. 불러올 때 이름을 적지 않았다면 데이터셋 이름은 처음 올린
  파일 이름(확장자 제외)이므로, 파일 이름에 드러나면 안 되는 내용이 있으면 불러올 때 다른 이름을 적으세요.
- OpenAI 요청은 `store: false`로 보내 OpenAI가 응답을 저장하도록 요청하지 않습니다. OpenAI 쪽의 그 밖의 처리와
  보관 정책은 OpenAI의 약관을 따릅니다.
- 질문·대화·답은 이 브라우저의 `sessionStorage`에만 있고("새 대화"로 지움) 서버는 저장하지 않습니다. 로그에도
  질문·맥락·답·SQL·키를 남기지 않습니다.
- 키는 `ai-relay` 컨테이너의 환경에만 있습니다. 브라우저, `api`·`web` 컨테이너, 로그, 백업 파일, 화면 어디에도
  넣지 않습니다. 중계는 데이터 볼륨이 없고(읽기 전용 파일 시스템, 임시 메모리만), `api`는 계속 인터넷에 나가는
  길이 없습니다. 인터넷으로 나가는 것은 중계의 OpenAI 호출 하나뿐입니다.
- 도우미를 쓰는 동안은 위 표의 내용이 OpenAI라는 외부 서비스로 나갑니다. 민감한 열 이름·필터 값이 있다면 보내기
  전에 "보낼 내용 보기"로 확인하거나 도우미를 끄세요.

### 비용과 사용 한도

기본 모델은 `gpt-5.4-mini`(100만 토큰당 입력 $0.75, 출력 $4.50, 2026-11 기준)입니다. 질문 한 번이 입력 약
1만 토큰, 출력 약 1,500 토큰이면 **대략 $0.014(20원 안팎)** 입니다. 맥락이 크거나 대화가 길면 더 듭니다. 답 아래에
쓴 토큰 수가 작게 보입니다. 요금은 OpenAI 계정에 청구되므로 **OpenAI 대시보드(Billing → Limits)에서 월 사용 한도를
직접 걸어 두세요.** 화면의 "취소"는 기다리기를 멈출 뿐이라 이미 보낸 요청의 요금은 생길 수 있습니다.

### 모델 바꾸기

`.env`에 `DATACRAFT_AI_MODEL=<모델 이름>`을 적고 `docker compose up -d`로 다시 시작합니다(중계가 새 값으로
다시 만들어집니다). 구조화된 출력을 지원하는 모델이어야 합니다. `gpt-5-mini`와 `gpt-5-nano`는 OpenAI가
**2026-12-11에 종료**할 예정이라 쓰지 마세요. 모델 지원 목록은 OpenAI 문서에서 다시 확인하세요. 응답 대기 시간
등 나머지 `DATACRAFT_AI_*` 값은 `.env.example`에 설명이 있습니다.

### 문제 해결

| 화면에 보이는 것 | 뜻과 할 일 |
|---|---|
| "AI 도우미가 꺼져 있습니다" | 중계가 없습니다. `.env`의 두 줄과 `docker compose up --build -d`를 확인하고 `docker compose ps`에서 `ai-relay`가 `healthy`인지 봅니다 |
| "OpenAI API 키가 설정되지 않았습니다" (`API 키 없음`) | `.env`의 `OPENAI_API_KEY=` 뒤가 비었거나 공백입니다. 키를 넣고 `docker compose up -d` |
| "OpenAI가 API 키를 받아들이지 않았습니다" | 키가 잘못됐거나 취소됐습니다. 키를 다시 확인해 `.env`를 고치고 `docker compose up -d` |
| "잠시 뒤 다시 시도하세요. 계속되면 OpenAI 사용 한도를 확인하세요" | OpenAI의 속도·요금 한도(429)입니다. 잠시 뒤 다시 하거나 대시보드의 사용 한도·잔액을 확인합니다 |
| "응답이 늦습니다. 다시 시도하세요" | 시간 초과(기본 90초)입니다. 다시 시도하거나 질문을 줄입니다 |
| "답을 만들지 못했습니다. 질문을 바꿔 보세요" | 답이 잘리거나 AI가 거절했거나 형식이 맞지 않았습니다. 질문을 구체적으로 바꿉니다. 노드가 많은 파이프라인의 답은 출력 토큰 한도(`.env`의 `DATACRAFT_AI_MAX_OUTPUT_TOKENS`, 기본 4000)에 걸려 잘릴 수 있습니다. 요청을 나눠 묻거나 이 값을 늘리고 `docker compose up -d` |
| 질문·맥락이 너무 큼 (422/413) | 질문(최대 2,000자)을 줄이거나 "새 대화"로 대화를 지우고, 맥락(현재 SQL·열 정보)을 끕니다 |
| "형식이 맞지 않는 제안이라 적용할 수 없습니다" | AI가 만든 그래프를 캔버스에 놓을 수 없습니다: 그래프로 읽을 수 없거나, 노드 ID를 두 번 썼거나, 캔버스에 그릴 수 없는 연결(없는 노드나 그 노드에 없는 입력을 가리키는 연결, 결과 저장 노드에서 나가는 연결)이 있습니다. 제안 카드가 없고 적용되지 않으니 질문을 바꿔 다시 합니다. 검증에만 걸린 그래프는 이 문장 대신 제안 카드에 검증 문제가 보이고, 적용한 뒤 캔버스에서 고칠 수 있습니다 |

중계 기록(데스크톱 앱은 `%LOCALAPPDATA%\DataCraftStudio\logs\relay.log`, Docker는 `docker compose logs --tail=100 ai-relay`)에는
요청 ID·걸린 시간·토큰 수·결과 코드만 남습니다.

## 7. 보안 원칙

- **로컬 전용:** 웹만 `127.0.0.1:<WEB_PORT>`에 공개합니다. API는 호스트 포트가 없고 인터넷 경로가 없는
  내부 네트워크에만 있습니다. 브라우저는 같은 출처의 `/backend/*`만 부르고 Next.js 서버가 API로 전달합니다.
  `Host`·`Origin`을 검사하고 변경 요청에는 CSRF 헤더가 있어야 하며 CORS는 열지 않습니다.
- **SQL:** sqlglot으로 파싱한 트리 전체를 허용 목록으로 검사하고, 검사한 트리에서 다시 만든 SQL만 읽기
  전용 트랜잭션에서 실행합니다. 파일·네트워크 함수, `ATTACH`/`COPY`/`PRAGMA`/`INSTALL`/`LOAD`, 쓰기, 여러
  문장은 거부합니다. DuckDB 자체도 외부 접근과 확장 로드를 끈 채 열립니다.
- **임의 코드 없음:** 사용자 Python·셸·임의 SQL을 실행하지 않습니다. 파이프라인은 정해진 노드만 씁니다.
- **업로드:** 실제로 받은 바이트로 크기를 재고 형식·내용을 검사하며, 경로 조작·압축 폭탄·매크로 파일
  (XLSM)을 거부합니다. 저장 경로는 서버가 만든 UUID입니다.
- **내보내기:** CSV에서 `=`, `+`, `-`, `@`, 탭, CR(전각 포함)로 시작하는 글자 칸 앞에 작은따옴표를 붙여
  스프레드시트 수식 실행을 막습니다. 값을 그대로 옮기려면 Parquet을 씁니다.
- **기록:** 로그에 데이터 값·쿼리 문장·내부 경로를 남기지 않습니다. 오류 응답에도 내부 경로나 스택 추적이
  없습니다.

## 8. 흔한 문제

- **글자와 여백이 너무 크게(또는 작게) 보임:** 데스크톱 앱은 설정 → "화면 크기"에서 고르거나 Ctrl + 마우스 휠로
  바꿉니다(3절). Windows 배율이 150%인 노트북에서는 기본 90%가 1440px 너비로 설계한 화면에 가깝습니다.
- **데스크톱 앱이 시작 화면에서 멈추거나 오류를 보임:** 화면의 문장이 원인(포트 사용 중, 분석 서버가 응답하지 않음,
  프로젝트 폴더가 아님 등)을 말합니다. 자세한 기록은 `%LOCALAPPDATA%\DataCraftStudio\launcher.log`와 `logs\api.log`에
  있습니다. 3210·8210·8211 포트를 다른 프로그램이 쓰고 있으면 `netstat -ano | findstr :8210`처럼 찾아 그 프로그램을
  닫습니다. 프로젝트 폴더를 옮겼으면 시작 화면의 '프로젝트 폴더 고르기'로 다시 고릅니다.
- **(Docker) 브라우저가 열리지 않음 / `docker compose ps`에 `unhealthy`:** `docker compose logs --tail=100 api`로
  원인을 봅니다. 저장 공간과 데이터베이스 상태는 설정 화면의 "서비스 상태"와
  `http://localhost:3000/backend/health`에 나옵니다.
- **(Docker) Docker Desktop이 꺼져 있음** (`failed to connect to the docker API at npipe:...dockerDesktopLinuxEngine`):
  Docker Desktop을 실행하고 `docker info`가 응답할 때까지(보통 1~2분) 기다립니다.
- **Docker Desktop이 `...dockerInference` 또는 `...engine.sock: The file cannot be accessed by the system`
  오류로 시작되지 않음:** 이전 실행이 남긴 소켓 파일 때문입니다. Docker Desktop을 완전히 종료하고
  `%LOCALAPPDATA%\Docker\run`, `%LOCALAPPDATA%\docker-secrets-engine` 폴더 이름을 바꾼 뒤(예: `run.old`)
  다시 실행합니다. Docker Desktop 업데이트도 권장합니다. **"Reset to factory defaults"는 앱 데이터를
  지우므로 누르지 않습니다.**
- **(Docker) 3000번 포트를 이미 다른 프로그램이 씀:** `netstat -ano | findstr :3000`으로 점유 프로세스를 찾아
  종료하거나, `.env`에 `WEB_PORT=3001`처럼 다른 포트를 지정하고 `docker compose up -d` 후
  `http://localhost:3001`을 엽니다.
- **업로드가 거부됨:** 오류 메시지가 이유(크기·형식·내용·행/열 수·디스크 공간)를 말합니다. 한도는 설정
  화면에서 확인하고 `.env`에서 바꿀 수 있습니다(5절). 이미 저장된 것과 같은 내용의 파일은 "이미 저장된
  데이터입니다"로 멈추며, "기존 데이터셋 열기"나 "그래도 불러오기"를 고를 수 있습니다(같은 XLSX라도 다른
  시트는 중복이 아닙니다). 미리보기에서 한글이 깨지면 "CSV 문자 인코딩"을 바꿉니다.
- **SQL이 거부됨:** `SELECT`/`WITH ... SELECT` 한 문장만 실행합니다. 화면에 거부 사유가 나옵니다.
  테이블 자리에는 데이터셋 이름을 씁니다(공백·한글이 있으면 `"매출 정리"`처럼 큰따옴표).
  파일 읽기 함수(`read_csv_auto` 등)와 변경 문장은 항상 거부됩니다.
- **가져오기·SQL·품질 진단·내보내기가 시간 한도로 멈춤:** `.env`의 `DATACRAFT_IMPORT_TIMEOUT_SECONDS`,
  `DATACRAFT_SQL_TIMEOUT_SECONDS`, `DATACRAFT_QUALITY_TIMEOUT_SECONDS`, `DATACRAFT_EXPORT_TIMEOUT_SECONDS`를
  늘립니다(가져오기 한도를 300초 넘게 올리려면 `apps/web/next.config.ts`의 `proxyTimeout`도 올리고 다시 빌드). 멈춘 작업은 아무
  결과도 남기지 않습니다. 메모리 한도(413)에 걸리면 `DATACRAFT_SQL_MEMORY_LIMIT_MB`를 늘립니다.
- **API 컨테이너가 메모리 부족으로 다시 시작됨:** `.env`의 `API_MEMORY_LIMIT`를 늘리거나(Docker Desktop의
  WSL 메모리 안에서) 데이터를 나눠 불러옵니다. 하던 가져오기·실행은 "중단됨"으로 기록되고, 이미 게시된
  데이터는 영향받지 않습니다. 파이프라인 실행은 "다시 시도"할 수 있습니다.
- **보관한 데이터셋·파이프라인을 되살리고 싶음:** 설정 화면의 "보관한 항목"에서 "되돌리기"를 누릅니다.
  같은 이름의 항목이 이미 있으면 그 항목의 이름을 먼저 바꾸거나 보관합니다. 전체를 이전 시점으로
  되돌리려면 백업에서 복원합니다(4절).
- **데이터셋을 보관할 수 없음:** 차트·파이프라인·실행 중인 작업이 그 데이터셋을 쓰고 있으면 보관을
  거부하고 쓰고 있는 항목을 보여 줍니다. 그 항목을 먼저 지우거나 바꿉니다.

## 9. 검사 명령 (개발자용)

```powershell
# API (apps/api) — Python 3.14, uv
$env:UV_PYTHON_DOWNLOADS = 'never'
uv run ruff format --check .
uv run ruff check .
uv run mypy
uv run pytest -q

# Web (apps/web) — Node 24
npm run lint
npm run typecheck
npm test
npm run build

# 데스크톱 앱 (apps/desktop) — Electron
npm test                     # 켜기·끄기 순서 단위 테스트
node scripts/smoke.mjs       # 앱이 3000번에서 응답할 때, 실제 창으로 점검
npm run dist                 # Windows 설치 파일(release/), makensis 필요

# E2E 스펙 타입 검사 (tests/e2e)
npx --no-install tsc --noEmit

# 저장소 루트
powershell -ExecutionPolicy Bypass -File scripts/check-api-contract.ps1
powershell -ExecutionPolicy Bypass -File scripts/check-docs.ps1
powershell -ExecutionPolicy Bypass -File scripts/e2e.ps1                    # Playwright 전체
powershell -ExecutionPolicy Bypass -File scripts/backup-restore-check.ps1   # 백업 → 볼륨 삭제 → 복원 검증
powershell -ExecutionPolicy Bypass -File scripts/release-check.ps1          # PRD 데모·오프라인·재시작·AI 도우미 단계(가짜 OpenAI 서버)
```

Docker를 쓰는 검사는 모두 별도의 일회용 Compose 프로젝트 `datacraft-e2e`(포트 3100, 전용 볼륨)에서만
돌며 3000번 스택과 그 데이터를 건드리지 않습니다. API를 바꾸면 계약을 다시 만듭니다
(`apps/api`: `uv run python -m app.openapi_export`, `apps/web`: `npm run gen:api`). 릴리스 전 확인 항목은
`docs/release-checklist.md`, 성능 실측은 `docs/benchmarks/README.md`에 있습니다.

## 10. 문서

프로젝트 문서는 모두 `docs/` 폴더에 있습니다(이 README도 `docs/README.md`).

| 문서 | 내용 |
|---|---|
| `docs/PRD.md` | 제품 요구사항, 사용자 스토리, 데모 시나리오 |
| `docs/ARCHITECTURE.md` | 구조, 데이터 모델, API, SQL 보안 모델, 결정 기록(ADR) 목록 |
| `docs/decisions/` | ADR-008~031 상세(실행기, SQL 샌드박스, SQL Studio, 차트, 대시보드, 품질, 내보내기, 이력·백업, v1.0.0 범위와 PRD 대비 차이, 정밀 숫자, 편집 보호, 긴 작업, 선택적 AI 도우미, 파이프라인 시작 안내, 품질 요약과 해당 행, 변환 노드와 가져오기 미리보기, SQL 결과 파일·저장 쿼리·저장 공간, 디자인 토큰, 새 입력 버전, 행 이어 붙이기 노드, 저장 규칙과 검사 노드, 대시보드 공통 필터와 표 위젯, 대시보드 인쇄와 차트 이미지, 피벗과 누적·순위 계산 노드) |
| `docs/release-checklist.md` | 릴리스 점검표와 v1.1.0·v1.0.1·v1.0.0 점검 결과 |
| `docs/benchmarks/README.md` | 100,000행 × 20열 실측 |
| `apps/api/README.md`, `apps/web/README.md` | 서비스별 동작 규칙과 오류 코드 |
| `tests/fixtures/README.md`, `tests/perf/README.md` | 데모 데이터 기대값, 성능 측정 방법 |
| `docs/TASKS.md`, `docs/GIT_COMMIT_PLAN.md`, `docs/AGENTS.md` | 개발 체크리스트, 커밋 계획, 개발 에이전트 규칙 |
| `docs/CLAUDE_KICKOFF_PROMPT.md`, `docs/CLAUDE_CONTINUE_PROMPT.md` | 개발 세션 시작·이어가기 지침 |

개발에는 Claude Code를 사용했으며, 개발하는 동안에는 Claude 서비스 연결이 필요했습니다. 완성된 앱은 어떤
LLM이나 외부 서비스도 쓰지 않습니다. 단, 선택 기능인 AI 도우미(ADR-020, v1.1)를 켠 경우에만 데이터 없는
`ai-relay`를 거쳐 OpenAI API를 부릅니다.

## 11. 라이선스

소스코드 공개 여부와 라이선스는 소유자가 정합니다. 이 저장소는 별도 라이선스를 선언하지 않으며, 의존성은
각자의 라이선스를 따릅니다.
