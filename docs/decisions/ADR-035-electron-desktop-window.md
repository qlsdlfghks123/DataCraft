# ADR-035 — Electron 데스크톱 창 (1단계: 백엔드는 Docker 그대로)

- 상태: 채택 (T50)
- 관련: ADR-033(창을 닫으면 Docker·WSL 끄기), ADR-034(로고와 앱 자체 제목 표시줄), ADR-004(DuckDB 소유 프로세스 하나)
- 계기: 2026-11-29 사용자 요청 "Edge 설치형 웹 앱 대신 Electron 프로그램으로". 설계 문서(3단계 계획)에서 사용자가
  "1단계 진행, Docker 없이 실행(2단계)은 1단계에서 PC 메모리를 잰 뒤 결정"을 골랐다.

## 배경

ADR-034는 창 단추까지 직접 그리려면 데스크톱 래퍼가 필요하다고 보고, 그 대신 Edge 설치형 웹 앱의 Window Controls
Overlay를 택했다. 그 결과 처음 한 번 Edge에서 앱을 설치하고 ˄ 단추를 눌러야 했고, 오른쪽 위 창 단추는 Edge가 그렸다.
창을 닫을 때의 정리(ADR-033)는 숨은 PowerShell이 2초마다 Edge 창을 찾아 판단했다.

## 결정

1. **`apps/desktop`에 Electron 창을 둔다.** 웹 화면은 지금 Next.js를 그대로 띄우고(`http://localhost:<WEB_PORT>`),
   백엔드는 지금처럼 Docker Compose 스택이다. 이 단계에서 메모리(VmmemWSL)는 줄지 않는다. 줄이는 것은 2단계(Docker
   없이 실행)의 몫이며, 2단계는 사용자의 별도 승인 뒤에 한다.
2. **프레임 없는 창과 앱이 그린 창 단추.** 창은 `frame: false`다. preload가 `window.datacraftDesktop`으로 최소화,
   최대화/복원, 닫기, 최대화 여부와 그 변화 알림만 내놓는다. 제목 표시줄(`components/title-bar.tsx`)은 이 다리가 있을 때만
   오른쪽 끝에 `WindowControls`(46px × 막대 높이, 토큰 색, 닫기 위 강조는 `destructive`)를 그리고, '앱으로 설치' 단추와
   ˄ 안내는 숨긴다. 브라우저 탭과 Edge 앱 창은 예전 그대로다. 최대화 단추 위의 Windows 11 Snap Layouts 메뉴는 뜨지
   않는다(Win+Z는 된다). 설계 문서의 추천안이며, 사용자가 따로 바꾸지 않아 이대로 진행했다.
3. **창의 보안.** `contextIsolation`, `sandbox`, `nodeIntegration: false`. 앱 주소와 시작 화면(앱에 담긴 파일) 밖으로의
   이동, 새 창, webview는 막는다. 권한 요청은 클립보드 쓰기만 허용한다. IPC는 보낸 쪽 주소가 앱 주소나 시작 화면일 때만
   받는다. 시작 화면 전용 기능(다시 시도, 폴더 고르기)은 `file:` 페이지에만 노출한다. 앱 페이지의 CSP는 그대로다.
4. **켜기와 끄기는 Electron이 한다(ADR-033 이식).** `open-app.ps1`의 순서를 `src/stack.ts`로 옮겼다. 켤 때 앱이
   응답하면 바로 열고, 아니면 Docker Desktop을 켜고(`docker desktop start`, 없으면 `Docker Desktop.exe`) 있는
   컨테이너는 `start`, 없으면 설치된 이미지로 `up -d --no-build`(빌드하지 않음). 창을 닫으면 컨테이너 `stop`(지우지
   않음), 다른 컨테이너가 있으면 `DATACRAFT_CLOSE_MODE`(`.env`, 기본 `ask`)대로 묻거나 남기고, `docker desktop stop`
   뒤 실행 중인 WSL 배포판이 없을 때만 `wsl --shutdown`. 2초 간격 창 감시와 6초 판정은 창의 `close` 이벤트로 바뀌었다.
   기록은 같은 `launcher.log`에 `[desktop]` 표시를 붙여 남긴다.
