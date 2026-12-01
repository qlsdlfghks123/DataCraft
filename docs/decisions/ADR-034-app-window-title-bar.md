# ADR-034 — 로고와 앱 자체 제목 표시줄(설치형 앱 + Window Controls Overlay)

- 상태: 일부 대체됨(ADR-035, ADR-037). 로고와 제목 표시줄은 남고, 설치형 웹 앱·Window Controls Overlay는 없앰
- 관련: ADR-025(디자인 토큰), ADR-033(앱 창과 실행기), `docs/DESIGN_BRIEF.md`
- 계기: 2026-11-29 사용자 요청 "DataCraft 로고를 만들고, OS 기본 제목 표시줄을 숨기고, ChatGPT 데스크톱 앱처럼 커스텀 타이틀 바를 만들기(사이드 메뉴 숨기기 버튼 필수)"

## 배경

바탕화면 아이콘은 Edge `--app` 창을 연다. 이 창은 Windows 기본 제목 표시줄(아이콘, 제목, 최소화·최대화·닫기)을
그대로 보이고, 아이콘과 파비콘은 Next.js 기본 로고였다. 웹 페이지는 창을 최소화하거나 최대화할 수 없으므로 제목
표시줄을 페이지가 직접 그리려면 두 길이 있다.

1. **데스크톱 래퍼(Electron, Tauri, WebView2).** 창 단추까지 직접 그릴 수 있지만 Node나 Rust 도구, 별도 실행 파일,
   빌드·배포 절차가 새로 생긴다. 지금 앱은 Docker 이미지 둘과 PowerShell 실행기로 끝나는 구조다.
2. **설치형 웹 앱(PWA)의 Window Controls Overlay.** 매니페스트에 `display_override: ["window-controls-overlay"]`를
   적은 앱을 Edge에 설치하면, 그 창은 운영체제 제목 표시줄을 숨기고 페이지가 그 자리까지 그린다. 최소화·최대화·닫기
   단추는 Edge가 Windows 모양 그대로 오른쪽 위에 겹쳐 그린다(ChatGPT 데스크톱 앱의 단추와 같은 모양).

## 결정

1. **2번을 쓴다.** 새 실행 파일이나 도구 없이 지금 실행기(Edge 앱 전용 프로필, ADR-033)에 얹을 수 있고, 창 단추는
   Windows 표준이라 따로 그리지 않아도 된다. 래퍼는 창 단추 모양까지 바꿔야 할 이유가 생길 때 다시 검토한다.
2. **제목 표시줄 구성(`components/title-bar.tsx`).** 왼쪽부터 사이드바 숨기기/보이기, 뒤로, 앞으로, 현재 메뉴 이름.
   사이드바를 숨기면 그 자리에 로고와 "DataCraft Studio"가 나타난다(사이드바 머리에 있던 이름이 사라지므로).
   빈 곳은 창을 끄는 손잡이다(`app-region: drag`, 두 번 누르면 최대화). 높이와 너비는 Edge가 알려 주는
   `env(titlebar-area-*)`를 따르고, 설치 전 창이나 브라우저 탭에서는 같은 막대가 40px 도구 막대로 보인다.
   메뉴(파일·편집·보기)는 이 앱에 해당 동작이 없어 두지 않는다.
3. **사이드바 숨김 상태**는 `<html data-sidebar="collapsed">`와 localStorage(`datacraft.sidebar`)에 둔다. 머리의
   작은 스크립트가 첫 화면을 그리기 전에 저장된 값을 붙여 깜빡임이 없다. 숨긴 사이드바는 너비 0과 `visibility: hidden`
   으로 탭 이동에서도 빠진다. 단추는 `aria-expanded`와 `aria-controls="app-sidebar"`를 가진다.
4. **뒤로/앞으로**는 창의 기록(`history.back()/forward()`)을 쓴다. 갈 곳이 없으면 Navigation API(Chromium)의
   `canGoBack/canGoForward`로 비활성화한다. Alt+←/→도 그대로 동작한다. 편집 중인 화면을 뒤로 떠나면 기존처럼
   브라우저에 남은 초안이 보호한다(ADR-018).
5. **설치와 전환.** 설치는 페이지가 대신할 수 없으므로 앱이 "앱으로 설치" 단추를 보인다(`beforeinstallprompt`).
   설치한 앱은 처음에 Edge 제목 표시줄이 보이고, 그 줄의 ˄(제목 표시줄 숨기기) 단추를 한 번 누르면 이후 계속
   숨긴 상태로 열린다(Chromium 기본값, 앱마다 기억). 앱은 설치됐지만 겹쳐 그리기가 꺼져 있으면 한 줄 안내를 보인다.
   실행기(`open-app.ps1`)는 앱 전용 프로필에 설치된 앱이 있으면 `--app-id`로 설치된 창을 열고, 없으면 예전처럼
   `--app` 창을 연다. 앱 id는 프로필의 `Default\Web Applications\Manifest Resources` 아래 폴더 이름에서 읽는다
   (이 프로필에는 DataCraft만 설치된다). Chromium 문서의 규칙(매니페스트 id의 SHA-256)으로 계산한 값은 이 PC의
   Edge 158이 붙인 id와 달랐다(2026-11-30 확인).
6. **로고.** 짙은 청록(primary) 둥근 사각형 안에 기둥 하나와 데이터 행 세 줄로 자른 "D". 원본은 `app/icon.svg`
   하나이고, `apps/web/scripts/make-icons.mjs`가 파비콘(16~256px ICO, 바탕화면 아이콘과 실행기 창 아이콘도 이 파일),
   apple-icon, 매니페스트 아이콘(192·512·maskable)을 만든다. 앱 안에서는 `components/app-logo.tsx`가 같은 경로를
   색 토큰으로 그린다. 매니페스트와 `theme-color`의 색은 `--sidebar`(제목 표시줄 배경)의 hex 사본(tokens.ts)이다.

## 결과

- 설치 후 한 번은 사용자가 Edge의 ˄ 단추를 눌러야 제목 표시줄이 합쳐진다.
- Edge 설치 창에서 "바탕화면 바로 가기 만들기"를 고르면 Edge가 만든 아이콘이 따로 생긴다. 그 아이콘은 Docker와
  앱을 켜지 않고 창만 열므로, DataCraft 아이콘(실행기)으로 여는 것을 기본으로 안내한다.
- 시작 메뉴 등에서 Edge가 등록한 앱 항목으로 열어도 창은 같은 프로필이라 실행기가 지켜보는 창으로 잡힌다(실행기가
  이미 지켜보고 있을 때).
- Docker 이미지가 `public/`(아이콘)을 함께 복사한다.
