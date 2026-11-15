# ADR-014 — 내보내기: 서버가 만든 파일, CSV 수식 방어, 버전·형식별 재사용

- 상태: 채택 (T20)
- 관련: ADR-003 (저장소 분리), ADR-004 (단일 DuckDB 소유자), ADR-006 (외부 접근 차단)

## 배경

T20은 "안전한 다운로드, 원본 데이터 보존, CSV formula injection 방어 정책"과 "UTF-8 CSV/Parquet 결과
검증, 경로 조작 불가"를 요구한다. PRD US-08은 "파일명과 경로 서버 생성"을 요구하고, ARCHITECTURE.md는
`POST /datasets/{id}/versions/{version_id}/export`, `GET /exports/{id}`와
`<storage>/exports/<uuid>.<csv|parquet>`를 적는다. DuckDB는 외부 접근이 꺼져 있어(ADR-006) `COPY ... TO`로
파일을 쓸 수 없다.

## 결정

1. **파일은 API 프로세스가 Polars/PyArrow로 쓴다.** `AnalyticsStore.read_batches`가 읽기 전용
   트랜잭션에서 버전의 표를 원래 행 순서(`__row_index`)로 Arrow 배치씩 읽고(배치 하나는 약 200만 셀,
   1,000–100,000행), 서비스가 배치마다 파일에 덧붙인다. 표 전체를 메모리에 올리지 않는다. DuckDB의 외부
   접근은 계속 꺼져 있다.
2. **경로와 이름은 서버가 정한다.** 쓰는 중에는 `exports/.staging/<uuid>.part`, 완성되면
   `exports/<export_id>.<csv|parquet>`로 옮기고 카탈로그(`export_file`, 마이그레이션 0006)에 상대 경로를
   기록한다. 다운로드할 때는 요청의 ID(UUID 형식 검사)로 행을 찾고, 저장된 경로가 저장소의 `exports`
   폴더 바로 아래인지 다시 확인한다. 요청에서 경로나 파일 이름을 받지 않는다. 내려받을 때 보이는 이름은
   `<데이터셋 이름>_v<버전>.<확장자>`이며, Windows에서 쓸 수 없는 문자·제어 문자·경로 구분자는 `_`로
   바꾸고 장치 이름(CON, NUL 등)에는 `_`를 붙인다. 이 이름은 표시용 메타데이터일 뿐이다.
3. **CSV 형식**: UTF-8, BOM 포함(Excel이 한글을 바로 읽도록), 첫 줄은 열 이름, 쉼표 구분, 필요할 때만
   큰따옴표. 빈 값(null)은 빈 칸, 빈 문자열은 `""`라서 다시 불러와도 구분된다. 날짜 `YYYY-MM-DD`,
   날짜·시간 `YYYY-MM-DD HH:MM:SS[.ffffff]`, 시간 `HH:MM:SS[.ffffff]`, 실수는 다시 읽으면 같은 값이 되는
   가장 짧은 표기. 이 앱의 가져오기로 다시 읽으면 같은 열·같은 값이 된다. 예외: NaN·무한대가 있는 실수
   열과 시간 열은 문자열로 돌아온다(가져오기 규칙에 해당 형식이 없음). 값 그대로가 필요하면 Parquet을
   쓴다.
4. **CSV 수식 주입 방어(항상 켜짐)**: 문자열 열의 값이 `=`, `+`, `-`, `@`, 탭, CR 또는 그 전각 문자
   (`＝ ＋ － ＠`)로 시작하면 앞에 작은따옴표(`'`)를 붙인다. 스프레드시트는 그 셀을 수식이 아닌 글자로
   보여 준다. 숫자·날짜·참/거짓 열은 수식을 담을 수 없으므로 바꾸지 않는다(음수 `-5`는 그대로). 바꾼 셀
   수(`guarded_cells`)를 기록하고 화면에 알린다. 끄는 옵션은 두지 않는다. 원래 글자 그대로가 필요하면
   Parquet을 쓴다. Parquet은 형식이 있는 이진 파일이라 수식으로 실행될 경로가 없으므로 바꾸지 않는다.
