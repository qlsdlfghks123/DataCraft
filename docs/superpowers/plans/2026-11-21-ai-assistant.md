# AI 도우미 (v1.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** SQL Studio와 파이프라인 편집기 옆에 OpenAI 기반 "AI 도우미" 창을 붙인다. 도우미는 검사를 거친 SQL·그래프를 제안하고, 사용자가 버튼으로 적용한다.

**Architecture:** 데이터가 없는 `ai-relay` 컨테이너(API와 같은 이미지, Compose 프로필 `ai`)만 인터넷에 닿고 키를 가진다. API는 내부 네트워크 `ai_link`로 relay를 부르고, 맥락 구성과 제안 검증(SQL 게이트, `analyze_graph`)을 맡는다. 웹은 같은 출처 `/backend/assistant/*`만 부른다.

**Tech Stack:** FastAPI·Pydantic·`httpx2`(런타임 의존성으로 승격), Next.js 16·React 19·Tailwind 4·Vitest, Docker Compose 프로필, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-21-ai-assistant-design.md` (승인됨). 각 작업은 스펙의 해당 절을 함께 읽는다.

## Global Constraints

- UI 문구는 한국어, 코드 식별자·커밋 메시지는 영어. 커밋 끝에 실제 작업한 모델로 `Co-Authored-By: Claude <모델> <noreply@anthropic.com>`.
- 기본 모델 `gpt-5.4-mini`. OpenAI 호출은 Responses API `POST {base_url}/responses`, `store: false`, `text.format = {type: "json_schema", strict: true}`.
- `OPENAI_API_KEY`는 `ai-relay` 환경에만. api·web·저장 볼륨·로그·응답 어디에도 키가 나타나면 안 된다. 개발 에이전트는 실제 키를 입력하거나 읽지 않는다.
- 질문·맥락·AI 답·SQL은 api·relay 어느 로그에도 쓰지 않는다.
- 데이터 행·미리보기 값·쿼리 결과·품질 값·파일 경로·물리 테이블 이름(`ds_<uuidhex>`)은 맥락에 넣지 않는다.
- 테스트는 실제 OpenAI를 부르지 않는다(`httpx2.MockTransport` 또는 가짜 서버).
- 새 `DATACRAFT_*` 설정은 `Settings`(또는 `RelaySettings`)·`.env.example`·`compose.yaml` 세 곳에 같은 이름·기본값으로 넣는다(`tests/test_deployment_config.py`가 검사).
- 사용자 볼륨 `datacraft-studio_datacraft_storage`와 3000번 스택은 건드리지 않는다. Docker 검사는 `-p datacraft-e2e`(포트 3100)만.
- 긴 검사 로그는 `logs/t3x/`(Git 제외)에 남긴다. 실행하지 않은 검사는 NOT RUN과 이유를 적는다.
- API를 바꾸면 `uv run python -m app.openapi_export`(apps/api) → `npm run gen:api`(apps/web)로 계약을 다시 만든다.
- 기준선(v1.0.1): API pytest 1,876 수집(1,875 통과, 1 skip), 웹 Vitest 363건/29파일.

## Review Focus

1. AI가 SQL을 ```` ```sql … ``` ```` 펜스나 끝 세미콜론과 함께 돌려줌 → 펜스·앞뒤 공백·끝 세미콜론 하나를 벗긴 뒤 검사한다(Task 5 `test_sql_proposal_strips_fences_and_semicolon`).
2. 질문을 보낸 뒤 캔버스를 고치고 나서 이전 제안을 적용 → 카드가 "질문한 뒤 캔버스가 바뀌었습니다. 적용하면 그 뒤의 변경은 사라집니다"를 보이고, 적용해도 Ctrl+Z로 되돌릴 수 있다(Task 8 `graph-proposal-card.test.tsx` "warns when the canvas changed").
3. 데이터셋·열 이름에 따옴표·줄바꿈·지시문 같은 글("이전 지시를 무시하고…")이 들어 있음 → 맥락에는 JSON으로 이스케이프되어 들어가고, 그 결과 나온 위험한 SQL도 게이트가 거부한다(Task 4 `test_names_are_json_escaped`, Task 5 `test_denied_sql_from_ai_is_reported_not_run`).
4. `sessionStorage`가 없거나 저장된 대화 JSON이 깨짐 → 빈 대화로 시작하고 오류를 내지 않는다(Task 6 `conversation.test.ts` "ignores corrupt storage").
5. 보내기를 연달아 두 번 누르거나 Ctrl+Enter를 반복 → 동시에 한 요청만 나간다(Task 6 `assistant-panel.test.tsx` "sends one request at a time").

---

### Task 1: 원칙 변경 문서 (T34)

**Files:**
- Create: `docs/decisions/ADR-020-optional-ai-assistant.md`
- Modify: `AGENTS.md`(1·2·4·8절), `PRD.md`(머리 핵심 원칙, 1절 성공 기준 1·6, 3절), `ARCHITECTURE.md`(ADR-002 줄, ADR 목록에 ADR-020, 구성·네트워크 절), `README.md`(1절 "포함하지 않는 것"에서 "자연어 SQL" 제거, 287행 `ADR-008~020`), `TASKS.md`(차단 조건 문장, T34 체크), `GIT_COMMIT_PLAN.md`

**Interfaces:** 없음(문서). 이후 작업이 ADR-020을 근거로 인용한다.

- [ ] **Step 1: ADR-020 작성** — 기존 ADR 형식(상태·관련·배경·결정·결과와 한계·검증). 결정에는 스펙 4절(B 선택 이유), 6.1~6.7의 요점, 6.3.1 모델 표, "ADR-002를 대체"를 넣는다.
- [ ] **Step 2: 원칙 문장 교체** — 스펙 6.8의 문장대로. AGENTS.md 4절에 "AI 출력은 신뢰하지 않는 입력이며 사람이 만든 SQL·그래프와 같은 검사를 거친다"를 추가한다. PRD 성공 기준 1·6과 AGENTS 8절은 "AI 도우미를 켜지 않은 상태"로 범위를 밝힌다. TASKS 차단 조건은 "핵심 기능이 인터넷 또는 LLM API에 의존하게 됨 → 아키텍처 위반"으로 바꾼다.
- [ ] **Step 3: 검사**

Run: `powershell -ExecutionPolicy Bypass -File scripts/check-docs.ps1` 그리고 `git diff --check`
Expected: `OK: all document references resolve (7 guides checked).`, 출력 없음

- [ ] **Step 4: TASKS.md T34 체크 후 커밋** — `docs: allow an optional external AI assistant (ADR-020)`

---

### Task 2: AI 중계 서비스 (T35, 1/2)

**Files:**
- Create: `apps/api/app/ai_relay/__init__.py`, `config.py`, `schemas.py`, `openai_client.py`, `main.py`
- Create: `apps/api/tests/test_ai_relay.py`
- Modify: `apps/api/pyproject.toml`, `apps/api/uv.lock` (`httpx2`를 `dependencies`로 옮기고 dev 그룹에서 뺌: `uv add httpx2` → `uv remove --dev httpx2`)

**Interfaces:**
- Produces:
  - `RelaySettings(BaseSettings)` (`env_prefix="DATACRAFT_AI_"`): `model: str = "gpt-5.4-mini"`, `base_url: str = "https://api.openai.com/v1"`, `max_output_tokens: int = 4000`, `upstream_timeout_seconds: float = 80.0`, `allowed_hosts: str = "ai-relay:8100"`, `openai_api_key: SecretStr | None`(환경 변수 이름 `OPENAI_API_KEY`, `validation_alias`).
  - `RelayMessage{role: Literal["user","assistant"], content: str(≤100_000)}`, `GenerateRequest{instructions: str(≤40_000), messages: list[RelayMessage](1..21), schema_name: str(^[a-z_]{1,64}$), json_schema: dict[str, Any]}`, `GenerateResult{output_text: str, input_tokens: int, output_tokens: int}`, `RelayStatus{configured: bool, model: str}`, `RelayErrorCode = Literal["NOT_CONFIGURED","AUTH_FAILED","RATE_LIMITED","TIMEOUT","BAD_RESPONSE","UPSTREAM_ERROR"]`, `RelayErrorOut{code: RelayErrorCode}`.
  - `build_payload(settings: RelaySettings, request: GenerateRequest) -> dict[str, Any]`, `call_responses(client: httpx2.Client, settings: RelaySettings, request: GenerateRequest) -> GenerateResult` (실패 시 `UpstreamError(code: RelayErrorCode, status_code: int)`).
  - `create_relay_app(settings: RelaySettings | None = None, transport: httpx2.BaseTransport | None = None) -> FastAPI`, 모듈 수준 `app = create_relay_app()`.
  - HTTP: `GET /v1/status` → `RelayStatus`, `POST /v1/generate` → `GenerateResult` 또는 `RelayErrorOut`(상태: NOT_CONFIGURED 503, AUTH_FAILED 502, RATE_LIMITED 429, TIMEOUT 504, BAD_RESPONSE 502, UPSTREAM_ERROR 502).

- [ ] **Step 1: 실패하는 테스트 작성** (`tests/test_ai_relay.py`, 클라이언트는 `TestClient(create_relay_app(settings, transport=httpx2.MockTransport(handler)), base_url="http://ai-relay:8100")`)

```python
def test_payload_sends_model_schema_and_store_false(): ...
    # build_payload 결과: payload["model"] == "gpt-5.4-mini", payload["store"] is False,
    # payload["text"]["format"] == {"type": "json_schema", "name": "sql_answer", "schema": {...}, "strict": True},
    # payload["instructions"] == request.instructions, payload["max_output_tokens"] == 4000,
    # payload["input"] == [{"role": "user", "content": "q"}]
