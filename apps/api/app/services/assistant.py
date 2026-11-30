"""The optional AI assistant: one call to the relay and server-side checks (ADR-020).

The API never talks to OpenAI. It sends a prompt built by
``app.services.assistant_context`` to the data-free ``ai-relay`` over the
internal ``ai_link`` network and treats the answer as untrusted input:

- the answer must be JSON of the screen's answer schema, or it is refused
  (``AI_BAD_RESPONSE``);
- a proposed query is only checked by the SQL gate (``inspect_query``),
  never run, and nothing about it is recorded;
- a proposed graph is parsed as a ``PipelineGraph`` (one that cannot be
  read, uses a node id twice or has an edge the canvas cannot draw is
  dropped with ``proposal_error``),
  keeps the current graph settings when it leaves them out, has its reused
  ids settled, is validated like a graph from the editor and is compared
  with the graph the question was about. Nothing is saved or run.

Nothing of the question, the context, the answer, a proposal or the relay's
response text is ever logged or forwarded; errors carry a code only.
"""

from __future__ import annotations

import json
import re
import secrets
import threading
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

import httpx2
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.ai_relay.schemas import RELAY_TOKEN_HEADER, GenerateResult, RelayErrorOut, RelayStatus
from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.domain.nodes import NODE_INPUT_PORTS
from app.domain.pipeline import PipelineGraph
from app.schemas.assistant import (
    AssistantStatusOut,
    AssistantUsageOut,
    GraphChangesOut,
    NodeChangeOut,
    PipelineAssistantOut,
    PipelineAssistantRequest,
    PipelineProposalOut,
    SqlAssistantOut,
    SqlAssistantRequest,
    SqlProposalOut,
)
from app.schemas.pipelines import validation_out
from app.schemas.sql import table_ref_out
from app.services.assistant_context import (
    AssistantPrompt,
    build_pipeline_prompt,
    build_sql_prompt,
)
from app.services.query_executor import inspect_query
from app.services.transformations import validate_graph

PROPOSAL_ERROR = "형식이 맞지 않는 제안이라 적용할 수 없습니다."
#: The settings page and the panel ask for the status; they never wait as long as a question.
STATUS_TIMEOUT_SECONDS = 5.0

#: Spec 6.6: the API code, HTTP status and the text the screen shows.
_ERRORS: dict[ErrorCode, tuple[int, str]] = {
    ErrorCode.AI_UNAVAILABLE: (
        503,
        "AI 도우미가 꺼져 있습니다. 켜는 방법은 README의 'AI 도우미' 절을 보세요.",
    ),
    ErrorCode.AI_NOT_CONFIGURED: (503, "OpenAI API 키가 설정되지 않았습니다."),
    ErrorCode.AI_AUTH_FAILED: (
        502,
        "OpenAI가 API 키를 받아들이지 않았습니다. API 키를 확인하세요.",
    ),
    ErrorCode.AI_RATE_LIMITED: (
        429,
        "잠시 뒤 다시 시도하세요. 계속되면 OpenAI 사용 한도를 확인하세요.",
    ),
    ErrorCode.AI_TIMEOUT: (504, "응답이 늦습니다. 다시 시도하세요."),
    ErrorCode.AI_BAD_RESPONSE: (502, "답을 만들지 못했습니다. 질문을 바꿔 보세요."),
}
#: Relay error codes with an API code of their own; any other is ``AI_BAD_RESPONSE``.
_RELAY_CODES: dict[str, ErrorCode] = {
    "NOT_CONFIGURED": ErrorCode.AI_NOT_CONFIGURED,
    "AUTH_FAILED": ErrorCode.AI_AUTH_FAILED,
    "RATE_LIMITED": ErrorCode.AI_RATE_LIMITED,
    "TIMEOUT": ErrorCode.AI_TIMEOUT,
}


def ai_error(code: ErrorCode) -> AppError:
    status_code, message = _ERRORS[code]
    return AppError(code, message, status_code=status_code)


# --- the relay ------------------------------------------------------------------


@dataclass(frozen=True)
class RelayAnswer:
    """The model's raw answer text (untrusted) and the tokens it cost."""

    output_text: str
    input_tokens: int
    output_tokens: int


