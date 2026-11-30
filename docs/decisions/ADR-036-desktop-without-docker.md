# ADR-036 — 데스크톱 앱을 Docker 없이 실행 (2단계)

- 상태: 채택 (T51)
- 관련: ADR-035(Electron 창, 1단계), ADR-033(창을 닫으면 Docker·WSL 끄기), ADR-004(DuckDB 소유 프로세스 하나), ADR-020(AI 중계), ADR-024·032(백업과 초기화)
- 계기: 1단계 관문의 PC 측정(2026-11-30). Electron 창은 Edge 앱 창과 메모리가 거의 같았고(WorkingSet 485MB 대 536MB),
  앱이 열린 동안 VmmemWSL이 2.5~3.1GB로 대부분을 차지했다(PC 16GB, 남은 메모리 약 3.4GB). 사용자가 "2단계 진행"을 골랐다.

## 결정

1. **설치 파일이 실행 환경을 담는다.** `resources/backend/python`에 독립형 CPython 3.14(python-build-standalone,
   uv가 설치하는 빌드)와 `apps/api/uv.lock`의 패키지를, `resources/backend/api`에 API 코드를, `resources/web`에
   Next.js standalone 서버를 넣는다. 잠금 파일이 Docker 이미지와 같으므로 패키지 버전도 같다. 모두 클라우드에서 교차
   빌드한다(`apps/desktop/scripts/build-runtime.mjs`: `uv python install …-windows-x86_64-none`,
   `uv pip install --python-platform x86_64-pc-windows-msvc --require-hashes`). Python 바이트코드는 빌드 때
   `unchecked-hash`로 만들어 두고, 실행은 `-B -E -s`로 설치 폴더에 아무것도 쓰지 않고 사용자 환경 변수를 무시한다.
   웹의 `sharp`(이미지 최적화용 네이티브 모듈)는 빼고, 다른 네이티브 모듈이 남으면 빌드가 실패한다.
2. **앱이 프로세스를 직접 띄운다(`src/local.ts`).** API(`python -m app.local_server api`, 127.0.0.1:8210) → 응답 확인
   → (AI를 켠 경우) 중계(`… relay`, 127.0.0.1:8211) → 웹(Electron 자신을 `ELECTRON_RUN_AS_NODE`로, 127.0.0.1:3210)
   순서다. 포트는 고정이고(바뀌면 창의 브라우저 저장소가 다른 출처가 된다), 이미 쓰이고 있으면 시작 화면이 알린다.
   웹은 `API_INTERNAL_URL=http://127.0.0.1:8210`으로 따로 빌드한다(`NEXT_DIST_DIR=.next-desktop`). 브라우저가 같은
   출처의 `/backend/*`만 부르고 Next.js가 API로 넘기는 구조는 그대로다. 각 프로세스의 출력은
   `%LOCALAPPDATA%\DataCraftStudio\logs\{api,web,relay}.log`(5MB에서 한 번 돌림)에 남는다.
3. **Docker 격리를 대신하는 장치(`apps/api/app/local_server.py`).**
   - 루프백에서만 듣는다. API가 부를 수 있는 바깥 주소는 중계 하나이고, 그 주소가 이 컴퓨터(루프백)가 아니면 시작하지 않는다.
   - Windows Job Object로 API 메모리를 4GB(`.env`의 `API_MEMORY_LIMIT`), 중계를 256MB로 묶는다. 넘으면 할당이 실패해
     프로세스가 끝나고, 앱이 다시 띄운다(10분에 3번까지, 컨테이너의 `restart: unless-stopped`에 해당). 중단된 작업은
     지금처럼 시작 때 정리된다.
   - API는 실행하는 동안 storage 폴더의 `.datacraft.lock`을 잠근다. 두 번째 API는 종료 코드 3으로 끝나 DuckDB 주인은
     늘 하나다(앱 하나만 실행과 함께, ADR-004).
   - 중계는 루프백이라 이 컴퓨터의 다른 프로그램도 닿을 수 있으므로, 실행마다 만든 토큰(`DATACRAFT_AI_RELAY_TOKEN`,
     `X-DataCraft-Relay-Token`)이 있어야 받는다. OpenAI 키는 중계 프로세스의 환경 변수에만 있고 로그에 남지 않는다.
   - 쓰기는 storage 폴더와 기록 폴더에만 한다. 예외로 Next.js가 자기 캐시(`resources/web/.next-desktop/cache`)를 쓸 수
     있다(Docker에서는 tmpfs였다). 설치 폴더는 현재 사용자 소유라 쓰기가 막히지는 않으며, 다시 설치하면 지워진다.