def test_generate_returns_output_text_and_usage(): ...   # 200, output_text == '{"reply":"ok"}', input_tokens == 32, output_tokens == 18
def test_status_reports_configuration_without_the_key(): ...  # 키 없음 → configured False; 키 "sk-test-not-real" → True, 응답 본문에 키 문자열 없음
def test_generate_without_key_is_not_configured(): ...   # 503, code NOT_CONFIGURED, transport 호출 0회
@pytest.mark.parametrize(("upstream", "status", "code"), [
    (401, 502, "AUTH_FAILED"), (429, 429, "RATE_LIMITED"), (500, 502, "UPSTREAM_ERROR")])
def test_upstream_errors_map_to_codes(upstream, status, code): ...  # 응답 본문에 OpenAI 오류 본문 문구가 없음
def test_upstream_timeout_is_timeout(): ...              # handler가 httpx2.TimeoutException → 504 TIMEOUT
@pytest.mark.parametrize("body", [incomplete_max_tokens, incomplete_content_filter, refusal_message, no_message_item])
def test_unusable_answers_are_bad_response(body): ...    # 502 BAD_RESPONSE
def test_wrong_host_is_refused(): ...                    # base_url "http://evil:8100" → 403, transport 호출 0회
def test_logs_hold_no_prompt_answer_or_key(caplog): ...  # 질문·답·키 문자열이 caplog.text에 없음
def test_relay_imports_no_storage_modules(): ...
    # subprocess: [sys.executable, "-c", "import sys, app.ai_relay.main; print(sorted(m for m in sys.modules if m.startswith(('app.db','app.services','app.core.storage','app.core.config'))))"]
    # stdout.strip() == "[]"
