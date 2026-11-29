# DataCraft Studio 데스크톱 앱 (apps/desktop)

Electron 창 하나로 DataCraft Studio를 엽니다(ADR-035). 백엔드는 지금처럼 Docker Compose 스택이고,
창은 `http://localhost:<WEB_PORT>`의 웹 화면을 프레임 없이 띄웁니다. 창 단추(최소화·최대화·닫기)는 웹의
제목 표시줄(`apps/web/components/title-bar.tsx`)이 preload의 `window.datacraftDesktop`으로 그립니다.

| 파일 | 하는 일 |
| --- | --- |
| `src/main.ts` | 창, 시작 화면, 하나만 실행, 닫기 전 확인, 보안 설정 |
| `src/stack.ts` | Docker 켜기·끄기 순서(ADR-033을 옮김). 시스템 호출은 모두 주입받아 테스트한다 |
| `src/preload.ts` | 페이지에 내놓는 다리(창 단추 다섯 함수, 시작 화면에서만 다시 시도·폴더 고르기) |
| `static/start.*` | 시작·정리 화면(앱에 담긴 파일, 네트워크 없음) |
| `installer/installer.nsi` | 현재 사용자용 설치 파일(NSIS) |

## 명령

```bash
npm ci
npm test                 # 빌드 후 단위 테스트(node --test)
npm start                # 이 저장소를 프로젝트 폴더로 써서 창을 연다
node scripts/smoke.mjs   # 앱이 3000번에서 응답할 때 실제 창으로 점검 (Linux는 xvfb-run -a)
npm run dist             # release/DataCraft-Studio-Setup-<버전>.exe
```

`npm run dist`는 electron-builder로 Windows 앱 폴더(`release/win-unpacked`)를 만든 뒤 `makensis`로 설치 파일을
묶습니다. Windows에서는 NSIS를, Linux에서는 `apt-get install nsis`를 먼저 설치합니다. Wine은 필요 없습니다.

## 데이터와 기록

창의 설정(프로젝트 폴더, 창 크기)과 브라우저 저장소는 `%LOCALAPPDATA%\DataCraftStudio\desktop`, 켜기·끄기 기록은
`%LOCALAPPDATA%\DataCraftStudio\launcher.log`(`[desktop]` 표시)에 있습니다. 앱 데이터는 Docker 볼륨에 그대로 있고,
설치·제거는 이 둘과 프로젝트 폴더를 건드리지 않습니다.
