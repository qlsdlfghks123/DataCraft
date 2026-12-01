# ADR-037 — 데스크톱 앱을 기본 설치로 하고 예전 실행기·설치형 웹 앱을 없앰 (3단계)

- 상태: 채택 (T52)
- 관련: ADR-033(창을 닫으면 Docker·WSL 끄기), ADR-034(설치형 웹 앱과 제목 표시줄), ADR-035(Electron 창, 1단계),
  ADR-036(Docker 없이 실행, 2단계), AGENTS.md 2절·8절
- 계기: 2단계 PC 확인(2026-11-30) 뒤 사용자가 "3단계(설치 안내 문서 개정, 예전 실행기 정리) 실행"을 요청(2026-12-01).

## 결정

1. **기본 설치는 데스크톱 앱이다.** 사용자는 `DataCraft-Studio-Setup-<버전>.exe`로 설치하고, 앱은 Docker 없이 API와 웹
   서버를 직접 띄운다(ADR-036). Docker Compose 스택은 없애지 않는다. 개발, E2E·스모크 검사, 브라우저 탭으로 쓰기,
   데스크톱 앱의 Docker 방식(`settings.json`의 `"backend": "docker"`, 되돌아갈 길)에 쓴다. 두 방식의 API·웹 코드와
   잠금 파일(`uv.lock`)은 같다.
2. **PowerShell 실행기를 없앤다.** `scripts/open-app.ps1`, `scripts/open-app.messages.json`, `scripts/create-shortcut.ps1`
   (T24, ADR-033)을 지운다. 설치 파일이 같은 이름의 바탕화면·시작 메뉴 아이콘을 만들며 예전 아이콘을 덮어쓴다.
   ADR-033의 끄기 순서(앱 컨테이너 정지 → Docker Desktop 종료 → 실행 중인 WSL이 없을 때만 `wsl --shutdown`)와
   `DATACRAFT_CLOSE_MODE`는 데스크톱 앱의 Docker 방식(`apps/desktop/src/stack.ts`)에 그대로 남는다.
3. **설치형 웹 앱(PWA)을 없앤다.** `app/manifest.ts`, 매니페스트 아이콘(`public/icons`), "앱으로 설치" 단추와 ˄ 안내,
   Window Controls Overlay용 CSS(`env(titlebar-area-*)`)를 지운다. 제목 표시줄(사이드바 숨기기, 뒤로·앞으로, 현재
   메뉴)은 남는다. 데스크톱 창에서는 창의 제목 표시줄이고(창 단추를 직접 그림), 브라우저 탭에서는 앱의 위쪽 도구
   막대다. 파비콘과 앱 아이콘(`app/icon.svg` → `favicon.ico`)은 그대로다.
4. **화면 안내는 실행 방식을 따른다.** 데스크톱 창의 preload가 `window.datacraftDesktop.backend`(`"local"` 또는
   `"docker"`)를 알려 주고, 설정 화면의 저장 위치·백업과 복원·초기화 뒤 복원 명령은 Docker 없이 실행할 때
   storage 폴더와 `desktop-backup.ps1`·`desktop-restore.ps1`을, 그 밖(Docker 방식, 브라우저 탭)에는 Docker 볼륨과
   `backup.ps1`·`restore.ps1`을 보인다.
5. **AGENTS.md·PRD·README를 고친다.** '배포는 Docker Compose' 규칙과 완료 조건을 '데스크톱 앱(Docker 없이)이 기본,
   Compose는 개발·검사·되돌아가기용'으로 바꾼다. 격리 규칙은 두 방식 모두에 적용한다(Docker에서는 내부 네트워크·
   읽기 전용 파일 시스템, 데스크톱에서는 ADR-036의 대체 장치).

## 사용자 PC에 남는 것

설치 파일은 사용자의 파일을 지우지 않으므로 예전 방식의 흔적은 남는다. 앱 전용 Edge 프로필
(`%LOCALAPPDATA%\DataCraftStudio\edge-datacraft-studio`)과 그 프로필에 설치한 DataCraft 웹 앱, Docker 볼륨
`datacraft-studio_datacraft_storage`(옮기기 전 데이터)다. 데스크톱 앱은 이것들을 쓰지 않는다. 지우는 방법은 README
3절에 적고, 지울지는 사용자가 정한다.

## 결과

- 사용자 문서의 첫 설치 절차에 Docker Desktop이 없다. 인터넷도 필요 없다(설치 파일에 모두 들어 있음).
- 브라우저 탭에서 쓰는 경우(Compose)에도 앱은 그대로 동작하지만 설치형 앱으로 설치할 수는 없다.
- 이미 설치한 Edge 웹 앱은 매니페스트가 사라져도 열리지만 Docker 스택이 없으면 빈 화면이므로 지우는 것을 권한다.
- 검사: 웹 `title-bar.test.tsx`(설치 단추 없음), `storage-reset.test.tsx`·`display-zoom.test.tsx`(실행 방식별 안내),
  API `test_deployment_config.py`(`.env.example`의 값이 Compose나 데스크톱 앱 중 하나에서 쓰임).
