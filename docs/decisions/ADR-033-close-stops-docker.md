# ADR-033 — 앱 창을 닫으면 Docker Desktop과 WSL까지 끄기

- 상태: 일부 대체됨(ADR-037). PowerShell 실행기는 없앴고, 끄기 순서와 `DATACRAFT_CLOSE_MODE`는 데스크톱 앱의 Docker 방식(`apps/desktop/src/stack.ts`)에 남음
- 관련: T24 (바탕화면 바로 가기, `scripts/open-app.ps1`), AGENTS.md 4절 (위험한 작업은 명시적 동의)
- 계기: 2026-11-29 사용자 요청 "DataCraft를 끄면 VmmemWSL도 같이 꺼지게"

## 배경

앱은 Docker Desktop 위의 컨테이너로 돌고, Docker Desktop은 WSL2 가상 머신(작업 관리자의 `VmmemWSL`) 안에서 돈다.
바탕화면 아이콘은 Docker Desktop과 컨테이너를 켜고 Edge 앱 창을 연 뒤 끝났으므로, 창을 닫아도 컨테이너·Docker
Desktop·WSL 가상 머신이 그대로 남아 약 2.5GB를 차지했다. 사용자 PC에는 다른 프로젝트의 컨테이너(Supabase 등)와
다른 WSL 배포판(Ubuntu 등)도 있다.

## 결정

1. **창을 지켜보는 것은 실행기다.** 아이콘으로 여는 Edge 앱 창은 앱 전용 프로필(`--user-data-dir=%LOCALAPPDATA%\DataCraftStudio\edge-<프로젝트>`)
   로 연다. 사용자의 평소 Edge와 다른 브라우저 프로세스가 되므로 그 프로세스의 창만 보고 앱 창이 열려 있는지 안다.
   새 프로필이 Windows 계정으로 저절로 로그인하고 동기화 동의 창을 앱 위에 띄우지 않도록 `--disable-features=msImplicitSignin`과
   `--disable-sync`를 붙인다(이 PC에서 확인). 실행기(숨은 PowerShell)는 창을 연 뒤 끝나지 않고 2초마다 확인하며, 세 번 연속(약 6초) 창이 없으면 닫힌 것으로 본다.
   창이 여러 개면 마지막 창이 닫힐 때다. 지켜보는 실행기는 하나뿐이고(이름 있는 뮤텍스), 그 뒤에 누른 아이콘은 창만
   더 연다.
2. **끄는 순서.** 앱 컨테이너 `docker compose stop`(지우지 않음, 볼륨 그대로) → 다른 컨테이너 확인 → `docker desktop stop`
   → Docker의 WSL 배포판이 내려가기를 기다림 → 실행 중인 WSL 배포판이 하나도 없을 때만 `wsl --shutdown`. WSL 가상
   머신은 마지막 배포판이 멈추고 1분쯤 뒤 스스로 내려가지만 바로 메모리를 돌려주려고 부른다. 다른 배포판이 돌고 있으면
   부르지 않는다(그 배포판이 가상 머신을 쓰므로 어차피 남는다).
3. **다른 컨테이너가 있으면 묻는다.** `.env`의 `DATACRAFT_CLOSE_MODE`(기본 `ask`)가 정한다. `ask`는 다른 컨테이너가
   실행 중일 때 이름과 개수를 보여 주고 Docker Desktop까지 끌지 묻는다(사용자가 2026-11-29에 고름). `docker`는 묻지
   않고 끄고, `app`은 다른 컨테이너가 있으면 Docker Desktop을 남기며, `none`은 예전처럼 아무것도 끄지 않는다.
4. **끄는 중에 아이콘을 누르면** 정리가 끝날 때까지 "정리하는 중" 창을 보여 주고 끝나면 다시 시작한다. 켜는 것과 끄는
   것은 같은 뮤텍스로 겹치지 않으며, 끄기 직전에 창을 다시 확인해 그새 열린 창이 있으면 끄지 않는다.
5. **기록.** 무엇을 멈췄고 무엇을 왜 남겼는지를 `%LOCALAPPDATA%\DataCraftStudio\launcher.log`(256KB에서 교체)에 남긴다.
   컨테이너 이름 외의 데이터는 남기지 않는다.

## 결과

- 창을 닫으면 메모리가 돌아오지만 다음에 열 때 Docker Desktop을 켜느라 1~2분 더 걸린다.
- 앱 전용 Edge 프로필로 바뀌므로 이전 프로필에 남아 있던 "저장하지 않은 편집 내용"(브라우저 저장소)은 새 창에서 보이지
  않는다. 서버에 저장한 데이터와는 무관하다.
- 창을 닫을 때 실행 중이던 파이프라인·가져오기는 컨테이너가 멈추며 중단되고, 다음 시작 때 중단으로 기록된다(기존 동작).
- 주소창에 직접 연 탭, `-NoWindow` 점검 실행, Edge가 없어 기본 브라우저로 연 경우는 지켜보지 않는다.
- `docker compose down`이 아니라 `stop`이므로 다음 실행은 기존 컨테이너를 `start`한다(T24 동작 그대로).