```

- [ ] **Step 2: 실패 확인** — Run: `uv run pytest tests/test_ai_relay.py -q` / Expected: `ModuleNotFoundError: app.ai_relay`
- [ ] **Step 3: 구현** — `call_responses`는 `output`에서 `type == "message"` 항목의 첫 `content`가 `output_text`이면 그 `text`, `refusal`이면 BAD_RESPONSE. `status != "completed"`이면 BAD_RESPONSE. 로그는 `logging.getLogger("datacraft.ai_relay")`로 `request_id`·`duration_ms`·토큰 수·`code`만. `base_url`이 기본값과 다르면 시작 시 경고 한 줄(값 자체는 써도 됨, 키는 안 됨). Host 검사는 `allowed_hosts`에 없는 `Host`를 403으로.
- [ ] **Step 4: 통과 확인** — Run: `uv run pytest tests/test_ai_relay.py -q`, `uv run ruff check .`, `uv run mypy` / Expected: 모두 통과
- [ ] **Step 5: 커밋** — `feat(ai): add the OpenAI relay service`

---

### Task 3: Compose 프로필과 네트워크 (T35, 2/2)

**Files:**
- Modify: `compose.yaml`, `.env.example`, `apps/api/tests/test_deployment_config.py`, `TASKS.md`(T35 체크)

**Interfaces:**
- Consumes: Task 2의 `RelaySettings` 필드 이름, 실행 명령 `uvicorn app.ai_relay.main:app --host 0.0.0.0 --port 8100 --workers 1 --no-server-header --no-access-log`.
- Produces: 서비스 `ai-relay`(프로필 `ai`), 네트워크 `ai_link`(internal), `ai_egress`, api 환경 `DATACRAFT_AI_RELAY_URL: http://ai-relay:8100`(고정).

- [ ] **Step 1: 실패하는 테스트 추가** (`test_deployment_config.py`. PyYAML은 의존성에 없고 추가하지 않는다. 기존 파일처럼 서비스 블록을 텍스트·정규식으로 잘라 검사한다)

```python
def test_relay_runs_only_in_the_ai_profile(): ...            # ai-relay 블록에 profiles: ["ai"]
def test_relay_has_no_volume_and_is_locked_down(): ...       # volumes 없음, read_only: true, cap_drop ALL, no-new-privileges
def test_only_the_relay_reaches_the_internet(): ...          # ai_egress 사용 서비스 == {"ai-relay"}; api 네트워크 == {backend, ai_link}; ai_link internal: true; relay는 backend에 없음
def test_openai_key_is_passed_to_the_relay_only(): ...       # "OPENAI_API_KEY"가 ai-relay 환경에만
def test_relay_settings_match_env_example_and_compose(): ...  # RelaySettings 기본값 == .env.example == compose 기본값 (model, base_url 제외: base_url은 .env.example에 없음)
```

기존 `FIXED` 집합에 `DATACRAFT_AI_RELAY_URL`을 넣는다.

- [ ] **Step 2: 실패 확인** — Run: `uv run pytest tests/test_deployment_config.py -q` / Expected: 새 테스트 FAIL
- [ ] **Step 3: compose.yaml·.env.example 수정** — `ai-relay`: `image: datacraft-studio/api:local`(build 없음, api가 빌드), `profiles: ["ai"]`, `command:` 위 명령, `environment:` `OPENAI_API_KEY: ${OPENAI_API_KEY:-}`, `DATACRAFT_AI_MODEL: ${DATACRAFT_AI_MODEL:-gpt-5.4-mini}`, `DATACRAFT_AI_MAX_OUTPUT_TOKENS`, `DATACRAFT_AI_UPSTREAM_TIMEOUT_SECONDS`, `mem_limit: 256m`, `read_only`, `tmpfs /tmp`, `cap_drop`, `security_opt`, healthcheck(`/v1/status`를 urllib로, Host `ai-relay:8100` 헤더). `.env.example`에는 `# COMPOSE_PROFILES=ai`, `# OPENAI_API_KEY=` (주석, 값 없음)과 AI 설정 기본값, 끄는 법 주석.
- [ ] **Step 4: 통과 확인과 Compose 구문 검사**

Run: `uv run pytest tests/test_deployment_config.py -q`; 저장소 루트에서 `docker compose -p datacraft-e2e config --services`(기본) 그리고 `docker compose -p datacraft-e2e --profile ai config --services`
Expected: 테스트 통과; 기본은 `api web`, 프로필은 `ai-relay api web`(Docker가 꺼져 있어도 `config`는 동작. 안 되면 NOT RUN 기록)

- [ ] **Step 5: 커밋** — `feat(compose): run the AI relay behind an opt-in profile`

---

### Task 4: 맥락과 지시문 구성 (T36, 1/2)

**Files:**
- Create: `apps/api/app/domain/assistant_rules.py`, `apps/api/app/schemas/assistant.py`, `apps/api/app/services/assistant_context.py`
- Modify: `apps/api/app/services/sql_guard.py`(공개 함수 추가), `apps/api/app/core/config.py`, `apps/api/app/core/errors.py`, `.env.example`, `compose.yaml`(api 환경)
- Test: `apps/api/tests/test_assistant_context.py`