5. **원본은 바뀌지 않는다.** 내보내기는 읽기만 한다(읽기 전용 트랜잭션, 항상 롤백). 버전은 불변이므로
   같은 버전·같은 형식·같은 정책 버전(`EXPORT_POLICY_VERSION`)의 파일은 항상 같다. 그래서 이미 있는
   파일을 다시 쓰지 않고 돌려준다(`reused: true`). 파일이 저장소 밖에서 지워졌거나 크기가 다르면 기록을
   지우고 다시 쓴다. SHA-256을 기록한다.
6. **요청 안에서 쓰고, 한도를 둔다.** 시간 `DATACRAFT_EXPORT_TIMEOUT_SECONDS`(기본 120초, 웹 프록시
   300초보다 짧게) — 넘으면 DuckDB 읽기를 인터럽트하고 408. 파일 크기 `DATACRAFT_MAX_EXPORT_BYTES`(기본
   2 GiB) — 넘으면 413. 남은 디스크가 업로드와 같은 예비 공간(`DATACRAFT_MIN_FREE_DISK_BYTES`)보다 적으면
   507. 메모리 한도를 넘으면 413. 어느 경우든 만들던 파일을 지우고 기록을 남기지 않는다. 시작할 때
   `exports/.staging`에 남은 파일을 지운다.
7. **다운로드 응답**: `Content-Disposition: attachment`(UTF-8 이름은 RFC 5987 `filename*`),
   `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. 보관한 데이터셋의 내보내기는 404.
   GET이므로 브라우저 링크로 받을 수 있고, 요청 가드(Host·Origin·Sec-Fetch-Site)는 그대로 적용된다.
8. **SQL Studio 결과 내보내기는 넣지 않는다.** SQL 결과는 최대 1,000행으로 잘린 조회 결과이고, 같은
   요청을 다시 실행해야 파일을 만들 수 있다. 반복해서 내보낼 결과는 파이프라인으로 만들어 데이터셋 버전으로
   남긴 뒤 내보낸다(재현 가능하고 출처가 남는다). 필요해지면 같은 CSV 정책을 쓰는 별도 결정으로 다룬다.

## API

- `POST /datasets/{id}/versions/{version_id}/export` `{format: "csv" | "parquet"}` → 내보내기 기록(200,
  `reused`). 404, 408, 413, 507.
- `GET /exports?dataset_version_id=` → 그 버전의 내보내기 목록(최신순).
- `GET /exports/{id}` → 파일(첨부).

## 결과와 한계

- 내보낸 파일을 지우는 기능은 없다(디스크 회수는 T21의 물리 삭제와 함께 다룬다).
- 내보내기는 취소 버튼이 없고 시간 한도로만 멈춘다.
- CSV에서 작은따옴표가 붙은 셀은 다시 불러오면 작은따옴표가 붙은 글자로 남는다(의도된 정책).

## 검증

- `apps/api/tests/test_exports.py`: CSV 바이트 단위 기대값(BOM, 머리글, 따옴표, 빈 값/빈 문자열, 날짜·시간),
  수식 시작 문자 전부와 전각 문자, 숫자 열 불변, 가져오기로 되돌린 값 비교, Parquet 형식·값 일치, 배치
  나눔과 무관한 결과, 행 순서, 0행 버전, 재사용과 파일 유실 후 재작성, 시간·크기·디스크 한도와 남은
  파일 없음, 다운로드 헤더, 경로 조작(조작된 저장 경로, 잘못된 ID), 보관 데이터셋, 요청 가드, 재시작
  후 유지, 시작 시 임시 파일 정리, 원본 표 불변.
- `apps/api/tests/test_export_rules.py`: 파일 이름 정리(경로 구분자, 장치 이름, 제어 문자, 길이), 수식 판단과
  글자 열만 바꾸는지.
- `apps/api/tests/test_export_store.py`: 배치 읽기의 행 순서와 크기, 읽기 전용, 입력 거부, 느리게 읽는
  쪽도 시간 한도에서 멈추는지.
- `apps/web/components/datasets/export-panel.test.tsx`: 목록과 다운로드 링크, 형식 선택과 만들기, 오류 표시.
- `tests/e2e/specs/exports.spec.ts`: 웹 프록시를 거친 실제 다운로드의 파일 이름과 바이트(BOM, 수식 방어,
  음수 불변), 재사용 안내, Parquet 매직 바이트, 새로고침 후 목록.
