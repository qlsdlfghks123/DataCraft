# DataCraft Studio 데스크톱 앱 (apps/desktop)

Electron 창 하나로 DataCraft Studio를 엽니다(ADR-035). 설치 파일에 실행 환경이 들어 있으면 API와 웹 서버를
앱이 직접 띄우고(Docker 없이, ADR-036, `http://localhost:3210`), 아니면(또는 설정이 `"docker"`이면) Docker Compose
스택을 켜고 `http://localhost:<WEB_PORT>`를 엽니다. 창은 웹 화면을 프레임 없이 띄웁니다. 창 단추(최소화·최대화·닫기)는 웹의
제목 표시줄(`apps/web/components/title-bar.tsx`)이 preload의 `window.datacraftDesktop`으로 그립니다.

| 파일 | 하는 일 |
| --- | --- |
| `src/main.ts` | 창, 시작 화면, 하나만 실행, 닫기 전 확인, 보안 설정 |
| `src/stack.ts` | Docker 켜기·끄기 순서(ADR-033을 옮김). 시스템 호출은 모두 주입받아 테스트한다 |
| `src/local.ts` | Docker 없이 API·웹·AI 중계를 띄우고 끄는 순서(ADR-036) |
| `src/migrate.ts` | Docker 볼륨의 데이터를 storage 폴더로 옮기기(backup.ps1 → 체크섬 → tar 풀기 → 옮기기) |
| `src/zoom.ts` | 화면 크기(T53): 기본 90%, 고를 수 있는 단계, 기억한 값 검사 |
| `src/update.ts` | 새 버전 알림(T55, ADR-039): 확인·내려받기 상태, 자동 확인(기본 꺼짐), 오류 분류. electron-updater는 주입받아 테스트한다 |
| `static/app-update.yml` | electron-updater 설정(GitHub Releases, 캐시 `%LOCALAPPDATA%\DataCraftStudio\updates`) |
| `scripts/build-runtime.mjs` | 실행 환경 만들기: Windows용 Python 3.14 + uv.lock 패키지, API 코드, 웹 standalone(`build/runtime`) |
| `static/web-launch.js` | 웹 서버를 띄우고 앱이 사라지면 함께 끝내는 시작 파일(실행 환경의 `web/launch.js`) |
| `src/preload.ts` | 페이지에 내놓는 다리(창 단추 다섯 함수, 실행 방식 `backend`, 화면 크기, 시작 화면에서만 다시 시도·폴더 고르기) |
| `static/start.*` | 시작·정리 화면(앱에 담긴 파일, 네트워크 없음) |
| `installer/installer.nsi` | 현재 사용자용 설치 파일(NSIS) |

## 명령

```bash
npm ci
npm test                 # 빌드 후 단위 테스트(node --test)
npm start                # 이 저장소를 프로젝트 폴더로 써서 창을 연다(build/runtime이 있으면 Docker 없이)
node scripts/smoke.mjs   # 앱이 3000번에서 응답할 때 실제 창으로 점검 (Linux는 xvfb-run -a)
node scripts/build-runtime.mjs --linux && xvfb-run -a node scripts/smoke.mjs --local   # Docker 없이 실제 창 점검
xvfb-run -a node scripts/smoke.mjs --update   # 시험 피드로 새 버전 확인 → 배지 → 내려받기 → 닫고 설치 파일 실행
npm run dist             # 실행 환경까지 만든 뒤 release/DataCraft-Studio-Setup-<버전>.exe
```

`npm run dist`는 electron-builder로 Windows 앱 폴더(`release/win-unpacked`)를 만든 뒤 `makensis`로 설치 파일을
묶습니다. Windows에서는 NSIS를, Linux에서는 `apt-get install nsis`를 먼저 설치합니다. Wine은 필요 없습니다.

`npm run dist`는 먼저 `scripts/build-runtime.mjs`로 Windows용 실행 환경을 만듭니다(uv와 `apps/web`의 `npm ci`가
필요합니다). Python은 uv가 설치하는 python-build-standalone 빌드를, 패키지는 `apps/api/uv.lock`을 해시 확인과 함께
Windows용으로 받습니다. 웹은 `NEXT_DIST_DIR=.next-desktop`, `API_INTERNAL_URL=http://127.0.0.1:8210`으로 따로 빌드하므로
`next dev`나 Docker 이미지의 빌드를 건드리지 않습니다.

## 릴리스와 새 버전 알림 (T55, ADR-039)

`npm run dist`는 `release/`에 설치 파일과 함께 `latest.yml`(버전, SHA-512, 크기)과 `SHA256SUMS.txt`를 만든다. GitHub
릴리스는 태그 `v<버전>`(예: `v1.4.0`)으로 내고 이 세 파일을 올린다. 앱은 사용자가 설정에서 '지금 확인'을 누르거나 자동
확인을 켰을 때만 이 `latest.yml`을 읽는다(기본 꺼짐). '다시 시작해서 업데이트'는 앱을 평소처럼 닫은 뒤 받은 설치 파일을
`--updated --force-run`으로 실행하고, 설치 파일은 앱 파일이 풀릴 때까지 기다린 뒤 진행 창만 보이고 새 버전을 연다.
`DATACRAFT_UPDATE_FEED=http://.../`(latest.yml과 설치 파일이 있는 주소)를 주면 GitHub 대신 그 주소를 읽는다(시험용).

## 데이터와 기록

창의 설정(프로젝트 폴더, 실행 방식 `backend`, 창 크기, 화면 크기 `zoom`)과 브라우저 저장소는 `%LOCALAPPDATA%\DataCraftStudio\desktop`,
켜기·끄기 기록은 `%LOCALAPPDATA%\DataCraftStudio\launcher.log`(`[desktop]` 표시)에 있습니다. Docker 없이 실행할 때 앱
데이터는 `%LOCALAPPDATA%\DataCraftStudio\storage`, 서버 기록은 `logs\api.log`·`web.log`·`relay.log`에 있고, Docker 방식의
데이터는 Docker 볼륨에 있습니다. 설치·제거는 이 폴더들과 Docker 볼륨, 프로젝트 폴더를 건드리지 않습니다.

## 화면 크기 (T53)

Windows는 창을 디스플레이 배율(노트북은 흔히 150%)만큼 키우므로, 1920px 화면에서도 페이지가 쓰는 너비는 약 1280 CSS px다.
화면은 1440px 너비로 설계했으므로 창은 페이지를 기본 90%(`webPreferences.zoomFactor`)로 그린다. Ctrl + 마우스 휠
(`zoom-changed`), Ctrl + `+`/`-`, 설정 화면의 "화면 크기"(`window:set-zoom`)가 `ZOOM_STEPS`의 다음 단계로 바꾸고, 값은
`settings.json`의 `zoom`에 남는다. Ctrl + `0`은 기본값으로 돌아간다. Chromium은 배율을 주소(출처)마다 따로 두므로 이동할
때마다(`did-navigate`) 다시 맞춘다.