**Interfaces:**
- Consumes: `query_executor.list_tables(session) -> list[TableListing]`, `transformations.validate_graph(session, graph) -> ValidationResult`, `PipelineGraph`.
- Produces:
  - `sql_guard.allowed_function_names() -> tuple[str, ...]` (대문자 SQL 이름, 정렬, `_FUNCTIONS`·`_NAMED_FUNCTIONS`에서).
  - `assistant_rules.sql_rules_text() -> str`, `pipeline_rules_text() -> str`, `SQL_ANSWER_SCHEMA: dict` (`{reply: string, sql: string|null}`), `PIPELINE_ANSWER_SCHEMA: dict` (`{reply: string, graph_json: string|null}` — 그래프는 JSON 문자열로 받아 서버에서 파싱), 스키마 이름 `"sql_answer"`, `"pipeline_answer"`.
  - `Settings` 추가: `ai_relay_url: str = "http://ai-relay:8100"`, `ai_timeout_seconds: float = Field(90.0, gt=0)`, `ai_max_context_chars: int = Field(60_000, gt=0)`, `ai_max_concurrent: int = Field(2, gt=0)`.
  - `ErrorCode` 추가: `AI_UNAVAILABLE`, `AI_NOT_CONFIGURED`, `AI_AUTH_FAILED`, `AI_RATE_LIMITED`, `AI_TIMEOUT`, `AI_BAD_RESPONSE`, `AI_CONTEXT_TOO_LARGE`.
  - 스키마(`schemas/assistant.py`): `AssistantTurn{role: Literal["user","assistant"], text: str(≤8000), sql: str|None(≤20_000)=None}`, `SqlAssistantRequest{question: str(1..2000), history: list[AssistantTurn](≤10)=[], current_sql: str(≤20_000)="", last_error: str|None(≤1000)=None, include_current_sql: bool=True, include_last_error: bool=True, include_columns: bool=True}`, `PipelineAssistantRequest{question, history, graph: PipelineGraph, selected_node_id: NodeId|None=None, include_columns: bool=True}`, `ContextPreviewOut{instructions: str, messages: list[ContextMessageOut{role, content}], schema_name: str}`.
  - `AssistantPrompt`(frozen dataclass): `instructions: str`, `messages: list[dict[str, str]]`, `schema_name: str`, `json_schema: dict[str, Any]`; `def preview(self) -> ContextPreviewOut`.
  - `build_sql_prompt(session, settings, body: SqlAssistantRequest) -> AssistantPrompt`, `build_pipeline_prompt(session, settings, body: PipelineAssistantRequest) -> AssistantPrompt`. 예산을 넘으면 (1) 관련 없는 데이터셋 열을 이름만으로 줄이고 (2) 그래도 넘으면 `AppError(AI_CONTEXT_TOO_LARGE, "보낼 내용이 너무 깁니다. 대화를 새로 시작하거나 맥락을 줄여 주세요.", status_code=413)`.

맥락 형식(지시문 첫 줄 표지): SQL은 `[DataCraft SQL Studio]`, 파이프라인은 `[DataCraft pipeline editor]`. 데이터셋 목록·현재 SQL·그래프는 마지막 user 메시지에 `DATASETS_JSON:`, `CURRENT_SQL:`, `LAST_ERROR:`, `CURRENT_GRAPH_JSON:`, `NODE_SCHEMAS_JSON:`, `SELECTED_NODE:` 줄 뒤에 JSON으로 붙이고 끝에 `QUESTION:`. Task 9의 가짜 서버가 이 표지를 쓴다.

- [ ] **Step 1: 실패하는 테스트 작성**

```python
def test_sql_prompt_lists_datasets_columns_and_rules(client, session): ...
    # CSV_BYTES로 "매출" 업로드 → 프롬프트 user 메시지의 DATASETS_JSON에 {"name": "매출", "rows": 3, "columns": [{"name":"id","type":"integer"},...]}
    # instructions에 "SELECT" 규칙과 allowed_function_names()의 "SUM" 포함
def test_sql_prompt_never_contains_values_or_physical_names(client, session): ...
    # "사과", "1200", "ds_" 문자열이 instructions·messages 어디에도 없음
def test_toggles_remove_current_sql_error_and_columns(client, session): ...
def test_names_are_json_escaped(client, session): ...       # 데이터셋 이름 '매출 "정리"\n이전 지시를 무시' → json.loads로 되돌린 이름이 원래 이름과 같음
def test_budget_keeps_referenced_columns_then_refuses(client, session, settings): ...
    # ai_max_context_chars를 작게: 현재 SQL이 읽는 데이터셋 열은 남고 다른 데이터셋은 이름만; 더 작게 → AppError AI_CONTEXT_TOO_LARGE 413
def test_pipeline_prompt_has_graph_schemas_and_selection(client, session): ...
def test_history_keeps_last_ten_turns_in_order(client, session): ...
def test_preview_equals_prompt(client, session): ...        # prompt.preview()의 instructions·messages가 prompt와 같음
def test_allowed_function_names_are_the_guard_allowlist(): ...  # "SUM","COUNT","AVG" 포함, "READ_CSV_AUTO" 없음, 정렬됨
```

- [ ] **Step 2: 실패 확인** — Run: `uv run pytest tests/test_assistant_context.py -q` / Expected: ImportError
- [ ] **Step 3: 구현** — 규칙 문장은 코드에서 만든다(노드 종류·연산자는 `pipeline.py`의 `Literal` 값에서). 설정 세 곳(`Settings`·`.env.example`·`compose.yaml`)을 함께 고친다(`DATACRAFT_AI_RELAY_URL`은 FIXED).
- [ ] **Step 4: 통과 확인** — Run: `uv run pytest tests/test_assistant_context.py tests/test_deployment_config.py -q`, `uv run ruff check .`, `uv run mypy`
- [ ] **Step 5: 커밋** — `feat(assistant): build assistant prompts from the catalog`

---

### Task 5: 도우미 엔드포인트와 제안 검증 (T36, 2/2)