class RelayClient:
    """Calls the ``ai-relay`` HTTP API (``app.ai_relay.main``).

    A client is opened per call: a question takes seconds, and nothing is
    held between questions. Proxy settings from the environment are ignored:
    the relay is only ever reached directly on the internal network.
    """

    def __init__(
        self,
        base_url: str,
        timeout_seconds: float,
        transport: httpx2.BaseTransport | None = None,
        token: str | None = None,
    ) -> None:
        self.base_url = base_url
        self.timeout_seconds = timeout_seconds
        self._transport = transport
        # The relay's per-run token when it runs without Docker (ADR-036).
        self._headers = {RELAY_TOKEN_HEADER: token} if token else {}

    def _client(self, timeout_seconds: float) -> httpx2.Client:
        return httpx2.Client(
            base_url=self.base_url,
            timeout=timeout_seconds,
            transport=self._transport,
            trust_env=False,
            headers=self._headers,
        )

    def status(self) -> AssistantStatusOut:
        """Whether the relay runs and has a key. Any failure means ``off``."""
        off = AssistantStatusOut(state="off", model=None)
        try:
            with self._client(min(self.timeout_seconds, STATUS_TIMEOUT_SECONDS)) as client:
                response = client.get("/v1/status")
            if response.status_code != 200:
                return off
            status = RelayStatus.model_validate(response.json())
        except (httpx2.HTTPError, httpx2.InvalidURL, ValueError, RecursionError):
            return off
        if not status.configured:
            return AssistantStatusOut(state="not_configured", model=None)
        return AssistantStatusOut(state="ready", model=status.model)

    def generate(self, prompt: AssistantPrompt) -> RelayAnswer:
        """The model's answer to ``prompt``. Every failure is an ``AppError`` with a code only."""
        body = {
            "instructions": prompt.instructions,
            "messages": prompt.messages,
            "schema_name": prompt.schema_name,
            "json_schema": prompt.json_schema,
        }
        try:
            with self._client(self.timeout_seconds) as client:
                response = client.post("/v1/generate", json=body)
        except httpx2.TimeoutException:
            raise ai_error(ErrorCode.AI_TIMEOUT) from None
        except (httpx2.HTTPError, httpx2.InvalidURL):
            raise ai_error(ErrorCode.AI_UNAVAILABLE) from None
        if response.status_code != 200:
            raise ai_error(_relay_error(response))
        try:
            result = GenerateResult.model_validate(response.json())
        except (ValueError, RecursionError):
            raise ai_error(ErrorCode.AI_BAD_RESPONSE) from None
        return RelayAnswer(result.output_text, result.input_tokens, result.output_tokens)


def _relay_error(response: httpx2.Response) -> ErrorCode:
    """The API code for a relay error response. Only its code is read."""
    try:
        code = RelayErrorOut.model_validate(response.json()).code
    except (ValueError, RecursionError):
        return ErrorCode.AI_BAD_RESPONSE
    return _RELAY_CODES.get(code, ErrorCode.AI_BAD_RESPONSE)


