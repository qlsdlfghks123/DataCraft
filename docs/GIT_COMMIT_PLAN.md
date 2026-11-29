# GIT_COMMIT_PLAN.md — DataCraft Studio Git 커밋 계획

## 1. 작업 규칙

- **하나의 완료된 T번호 = 하나의 의미 있는 커밋**을 기본으로 한다.
- 각 작업에서 수용 기준과 테스트가 통과해야 완료 커밋을 남길 수 있다.
- `TASKS.md` 해당 체크박스를 같은 커밋에서 `[x]`로 바꾸고, 변경한 문서를 함께 스테이징한다.
- 사용자 데이터, DB, 업로드 파일, `.env`, 토큰, 로컬 로그, `node_modules`, `.next`, `__pycache__`는 커밋하지 않는다.
- 이미 존재하는 Git 기록은 보존한다. 강제 푸시, 무단 히스토리 변경, `reset --hard` 금지.
- 테스트 불가한 환경이라면 커밋을 억지로 성공 처리하지 말고, 남은 문제를 보고한다.
- 여러 작업을 통째로 하나의 큰 커밋으로 합치지 않는다. 이미 완료한 범위가 한 번에 들어왔다면 논리적 단위로 분리해 실제 테스트를 입증한다.

## 2. 순서별 커밋 표

| Task | Phase | 커밋 메시지(권장) | 사전 검증 |
|---|---|---|---|
| T00 | 0 | `chore: establish project contracts and git hygiene` | 문서 링크, gitignore, diff check |
| T01 | 0 | `feat(web): initialize application shell` | web lint/typecheck/build |
| T02 | 0 | `feat(api): initialize FastAPI service` | pytest API, lint |
| T03 | 0 | `chore(dev): configure local Docker Compose` | compose build, local smoke |
| T04 | 1 | `feat(db): add SQLite catalog and migrations` | migration tests |
| T05 | 1 | `feat(import): implement secure file uploads` | upload abuse tests |
| T06 | 1 | `feat(import): support dataset parsing and schemas` | format fixtures |
| T07 | 1 | `feat(storage): persist immutable DuckDB dataset versions` | recovery/integrity tests |
| T08 | 1 | `feat(web): add dataset browser and previews` | UI/API tests |
| T09 | 1 | `fix(import): harden failure recovery and job states` | restart/failure tests |
| T10 | 2 | `feat(pipeline): implement core Polars nodes` | node golden tests |
| T11 | 2 | `feat(pipeline): persist transformation results` | integration/MVP flow |
| T12 | 3 | `feat(web): add visual pipeline editor` | UI/E2E save/load |
| T13 | 3 | `feat(pipeline): validate typed DAGs` | cyclic/malformed graph tests |
| T14 | 3 | `feat(pipeline): run advanced DAG workflows` | join/recovery tests |
| T15 | 4 | `feat(sql): enforce read-only SQL sandbox` | adversarial SQL corpus |
| T16 | 4 | `feat(web): add SQL Studio` | SQL UI E2E |
| T17 | 4 | `feat(charts): add interactive chart builder` | chart config and UI |
| T18 | 4 | `feat(dashboard): persist dashboard layouts` | dashboard E2E |
| T19 | 5 | `feat(quality): add deterministic data profiling` | statistical fixtures |
| T20 | 5 | `feat(export): support safe CSV and Parquet exports` | roundtrip/formula tests |
| T21 | 5 | `feat(history): add provenance and backup workflow` | backup/restore test |
| T22 | 5 | `test: verify end-to-end security and performance` | full suite/offline run |
| T23 | 5 | `docs: finalize Windows release and operations guide` | clean install/README |
| T24 | v1 이후 | `feat(scripts): open the app from a desktop shortcut` | launcher checks on 3100, real start with Docker Desktop off |
| T25 | 검토 후속 | `fix(data): preserve exact decimal and integer values end to end` | precision fixtures, pytest, web tests |
| T26 | 검토 후속 | `feat(web): protect unsaved edits with drafts and leave confirmation` | component tests, Playwright |
| T27 | 검토 후속 | `fix(web): never draw chart data under a newer configuration` | delayed-response unit tests |
| T28 | 검토 후속 | `fix(jobs): bound and cancel long imports and pipeline reads` | slow/failure injection tests |
| T29 | 검토 후속 | `chore(release): set version 1.0.1` | full suite, release and backup checks, tag checkout install |
| T30 | 개선 | `feat(web): guide new pipelines and separate drafts from errors` | UI tests, Playwright |
| T31 | 개선 | `feat(quality): summarize findings and link to affected rows` | unit/UI tests |
| T32 | 개선 | `feat(pipeline): add conversion nodes and an import preview` | node golden tests, import preview API/UI tests, Playwright |
| T33 | 개선 | `feat(sql): export results, save queries and show storage use` | SQL export security tests, saved query API/UI tests, backup-restore check |
| T34 | AI 도우미 | `docs: allow an optional external AI assistant (ADR-020)` | check-docs, diff check |
| T35 | AI 도우미 | `feat(ai): add the OpenAI relay service` + `feat(compose): run the AI relay behind an opt-in profile` | relay pytest (mock transport), deployment config tests, compose config |
| T36 | AI 도우미 | `feat(assistant): build assistant prompts from the catalog` + `feat(assistant): add assistant endpoints with checked proposals` | pytest, ruff, mypy, API contract |
| T37 | AI 도우미 | `feat(web): add the AI assistant panel to SQL Studio` | web unit tests, lint/typecheck/build |
| T38 | AI 도우미 | `feat(web): apply AI pipeline proposals with undo` | web unit tests, lint/typecheck/build |
| T39 | AI 도우미 | `test(e2e): verify the assistant with a fake OpenAI server` + `chore(release): set version 1.1.0` | release-check (offline + AI profile), full suite, tag `v1.1.0` |
| T40 | 반복 보고 | `feat(pipeline): offer newer source and chart versions` | source version pytest, web unit tests |
| T41 | 반복 보고 | `feat(pipeline): add a node that stacks rows` | node golden tests, graph validation, web unit tests |
| T42 | 반복 보고 | `feat(quality): save expectations and check them in pipelines` | rule pytest, migration test, web unit tests |
| T43 | 반복 보고 | `feat(dashboards): add shared filters and table widgets` | chart data pytest, migration test, web unit tests |
| T44 | 반복 보고 | `feat(dashboards): print dashboards and save chart images` | web unit tests |
| T45 | 반복 보고 | `feat(pipeline): add pivot and window calculation nodes` | node golden tests, web unit tests |
| T46 | 설정 수정 | `fix(web): show sizes as KB/MB/GB instead of KiB/MiB/GiB`, `fix(web): keep absolutely positioned content inside the page column` | web unit tests, e2e layout |
| T47 | 설정 수정 | `feat(settings): reset stored data with a backup first` | storage reset tests, web unit tests |