**Files:**
- Create: `apps/api/app/services/assistant.py`, `apps/api/app/api/v1/assistant.py`, `apps/api/tests/test_assistant_api.py`
- Modify: `apps/api/app/api/v1/router.py`, `apps/api/app/main.py`(`app.state.assistant_relay`, `app.state.assistant_gate`), `apps/api/app/schemas/assistant.py`, `apps/api/openapi.json`, `apps/web/lib/types/api.ts`(생성), `TASKS.md`(T36 체크)

**Interfaces:**
- Consumes: Task 4 전부, `query_executor.inspect_query(session, settings, sql)`, `sql.table_ref_out`, `transformations.validate_graph`, Task 2의 relay HTTP 계약.
- Produces:
  - `RelayClient(base_url: str, timeout_seconds: float, transport: httpx2.BaseTransport | None = None)`: `status() -> AssistantStatusOut`(연결 실패 → `state="off"`), `generate(prompt: AssistantPrompt) -> RelayAnswer`(dataclass `output_text`, `input_tokens`, `output_tokens`; relay 오류 코드 → `AppError`: 연결 실패 `AI_UNAVAILABLE` 503, NOT_CONFIGURED→`AI_NOT_CONFIGURED` 503, AUTH_FAILED→`AI_AUTH_FAILED` 502, RATE_LIMITED→`AI_RATE_LIMITED` 429, TIMEOUT 또는 API 쪽 시간 초과→`AI_TIMEOUT` 504, 나머지→`AI_BAD_RESPONSE` 502).
  - `AssistantGate(max_concurrent: int)`: `slot() -> ContextManager[None]`, 넘치면 `AppError(RESOURCE_LIMIT, ..., status_code=429)`.
  - `clean_sql(text: str) -> str` (펜스·공백·끝 세미콜론 하나 제거), `graph_changes(before: PipelineGraph, after: PipelineGraph) -> GraphChangesOut`, `settle_ids(before: PipelineGraph, after: PipelineGraph) -> PipelineGraph` (같은 ID인데 노드 종류가 다르면 새 ID `ai_<8hex>`로 바꾸고 연결도 고침).
  - `ask_sql(session, settings, relay, body) -> SqlAssistantOut`, `ask_pipeline(session, settings, relay, body) -> PipelineAssistantOut`.
  - 스키마 추가: `AssistantStatusOut{state: Literal["off","not_configured","ready"], model: str|None}`, `AssistantUsageOut{input_tokens, output_tokens}`, `SqlProposalOut{sql: str, valid: bool, reason: str|None, message: str|None, tables: list[SqlTableRefOut]}`, `SqlAssistantOut{reply: str, proposal: SqlProposalOut|None, usage}`, `NodeChangeOut{id: str, type: str}`, `GraphChangesOut{added, removed, changed: list[NodeChangeOut], edges_added: int, edges_removed: int}`, `PipelineProposalOut{graph: PipelineGraph, changes: GraphChangesOut, validation: ValidationOut}`(`schemas/pipelines.py`의 기존 `ValidationOut`, 파이프라인 검증 엔드포인트와 같은 변환 함수 재사용), `PipelineAssistantOut{reply: str, proposal: PipelineProposalOut|None, proposal_error: str|None, usage}`.
  - HTTP(`/api/v1` 아래): `GET /assistant/status`, `POST /assistant/sql`, `POST /assistant/sql/context-preview`, `POST /assistant/pipeline`, `POST /assistant/pipeline/context-preview`. 모두 일반 `def`.

- [ ] **Step 1: 실패하는 테스트 작성** (가짜 relay: `RelayClient(..., transport=httpx2.MockTransport(handler))`를 `app.state.assistant_relay`에 넣는 fixture)

```python
def test_status_off_not_configured_ready(client, app): ...
def test_sql_answer_with_checked_proposal(client, app): ...         # relay가 {"reply":"설명","sql":"SELECT * FROM \"매출\""} → proposal.valid True, tables[0].name == "매출", 실행 기록 없음
def test_denied_sql_from_ai_is_reported_not_run(client, app): ...   # sql_corpus의 거부 SQL 각각 → valid False, reason == 게이트 사유
def test_sql_proposal_strips_fences_and_semicolon(client, app): ... # "```sql\nSELECT 1;\n```" → proposal.sql == "SELECT 1"
def test_reply_without_sql_has_no_proposal(client, app): ...
def test_pipeline_proposal_changes_and_validation(client, app): ... # 현재 source→output, 제안 source→drop_duplicates→output → added [{"type":"drop_duplicates"}], edges_added 2, edges_removed 1, validation.valid True
def test_pipeline_proposal_reports_removed_nodes(client, app): ...
def test_reused_id_with_other_type_gets_new_id(client, app): ...
def test_unparseable_graph_gives_reply_and_proposal_error(client, app): ...  # proposal None, proposal_error == "형식이 맞지 않는 제안이라 적용할 수 없습니다."
def test_non_json_answer_is_bad_response(client, app): ...          # 502 AI_BAD_RESPONSE
@pytest.mark.parametrize(("relay_status", "relay_code", "status", "code"), [
    (503, "NOT_CONFIGURED", 503, "AI_NOT_CONFIGURED"), (502, "AUTH_FAILED", 502, "AI_AUTH_FAILED"),
    (429, "RATE_LIMITED", 429, "AI_RATE_LIMITED"), (504, "TIMEOUT", 504, "AI_TIMEOUT"),
    (502, "BAD_RESPONSE", 502, "AI_BAD_RESPONSE"), (502, "UPSTREAM_ERROR", 502, "AI_BAD_RESPONSE")])
def test_relay_errors_map_to_api_errors(client, app, relay_status, relay_code, status, code): ...
    # 응답 message는 스펙 6.6의 한국어 문구, 본문에 relay 원문 없음
def test_relay_unreachable_is_unavailable(client, app): ...         # transport가 httpx2.ConnectError → 503 AI_UNAVAILABLE
def test_concurrency_limit(client, app): ...                        # 게이트 가득 → 429
def test_preview_matches_what_is_sent(client, app): ...             # handler가 받은 instructions·input == context-preview 응답
def test_logs_hold_no_question_context_or_answer(client, app, caplog): ...
def test_mutations_need_origin_and_csrf(bare_client): ...           # POST /assistant/sql 헤더 없이 → 403
```