5. **닫기 전 확인 두 가지.** 실행 중인 가져오기·파이프라인이 있으면(`/backend/jobs`, `/backend/pipeline-runs`의
   `queued`·`running`) 중단된다고 묻는다. 저장하지 않은 편집이 있어 페이지가 `beforeunload`로 막으면, Electron은
   대화상자 없이 닫기만 막으므로 `will-prevent-unload`에서 "나가기/머무르기"를 묻는다.
6. **하나만 실행.** `requestSingleInstanceLock`. 아이콘을 다시 누르면 열린 창이 앞으로 온다. 정리 중에 누르면 정리가
   끝난 뒤 다시 시작한다(`app.relaunch`, ADR-033과 같은 동작).
7. **프로젝트 폴더.** compose 파일이 있는 저장소 폴더는 처음 켤 때 한 번 고르고(`compose.yaml`의 `name: datacraft-studio`
   로 확인) `%LOCALAPPDATA%\DataCraftStudio\desktop\settings.json`에 창 크기와 함께 기억한다. 창의 브라우저 저장소도
   같은 폴더라 Edge 앱 프로필에 남은 초안·사이드바 상태는 넘어오지 않는다(서버 데이터와 무관).
8. **설치 파일.** electron-builder로 Windows 앱 폴더(`--win dir`)를 만들고, NSIS 컴파일러(`makensis`)로 직접 쓴
   스크립트(`installer/installer.nsi`)를 묶는다. 현재 사용자에게만 설치(관리자 권한 없음, `%LOCALAPPDATA%\Programs\DataCraft Studio`),
   바탕화면·시작 메뉴의 "DataCraft Studio" 바로 가기를 이 앱으로 바꾼다. 앱이 열려 있으면 닫으라고 묻고 강제로 끄지
   않는다(강제 종료는 정리를 건너뛴다). 제거해도 데이터와 프로젝트 폴더는 그대로다. electron-builder의 NSIS 대상은
   제거 프로그램을 만들려고 Wine을 실행하는데, 클라우드 빌드 환경에서 Wine이 돌지 않아 이 방식을 택했다.
9. **업데이트와 서명은 없다.** 업데이트 확인 요청은 금지(AGENTS.md 2절)이므로 새 버전은 새 설치 파일을 덮어 설치한다.
   (업데이트 부분은 ADR-039가 대체: 사용자가 누르거나 켰을 때만 확인하는 새 버전 알림. 서명은 여전히 없다.)
   서명하지 않으므로 처음 실행할 때 Windows SmartScreen에서 '추가 정보 → 실행'을 한 번 누른다.

## 결과

- 웹 화면이 바뀌었으므로(창 단추) PC에서는 `docker compose up --build -d`로 웹 이미지를 다시 만들어야 단추가 보인다.
  이미지가 예전 것이면 Electron 창에 창 단추가 없다(창은 Alt+F4, 작업 표시줄로 닫을 수 있다).
- `scripts/open-app.ps1`, `create-shortcut.ps1`, PWA 매니페스트와 WCO 대응 CSS는 3단계까지 남긴다. 설치 파일이 같은 이름의
  바로 가기를 덮어쓰므로 아이콘은 Electron 창을 연다.
- Electron의 Chromium은 스스로 갱신되지 않는다. 다시 빌드할 때 Electron을 최신 안정판으로 올린다. 창이 여는 페이지는
  자기 로컬 주소뿐이다.
- 검사: `apps/desktop`의 `npm test`(켜기·끄기 순서, `.env` 읽기, 작업 세기), `scripts/smoke.mjs`(실제 Electron 창에서
  앱 표시, 창 단추, 다른 주소 차단, 닫기 뒤 종료), 웹의 `components/title-bar.test.tsx`.