class AssistantGate:
    """At most ``limit`` questions at once; another one is refused, not queued."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self._slots = threading.BoundedSemaphore(limit)

    @contextmanager
    def slot(self) -> Iterator[None]:
        if not self._slots.acquire(blocking=False):
            at_most = f"(동시에 최대 {self.limit}개)" if self.limit > 1 else ""
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                f"AI 도우미가 다른 질문에 답하는 중입니다{at_most}. "
                "답을 받은 뒤 다시 시도해 주세요.",
                status_code=429,
            )
        try:
            yield
        finally:
            self._slots.release()


# --- answers ----------------------------------------------------------------------


class _Answer(BaseModel):
    """The answer schemas of ``app.domain.assistant_rules``, read strictly."""

    model_config = ConfigDict(extra="forbid", strict=True)

    reply: str


class _SqlAnswer(_Answer):
    sql: str | None


class _PipelineAnswer(_Answer):
    graph_json: str | None


def _read_answer[AnswerT: _Answer](text: str, model: type[AnswerT]) -> AnswerT:
    try:
        return model.model_validate(json.loads(text))
    except (ValueError, RecursionError):
        # ``from None``: a JSON error keeps the whole text it failed on.
        raise ai_error(ErrorCode.AI_BAD_RESPONSE) from None


def _usage(answer: RelayAnswer) -> AssistantUsageOut:
    return AssistantUsageOut(input_tokens=answer.input_tokens, output_tokens=answer.output_tokens)


def _ask(session: Session, relay: RelayClient, prompt: AssistantPrompt) -> RelayAnswer:
    # The catalog connection is not held while the model thinks; the
    # proposal is then checked against the catalog as it is when it arrives.
    session.rollback()
    return relay.generate(prompt)


# --- SQL Studio -----------------------------------------------------------------

#: A fence with any language name (```sql, ```duckdb, ```postgresql) or none.
_FENCE = re.compile(
    r"\A```(?:[A-Za-z0-9_+-]+)?[ \t]*\r?\n(?P<body>.*?)```\Z", re.IGNORECASE | re.DOTALL
)


def clean_sql(text: str) -> str:
    """The query in an answer: without a surrounding code fence, outer
    whitespace and one trailing semicolon. Nothing else is changed."""
    text = text.strip()
    fenced = _FENCE.match(text)
    if fenced:
        text = fenced.group("body").strip()
    if text.endswith(";"):
        text = text[:-1].rstrip()
    return text


def ask_sql(
    session: Session, settings: Settings, relay: RelayClient, body: SqlAssistantRequest
) -> SqlAssistantOut:
    answer = _ask(session, relay, build_sql_prompt(session, settings, body))
    parsed = _read_answer(answer.output_text, _SqlAnswer)
    sql = clean_sql(parsed.sql) if parsed.sql is not None else ""
    proposal = None
    if sql:
        check = inspect_query(session, settings, sql)
        proposal = SqlProposalOut(
            sql=sql,
            valid=check.approved is not None,
            reason=check.denied.reason if check.denied else None,
            message=check.denied.message if check.denied else None,
            tables=[table_ref_out(t) for t in check.approved.tables] if check.approved else [],
        )
    return SqlAssistantOut(reply=parsed.reply, proposal=proposal, usage=_usage(answer))


# --- pipeline editor ------------------------------------------------------------


def _fresh_id(taken: set[str]) -> str:
    while True:
        candidate = f"ai_{secrets.token_hex(4)}"
        if candidate not in taken:
            return candidate


def settle_ids(before: PipelineGraph, after: PipelineGraph) -> PipelineGraph:
    """``after`` with every node that reuses an id of ``before`` for another node
    type given a new id (``ai_<8hex>``), its edges included.

    The editor keeps a node (and its place) by id, so an id must not change
    meaning. An id used twice in ``after`` is left alone: which edge belongs
    to which node is unknown (``ask_pipeline`` refuses such a graph first).
    """
    before_types: dict[str, str] = {}
    for node in before.nodes:
        before_types.setdefault(node.id, node.type)
    uses = Counter(node.id for node in after.nodes)
    taken = set(before_types) | set(uses)
    renames: dict[str, str] = {}
    for node in after.nodes:
        old_type = before_types.get(node.id)
        if old_type is not None and old_type != node.type and uses[node.id] == 1:
            renames[node.id] = _fresh_id(taken)
            taken.add(renames[node.id])
    if not renames:
        return after
    return after.model_copy(
        update={
            "nodes": [
                node.model_copy(update={"id": renames.get(node.id, node.id)})
                for node in after.nodes
            ],
            "edges": [
                edge.model_copy(
                    update={
                        "source": renames.get(edge.source, edge.source),
                        "target": renames.get(edge.target, edge.target),
                    }
                )
                for edge in after.edges
            ],
        }
    )


def _params_key(params: BaseModel) -> str:
    # JSON text, so that true is not 1 and 1.0 is not 1.
    return json.dumps(params.model_dump(mode="json"), sort_keys=True)


def graph_changes(before: PipelineGraph, after: PipelineGraph) -> GraphChangesOut:
    """Nodes added, removed and changed, edges added and removed, and the
    graph-level settings that differ.

    A node is kept when a node with the same id and type is in both graphs;
    it changed when its params differ. Positions are ignored. Edges are
    compared as (source, target, input).
    """
    old_settings = before.settings.model_dump(mode="json")
    new_settings = after.settings.model_dump(mode="json")
    # By id, in graph order; for an id used twice the first node counts.
    old = {node.id: node for node in reversed(before.nodes)}
    new = {node.id: node for node in reversed(after.nodes)}
    old_ids = list(dict.fromkeys(node.id for node in before.nodes))
    new_ids = list(dict.fromkeys(node.id for node in after.nodes))

    def kept(node_id: str) -> bool:
        return node_id in old and node_id in new and old[node_id].type == new[node_id].type

    old_edges = Counter((e.source, e.target, e.target_handle) for e in before.edges)
    new_edges = Counter((e.source, e.target, e.target_handle) for e in after.edges)
    return GraphChangesOut(
        added=[
            NodeChangeOut(id=node_id, type=new[node_id].type)
            for node_id in new_ids
            if not kept(node_id)
        ],
        removed=[
            NodeChangeOut(id=node_id, type=old[node_id].type)
            for node_id in old_ids
            if not kept(node_id)
        ],
        changed=[
            NodeChangeOut(id=node_id, type=new[node_id].type)
            for node_id in new_ids
            if kept(node_id)
            and _params_key(old[node_id].params) != _params_key(new[node_id].params)
        ],
        edges_added=sum((new_edges - old_edges).values()),
        edges_removed=sum((old_edges - new_edges).values()),
        settings_changed=sorted(
            name
            for name in old_settings.keys() | new_settings.keys()
            if json.dumps(old_settings.get(name)) != json.dumps(new_settings.get(name))
        ),
    )


def edges_fit_the_canvas(graph: PipelineGraph) -> bool:
    """Whether the editor can draw every edge of ``graph``.

    The canvas draws an edge only from a node of the graph that has an output
    (every type but ``output``) to an input the target's type has
    (``NODE_INPUT_PORTS``). It draws nothing for any other edge, so after
    applying it the user could neither see nor delete it.
    """
    types = {node.id: node.type for node in graph.nodes}
    return all(
        types.get(edge.source) not in (None, "output")
        and edge.target in types
        and edge.target_handle in NODE_INPUT_PORTS[types[edge.target]]
        for edge in graph.edges
    )


def _without_positions(graph: PipelineGraph) -> PipelineGraph:
    return graph.model_copy(
        update={"nodes": [node.model_copy(update={"position": None}) for node in graph.nodes]}
    )


def ask_pipeline(
    session: Session, settings: Settings, relay: RelayClient, body: PipelineAssistantRequest
) -> PipelineAssistantOut:
    answer = _ask(session, relay, build_pipeline_prompt(session, settings, body))
    parsed = _read_answer(answer.output_text, _PipelineAnswer)
    usage = _usage(answer)
    if parsed.graph_json is None or not parsed.graph_json.strip():
        return PipelineAssistantOut(
            reply=parsed.reply, proposal=None, proposal_error=None, usage=usage
        )
    unusable = PipelineAssistantOut(
        reply=parsed.reply, proposal=None, proposal_error=PROPOSAL_ERROR, usage=usage
    )
    try:
        proposed = PipelineGraph.model_validate_json(parsed.graph_json)
    except (ValueError, RecursionError):
        return unusable
    # The editor keys nodes by id: a graph that uses an id twice cannot be applied.
    if len({node.id for node in proposed.nodes}) != len(proposed.nodes):
        return unusable
    if not edges_fit_the_canvas(proposed):
        return unusable
    if "settings" not in proposed.model_fields_set:
        # Left out is not a request to reset them to the defaults.
        proposed = proposed.model_copy(update={"settings": body.graph.settings})
    graph = settle_ids(body.graph, _without_positions(proposed))
    proposal = PipelineProposalOut(
        graph=graph,
        changes=graph_changes(body.graph, graph),
        validation=validation_out(validate_graph(session, graph)),
    )
    return PipelineAssistantOut(
        reply=parsed.reply, proposal=proposal, proposal_error=None, usage=usage
    )