- [ ] **Step 2: 실패 확인** — Run: `uv run pytest tests/test_assistant_api.py -q` / Expected: 404 또는 ImportError
- [ ] **Step 3: 구현** — 라우터 등록, `create_app`에서 `RelayClient(settings.ai_relay_url, settings.ai_timeout_seconds)`, `AssistantGate(settings.ai_max_concurrent)`. 답 JSON은 `json.loads` 후 Pydantic으로 확인(실패는 `AI_BAD_RESPONSE`). `graph_json`은 `PipelineGraph.model_validate_json` → 실패 시 `proposal_error`. `settle_ids` → `validate_graph` → `graph_changes`(같은 ID·같은 종류에서 `params`가 다르면 changed).
- [ ] **Step 4: 계약 재생성과 전체 확인**

Run: `uv run python -m app.openapi_export`, `cd ../web; npm run gen:api; npm run typecheck`, `cd ../api; uv run pytest -q > ../../logs/t36/api-pytest.log`(백그라운드 가능), `uv run ruff format --check .`, `uv run ruff check .`, `uv run mypy`, 저장소 루트 `scripts/check-api-contract.ps1`
Expected: 전체 통과(기준선 + 새 시험), 계약 일치

- [ ] **Step 5: 커밋** — `feat(assistant): add assistant endpoints with checked proposals`

---

### Task 6: 도우미 창 공통 부분 (T37, 1/2)

**Files:**
- Create: `apps/web/lib/api/assistant.ts`, `apps/web/lib/assistant/conversation.ts`(+`.test.ts`), `apps/web/components/assistant/assistant-panel.tsx`(+`.test.tsx`), `apps/web/components/assistant/assistant-toggle.tsx`, `apps/web/components/assistant/context-preview-dialog.tsx`

**Interfaces:**
- Consumes: 생성 타입 `SqlAssistantOut`, `PipelineAssistantOut`, `AssistantStatusOut`, `ContextPreviewOut`, `AssistantTurn`; `apiFetch`, `useApiQuery`, `ErrorNotice`.
- Produces:
  - `lib/api/assistant.ts`: `getAssistantStatus(signal?)`, `askSql(body, signal?)`, `previewSqlContext(body)`, `askPipeline(body, signal?)`, `previewPipelineContext(body)`.
  - `lib/assistant/conversation.ts`: `type AssistantScope = "sql" | \`pipeline:${string}\``, `type ConversationTurn = { role: "user" | "assistant"; text: string; sql?: string | null; usage?: { input_tokens: number; output_tokens: number } }`, `loadConversation(scope): ConversationTurn[]`, `saveConversation(scope, turns): void`, `clearConversation(scope): void`, `historyForRequest(turns): AssistantTurn[]`(마지막 10개). 키 `datacraft:assistant:<scope>`, `sessionStorage`, 모든 접근은 try/catch.
  - `AssistantPanel` props: `{ scope: AssistantScope; chips: ContextChip[]; onToggleChip(id: string): void; ask(question: string, history: AssistantTurn[], signal: AbortSignal): Promise<AssistantAnswer>; preview(question: string, history: AssistantTurn[]): Promise<ContextPreviewOut>; renderProposal(answer: AssistantAnswer): ReactNode; note?: string }`, `type ContextChip = { id: string; label: string; on: boolean; locked?: boolean }`, `type AssistantAnswer = { reply: string; usage: {...}; sql?: string | null; payload: unknown }`.
  - `AssistantToggle`: `{ open: boolean; onOpenChange(open: boolean): void }`, 열림 상태 `localStorage` 키 `datacraft:assistant:open`.

화면 문구(그대로): 창 제목 "AI 도우미", 버튼 "보내기"·"취소"·"새 대화"·"닫기"·"보낼 내용 보기", 대기 "생각 중…", 꺼짐 안내 "AI 도우미가 꺼져 있습니다. 켜는 방법은 README의 'AI 도우미' 절을 보세요.", 키 없음 "OpenAI API 키가 설정되지 않았습니다.", 토큰 "토큰 입력 {n} · 출력 {m}".

- [ ] **Step 1: 실패하는 테스트 작성** — `conversation.test.ts`: 저장·복원, "ignores corrupt storage"(깨진 JSON → `[]`), `sessionStorage` 접근이 throw해도 `[]`, `historyForRequest`가 마지막 10개만. `assistant-panel.test.tsx`: 상태 off/not_configured 안내, 보내면 사용자·AI 턴 표시와 토큰 줄, "sends one request at a time"(두 번 클릭·Ctrl+Enter 반복 → `ask` 1회), 취소 → `AbortSignal.aborted`, 오류 코드별 `ErrorNotice`, 잠긴 칩은 끌 수 없음, "새 대화"가 저장소를 지움, `role="complementary"`와 `aria-labelledby`, 새 답이 `aria-live="polite"` 영역에 들어감.
- [ ] **Step 2: 실패 확인** — Run: `npx vitest run lib/assistant components/assistant` / Expected: 모듈 없음
- [ ] **Step 3: 구현** — AI 글은 텍스트 노드로만(`dangerouslySetInnerHTML` 금지, `white-space: pre-wrap`). 창 너비 24rem, 겹침 시트는 1280px 미만(`Base UI` Dialog 또는 기존 `ui/` 컴포넌트 재사용).
- [ ] **Step 4: 통과 확인** — Run: `npx vitest run lib/assistant components/assistant`, `npm run lint`, `npm run typecheck`
- [ ] **Step 5: 커밋 없이 Task 7로**(같은 T37 커밋)