실제 파일 분포에 따라 `feat`, `fix`, `test`, `chore`, `docs` 등의 접두어를 조정할 수 있지만, 목적과 순서는 유지한다.

## 3. 커밋 전 체크리스트

- [ ] 변경이 현재 Task의 범위를 벗어나지 않는가?
- [ ] 추가/수정 기능에 대응하는 테스트가 있는가?
- [ ] 테스트 출력에 **통과 증거**가 있는가?
- [ ] `git diff --check`가 통과하는가?
- [ ] `git status --short`에 데이터 파일과 비밀값이 없는가?
- [ ] `TASKS.md`의 해당 항목을 실제 완료 기준에 맞게 표시했는가?
- [ ] DB 마이그레이션·API 변경·보안 영향이 문서에 반영되었는가?

## 4. Claude Code가 수행할 기본 명령(예시)

PowerShell:

```powershell
git status --short
git diff --check
# 현재 작업에 맞는 backend tests / frontend checks를 먼저 실행
git add <현재-태스크-파일들> docs/TASKS.md
git diff --cached --check
git diff --cached --stat
git commit -m "feat(web): initialize application shell"
git log -1 --oneline
```

`git add .`는 처음부터 무조건 실행하지 말고, 생성 파일과 `.gitignore`를 확인한 후 제한적으로 사용한다. 파일에 공백이 있으면 PowerShell 경로 인용을 적용한다.

## 5. 마일스톤과 태그

- **M0 (T00–T03):** 환경/헬스/로컬 Docker 실행 완료. 선택 태그: `v0.1.0-foundation`.
- **M1 (T04–T09):** 파일·DB·미리보기 완료. 선택 태그: `v0.2.0-datasets`.
- **M2 (T10–T11):** 핵심 변환 MVP 완료. 태그: `v0.3.0-mvp`.
- **M3 (T12–T14):** 시각적 DAG 완료. 태그: `v0.5.0-pipelines`.
- **M4 (T15–T18):** SQL·차트·대시보드 완료. 태그: `v0.8.0-analytics`.
- **M5 (T19–T23):** 보안·통합·오프라인 검증 완료. 태그: `v1.0.0`.

태그는 해당 게이트의 통합 테스트를 끝낸 후에만 생성한다. 원격 저장소 push는 명시적으로 요청받기 전까지 하지 않는다.

## 6. 실패/중단 시 규칙

- 실패한 테스트를 숨기지 않는다. 코드 변경을 임의로 버리지 않는다.
- 문제가 예상보다 크면 해당 T번호를 `Txx-a`, `Txx-b` 하위 작업으로 상세화하고 추가 커밋을 도입한다.
- 해결 불가능한 외부 장애가 있으면 테스트 미실행 범위와 재개 명령을 기록한다.
- 기존 데이터를 삭제해야 하는 마이그레이션·수정은 작업을 멈추고 사용자의 명시적 승인을 받는다.

## 7. 매 커밋 후 보고 포맷

```text
Completed: Txx - <task title>
Commit: <short hash> <subject>
Changed: <important files and impact>
Tests: <command> => PASS / FAIL / NOT RUN
Security/DB changes: <details or none>
Next: Tyy - <next task>
```
