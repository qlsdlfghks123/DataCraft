# ADR-016 — v1.0.0 릴리스 범위: PRD와 다른 점, 홈 화면 최근 실행, 배포 설정 검사

- 상태: 채택 (T23)
- 관련: ADR-008 (파이프라인 실행), ADR-010 (SQL Studio), ADR-011 (차트), ADR-012 (대시보드와 보관),
  ADR-013 (품질 진단), ADR-014 (내보내기), ADR-015 (이력과 백업)

## 배경

T23의 수용 기준은 "새 PC/깨끗한 볼륨에서 문서만 보고 설치 가능, 필수 기능과 제외 범위 명료"다. PRD는 개발
명세로 쓰였고, 구현하면서 몇 가지는 ADR-008~015에서 PRD와 다르게 정했다. 그 차이가 여러 ADR에 흩어져
있으면 사용자가 v1.0.0에 무엇이 있고 없는지 알기 어렵다. 또 T23에서 홈 화면의 "최근 실행" 카드가 자리표시로
남아 실행 기록이 있어도 "아직 실행한 파이프라인이 없습니다"라고 말하는 것과, `.env.example`이 안내하는
설정 셋이 컨테이너에 전달되지 않는 것을 발견했다.

## 결정

1. **v1.0.0은 PRD 3절의 MVP와 v1 범위를 아래 차이와 함께 출시한다.** README 1절의 "포함하지 않는 것"이
   사용자용 요약이다.

   | PRD 문구 | v1.0.0 | 근거 |
   |---|---|---|
   | 8절 `/dashboards/[id]`: 차트/표 위젯 배치, 필터 | 차트 위젯만, 필터 없음. 표는 각 차트의 "표로 보기" | ADR-012 |
   | US-07: 데이터셋 삭제 시 참조 무결성 | 삭제 대신 되돌릴 수 있는 보관. 쓰이는 데이터셋은 보관을 거부 | ADR-012, ADR-015 |
   | 데이터 모델의 `saved_query`, `query_history` | 만들지 않음(쿼리 문장을 저장하지 않음) | ADR-010 |
   | 3절: CSV/Parquet 결과 내보내기 | 데이터셋 버전만 내보냄. SQL 결과는 파이프라인 결과로 만든 뒤 내보냄 | ADR-014 |
   | 차트 설정 저장·복원 | 계열 하나, 데이터셋 버전에 고정 | ADR-011 |
   | ARCHITECTURE ADR-007: 장시간 작업의 안전한 취소 | 파이프라인 실행과 SQL은 취소 가능. 가져오기·품질 진단·내보내기는 요청 안에서 동기로 실행되고 시간 한도로만 멈춤 | ADR-008, ADR-013, ADR-014 |
   | 물리 삭제 | 없음(데이터셋·파이프라인·내보낸 파일) | ADR-015 |

   그 밖의 PRD 제외 범위(LLM, 로그인, 협업, 공개 호스팅, 외부 데이터 수집, 예약 실행, 결제)는 그대로다.
2. **홈 화면 "최근 실행"은 파이프라인을 가로지르는 목록 API 하나로 채운다.** `GET /pipeline-runs?limit=`가
   보관하지 않은 파이프라인의 실행을 시작 시각 최신순으로, 각 실행 문서(`RunOut`)와 파이프라인 이름을 함께
   돌려준다(`RecentRunListOut`). `GET /pipelines`의 `last_run`은 파이프라인 순서라서 "가장 최근 실행"이 아니고,
   화면이 파이프라인마다 실행 목록을 부르면 요청이 파이프라인 수만큼 늘어난다. 보관한 파이프라인의 실행은
   기록이므로 목록에서 빠지고, 되돌리면 다시 나온다(출처와 파이프라인 화면에서는 계속 보인다). 상태 이름은
   화면 어디서나 `lib/pipeline/runs.ts`의 이름을 쓴다(출처 카드가 따로 두던 이름표를 없앰).
3. **문서화한 설정은 반드시 컨테이너에 전달한다.** Docker에서는 Compose만 `.env`를 읽으므로
   `compose.yaml`이 넘기지 않은 `DATACRAFT_*` 값은 조용히 무시되고 설정 화면은 기본값을 보여 준다.
   `DATACRAFT_PIPELINE_TIMEOUT_SECONDS`, `DATACRAFT_PIPELINE_MAX_JOIN_ROWS`,
   `DATACRAFT_ANALYTICS_MAX_TEMP_MB`가 그랬으므로 전달을 추가했다. `.env`에서 바꿀 수 없는 값(저장 위치,
   `WEB_PORT`에서 만드는 허용 Host/Origin)은 `.env.example`에서 빼고 주석으로 설명한다.
   `apps/api/tests/test_deployment_config.py`가 `.env.example`·`compose.yaml`·`Settings`의 이름과 기본값이
   맞는지 검사한다.
4. **버전은 1.0.0이다.** API(`app.__version__`, `pyproject.toml`)와 웹(`package.json`)을 1.0.0으로 올려 설정
   화면의 "서비스 상태"에 `v1.0.0`이 보인다. Git 태그 `v1.0.0`은 로컬에만 만든다.
5. **릴리스 점검은 자동 검사와 사람이 보는 항목을 나눈다**(`docs/release-checklist.md`). "깨끗한 설치"
   검증은 저장소를 새 폴더로 clone한 뒤(`.env`·`node_modules`·`.venv` 없음) README 2절의 명령만으로 빈
   볼륨에서 일회용 프로젝트 `datacraft-e2e`(포트 3100)를 띄워 확인한다. 사용자의 3000번 스택과 데이터
   볼륨은 쓰지 않는다.

## 결과와 한계

- 사용자는 README 하나로 설치·업데이트·백업·복원·문제 해결을 할 수 있고, 무엇이 없는지도 같은 곳에서 본다.
- `GET /pipeline-runs`는 페이지 이동(`offset`)이 없다. 홈 화면은 최근 몇 건만 보여 주며, 전체 기록은
  파이프라인 화면의 "실행 기록"에 있다.
- 설정 검사는 이름·기본값의 일치만 본다. 값의 의미(예: 메모리 한도가 컨테이너 상한보다 작은지)는 사람이
  정한다.
- 사람이 보는 점검에서 두 가지를 찾아 고쳤다: 파이프라인 노드 카드에 키보드 초점 표시가 없던 것(React Flow
  스타일시트가 노드 외곽선을 지움), 대시보드 타일에서 "표로 보기"를 열면 차트가 눌려 보이지 않던 것. 둘 다
  Playwright 회귀 검사가 있다. 노드는 Tab으로 초점을 옮기고 Enter로 선택한 뒤 Delete로 지운다.

## 검증

- `tests/test_pipeline_runs.py::test_recent_runs_of_every_active_pipeline_newest_first`: 최신순, `limit`,
  실행 문서 일치, 보관·되돌리기에 따른 목록 변화.
- `components/recent-runs.test.tsx`: 빈 목록 문구, 링크·상태·행 수, 오류 표시. `lib/pipeline/runs.test.ts`:
  `runStatusLabel`.
- `tests/test_deployment_config.py`: 수정 전에는 실패했고(전달되지 않는 설정 3개와 `.env.example`의 고정값
  2개) 수정 뒤 통과한다.
- `docs/release-checklist.md`에 v1.0.0 점검 결과를 남긴다.