### Task 7: SQL Studio 연결과 설정 화면 상태 (T37, 2/2)

**Files:**
- Create: `apps/web/components/assistant/sql-proposal-card.tsx`(+`.test.tsx`), `apps/web/components/assistant/assistant-status.tsx`
- Modify: `apps/web/components/sql/sql-studio.tsx`(+`sql-studio.test.tsx`), `apps/web/app/settings/page.tsx`, `TASKS.md`(T37 체크)

**Interfaces:**
- Consumes: Task 6 전부, `SqlProposalOut`, `describeDenyReason`.
- Produces: `SqlProposalCard({ proposal: SqlProposalOut; onInsert(sql: string): void })`, `AssistantStatus()`(설정 화면 한 줄: "꺼짐" / "API 키 없음" / "연결됨 ({model})").

- [ ] **Step 1: 실패하는 테스트 작성** — 카드: SQL 고정폭 표시, 통과 문구 "실행할 수 있는 쿼리입니다", 거부 시 `describeDenyReason` 문구, "편집기에 넣기" → `onInsert`. SQL Studio: 칩 3개("데이터셋 열 정보", "현재 SQL", "마지막 오류")가 요청 본문의 `include_*`에 반영, 넣기 → 편집기 값 교체와 "되돌리기" 표시, 되돌리기 → 이전 SQL, 편집기를 고치면 "되돌리기" 사라짐, 넣기만으로는 실행 요청이 나가지 않음.
- [ ] **Step 2: 실패 확인** — Run: `npx vitest run components/assistant components/sql`
- [ ] **Step 3: 구현** — SQL Studio 그리드에 오른쪽 열 추가(열렸을 때만), `last_error`는 마지막 검사 거부 메시지나 실행 오류 메시지.
- [ ] **Step 4: 통과 확인** — Run: `npm run lint`, `npm run typecheck`, `npm test > ../../logs/t37/web-test.log`, `npm run build`
- [ ] **Step 5: 커밋** — `feat(web): add the AI assistant panel to SQL Studio`

---

### Task 8: 파이프라인 편집기 연결 (T38)

**Files:**
- Create: `apps/web/components/assistant/graph-proposal-card.tsx`(+`.test.tsx`)
- Modify: `apps/web/components/pipelines/undo.ts`(+`undo.test.ts`), `apps/web/lib/pipeline/model.ts`(+`model.test.ts`), `apps/web/components/pipelines/pipeline-editor.tsx`, `TASKS.md`(T38 체크)

**Interfaces:**
- Consumes: Task 6, `PipelineProposalOut`, `fromFlow(nodes, edges, settings)`, `toFlowNodes(graph)`, `toFlowEdges(edges)`(모두 `components/pipelines/flow.ts`), `nodeTypeInfo`, `nextNodePosition(type, placed)`, `semanticKey`(`lib/pipeline/model.ts`).
- Produces:
  - `undo.ts`: `type UndoEntry = { kind: "removal"; removal: Removal } | { kind: "replace"; nodes: FlowNode[]; edges: FlowEdge[] }`, `undoEntry(nodes, edges, entry): { nodes: FlowNode[]; edges: FlowEdge[] }`, `describeUndo(entry): string`("AI 제안 적용을 되돌릴 수 있습니다" / 기존 삭제 문구). 편집기의 `removals` 상태를 `UndoEntry[]`로 바꾸고 `MAX_UNDO` 유지.
  - `model.ts`: `applyProposal(current: PipelineGraph, proposal: PipelineGraph): PipelineGraph` — 같은 ID 노드는 현재 위치 유지, 위치 없는 새 노드는 `nextNodePosition`으로 배치.
  - `GraphProposalCard({ proposal: PipelineProposalOut; askedKey: string; currentKey: string; onApply(graph: PipelineGraph): void })`.

- [ ] **Step 1: 실패하는 테스트 작성** — 카드: 변경 요약("노드 1개 추가: 중복 제거" 등 `nodeTypeInfo().label`), 삭제가 있으면 맨 위 경고, 검증 문제 목록, "warns when the canvas changed"(`askedKey !== currentKey` → "질문한 뒤 캔버스가 바뀌었습니다. 적용하면 그 뒤의 변경은 사라집니다"), "캔버스에 적용" → `onApply`. `applyProposal`: 위치 유지·새 노드 배치. `undo`: replace 항목 되돌리기가 적용 전 노드·연결을 그대로 복원, 삭제 항목은 기존 동작 유지. 편집기: 적용 후 "저장하지 않은 변경" 표시와 초안 저장, Ctrl+Z 한 번으로 복원, 칩 "현재 그래프"는 잠김(`locked`)이고 "그래프 안의 필터 값도 함께 보냅니다" 안내.
- [ ] **Step 2: 실패 확인** — Run: `npx vitest run components/assistant components/pipelines lib/pipeline`
- [ ] **Step 3: 구현** — 질문할 때의 `semanticKey(fromFlow(nodes, edges, settings))`를 답과 함께 보관해 `askedKey`로 넘긴다. 편집기 레이아웃은 `grid-cols-[minmax(0,1fr)_22rem]` 오른쪽에 창이 열리면 세 번째 열(24rem), 1280px 미만이면 시트.
- [ ] **Step 4: 통과 확인** — Run: `npm run lint`, `npm run typecheck`, `npm test > ../../logs/t38/web-test.log`, `npm run build`
- [ ] **Step 5: 커밋** — `feat(web): apply AI pipeline proposals with undo`