4. **종료.** Windows에는 부모가 보낼 부드러운 종료 신호가 없고, 그냥 끝내면 DuckDB가 쓰던 중에 끊길 수 있다. 그래서
   API와 중계는 `POST /_local/shutdown`에 실행마다 만든 토큰(`X-DataCraft-Shutdown`)이 있을 때만 Ctrl+C와 같은 순서로
   멈춘다(작업을 '중단됨'으로 남기고 두 저장소를 닫음). 토큰이 틀리거나 루프백이 아니면 다른 없는 주소와 같은 404다.
   창을 닫으면 웹(데이터 없음)을 끝내고, 중계와 API에 종료를 요청하고, 15초 안에 끝나지 않을 때만 강제로 끝낸다.
   앱이 비정상 종료돼도 자식이 남지 않도록 API·중계는 부모 프로세스 핸들을 기다리고(`WaitForSingleObject`), 웹은 2초마다
   부모를 확인해 부모가 없으면 스스로 끝낸다. 이 방식에서는 Docker·WSL을 건드리지 않으므로 묻는 대화상자도 없다.
5. **데이터 옮기기(`src/migrate.ts`).** 실행 환경이 담긴 설치 파일로 처음 켤 때 storage 폴더에 데이터가 없고 Docker
   CLI가 있으면 한 번 묻는다(옮기기 / 빈 상태로 시작 / Docker 방식으로 계속). 옮기기는 Docker 스택을 켜고, 프로젝트의
   `scripts/backup.ps1`로 볼륨을 `%LOCALAPPDATA%\DataCraftStudio\backups`에 .tar.gz로 뜨고(API를 멈춘 채 복사), 체크섬을
   확인하고, Windows `tar.exe`로 `storage.partial`에 풀고, 카탈로그와 분석 데이터베이스가 있을 때만 `storage`로 옮긴다.
   그 뒤 Docker는 닫기 방식(`DATACRAFT_CLOSE_MODE`)대로 끈다. 실패하면 storage 폴더는 그대로이고 다시 시도할 수 있다.
   Docker 볼륨은 지우지 않는다(되돌아갈 길이며, 지울지는 사용자가 나중에 정한다). 저장 폴더에 데이터가 있으면 옮기지 않는다.
6. **실행 방식 설정.** `%LOCALAPPDATA%\DataCraftStudio\desktop\settings.json`의 `backend`가 `"local"`(Docker 없이) 또는
   `"docker"`(1단계 방식)다. 첫 시작에서 정해지고, Docker 방식으로 돌아가려면 이 값을 `"docker"`로 바꾼다. 옮긴 뒤 Docker
   방식으로 켜면 데이터가 갈라진다고 경고한다. 실행 환경이 없는 빌드(저장소에서 `npm start`)는 지금처럼 Docker 방식이다.
7. **`.env`는 계속 프로젝트 폴더의 것을 읽는다.** API 설정(`DATACRAFT_*`)은 앱이 정하는 값(저장 위치, 허용 호스트, 중계
   주소, 포트, 토큰)을 빼고 그대로 넘긴다. AI 도우미는 Docker와 같이 `COMPOSE_PROFILES`에 `ai`가 있고 키가 있을 때만
   켠다. 키를 따로 암호화해 옮기지 않는 이유는 키가 이미 같은 컴퓨터의 `.env`에 평문으로 있기 때문이다(설계 문서의
   safeStorage 안은 쓰지 않았다).
8. **백업과 복원.** Docker 없이 쓰는 storage 폴더용 `scripts/desktop-backup.ps1`, `scripts/desktop-restore.ps1`을 둔다.
   보관 파일의 형식은 `backup.ps1`과 같아서 서로 복원할 수 있다. 앱이 실행 중이면(잠금 파일) 거부한다.

## 결과

- 앱이 열린 동안 VmmemWSL이 없다. 대신 Python API와 Node 웹 프로세스가 생긴다. PC 측정(2026-11-30)에서 앱 전체가 작업 집합 673MB였고 VmmemWSL은 없었다(1단계는 VmmemWSL만 2.5~3.1GB, 자세한 값은 TASKS.md T51).
  켤 때 Docker Desktop 기동(1~2분)을 기다리지 않는다. 설치 파일은 Python과 Polars·DuckDB·PyArrow를 담아 커진다.
- 남는 차이: 운영체제가 API의 바깥 연결을 막아 주지는 않는다(코드와 시작 검사로만 막는다. 막으려면 관리자 권한의 방화벽
  규칙이 필요하다). 메모리를 넘으면 컨테이너처럼 재시작되는 대신 할당 실패로 끝나고 앱이 다시 띄운다. 권한 없는 사용자와
  읽기 전용 파일 시스템 대신 현재 Windows 사용자 권한으로 돈다(다른 데스크톱 앱과 같음).
- API를 Windows에서 처음 돌리므로 pytest 전체를 PC에서 한 번 돌려 확인한다(열린 파일을 지우거나 이름을 바꿀 수 없는 등).
- AGENTS.md의 '배포는 Docker Compose'와 완료 조건, PRD·README의 설치 절차 개정, 예전 실행기·PWA 코드 정리는 3단계에서 한다.
  compose 파일은 개발·E2E·되돌아가기용으로 남는다.
- 검사: API `tests/test_local_server.py`(종료 토큰, 루프백, 부모 감시, 잠금, 설정 검사, 중계 토큰, 실제 프로세스), 데스크톱
  `src/local.test.ts`·`src/migrate.test.ts`, `scripts/smoke.mjs --local`(Linux 실행 환경으로 실제 창: API·웹을 띄워 앱을
  열고, 창을 닫으면 둘 다 끝나는지).