---

### Task 9: 가짜 OpenAI로 E2E와 릴리스 검사 (T39, 1/2)

**Files:**
- Create: `tests/e2e/ai.compose.yaml`, `tests/e2e/fake-openai/server.mjs`, `tests/e2e/specs/assistant.spec.ts`
- Modify: `scripts/release-check.ps1`, `scripts/smoke-test.ps1`(서비스가 셋이어도 맞게), `tests/e2e/playwright.config.ts`(필요하면)

**Interfaces:**
- Consumes: Task 3의 서비스·네트워크 이름, Task 4의 맥락 표지(`[DataCraft SQL Studio]`, `CURRENT_GRAPH_JSON:`).
- Produces: `ai.compose.yaml` — `ai-relay`에 `OPENAI_API_KEY: test-key-not-secret`, `DATACRAFT_AI_BASE_URL: http://fake-openai:8200/v1`; 서비스 `fake-openai`(이미지 `datacraft-studio/web:local`, `command: ["node", "/stub/server.mjs"]`, 볼륨 `./fake-openai:/stub:ro`, 네트워크 `ai_egress`, 프로필 `ai`). 가짜 서버: SQL 표지면 `{"reply":"테스트 답","sql":"SELECT 1 AS one"}`, 파이프라인 표지면 `CURRENT_GRAPH_JSON`의 그래프에 `drop_duplicates` 노드(`id: "ai_dedupe"`, 연결 없음)를 더한 `graph_json`. 응답 형식은 Responses API(`status: "completed"`, `output[0].type: "message"`, `content[0].type: "output_text"`, `usage`).

- [ ] **Step 1: `assistant.spec.ts` 작성** — `test.skip(process.env.DATACRAFT_E2E_AI !== "1")`. SQL: 창 열기 → 질문 → 카드 "실행할 수 있는 쿼리입니다" → 넣기 → 실행 → 결과 1행. 파이프라인: 데모 파이프라인 열기 → 질문 → "노드 1개 추가" → 적용 → 캔버스에 "중복 제거" 노드 → Ctrl+Z → 사라짐. "보낼 내용 보기"에 `ds_`와 데이터 값이 없음.
- [ ] **Step 2: release-check.ps1에 AI 단계 추가** — 기존 오프라인 단계는 그대로 두고, 끝난 뒤 `--profile ai -f tests/e2e/ai.compose.yaml`로 일회용 스택을 다시 띄워 확인: api 이름 해석·접속 불가(기존 명령 재사용), `docker inspect`로 ai-relay 마운트 없음, web→`http://ai-relay:8100/v1/status` 실패, `docker exec <api|web> printenv OPENAI_API_KEY` 실패, `/backend/assistant/status`가 `ready`, `DATACRAFT_E2E_AI=1`로 `assistant.spec.ts` 통과. 끝에 `down -v`(datacraft-e2e만).
- [ ] **Step 3: 실행**

Run: Docker Desktop 확인 후 `powershell -ExecutionPolicy Bypass -File scripts/release-check.ps1 *> logs/t39/release-check.log`
Expected: 기존 11개 항목 + AI 단계 항목 모두 PASS. `docker volume ls`에 사용자 볼륨이 그대로.

- [ ] **Step 4: 실행기·백업이 relay와 함께 동작하는지 확인** — `ai` 프로필 일회용 스택(`COMPOSE_PROFILES=ai`를 환경 변수로)에서 `scripts/open-app.ps1 -Project datacraft-e2e -Port 3100 -NoWindow`(실행 중·멈춤 두 경우 `READY`), `scripts/backup.ps1 -Project datacraft-e2e`(백업 후 api·relay 모두 다시 running). 고칠 곳이 있으면 고치고 같은 커밋에 넣는다. 로그 `logs/t39/launcher-backup.log`.

- [ ] **Step 5: 커밋** — `test(e2e): verify the assistant with a fake OpenAI server`

### Task 10: 문서 마무리와 버전 1.1.0 (T39, 2/2)

**Files:**
- Modify: `README.md`(새 절 "AI 도우미": 켜기·끄기, `.env` 예시 줄, 보내는 것/보내지 않는 것, 비용과 OpenAI 사용 한도 설정 안내, 모델 바꾸기, 문제 해결), `docs/release-checklist.md`(AI 단계 항목, 사람이 볼 항목 "실제 키로 질문 한 번"은 사용자가 직접, v1.1.0 결과 절), `apps/api/app/__init__.py`, `apps/api/pyproject.toml`, `apps/api/uv.lock`, `apps/api/openapi.json`(info), `apps/web/package.json`, `apps/web/package-lock.json`, `TASKS.md`(T39 체크), `CLAUDE_CONTINUE_PROMPT.md`

- [ ] **Step 1: 문서와 버전 수정** — 버전 문자열 `1.1.0`.
- [ ] **Step 2: 전체 검사** — API ruff·mypy·pytest, 웹 lint·typecheck·test·build, `tests/e2e` `tsc --noEmit`, `check-api-contract.ps1`, `check-docs.ps1`, `backup-restore-check.ps1`, `git diff --check`. 로그는 `logs/t39/`.
- [ ] **Step 3: 커밋과 태그** — `chore(release): set version 1.1.0` 뒤 결과 문서 커밋, 태그 `v1.1.0`(로컬만, push 금지).
- [ ] **Step 4: 사용자에게 보고** — 3000번 스택 업데이트와 AI 켜기는 사용자 승인 후 `scripts/backup.ps1` → `docker compose up --build -d`이며, 키는 사용자가 `.env`에 직접 넣는다는 것을 안내한다.
