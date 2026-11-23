"""Prompts of the optional AI assistant, built from the catalog (ADR-020).

A prompt is the fixed instructions (``app.domain.assistant_rules``), the
recent conversation, and one last user message that carries the context.
The same prompt is sent to the relay and returned by ``context-preview``.

Context wire format (the E2E tests' fake OpenAI server reads it)
------------------------------------------------------------------

The first line of the instructions names the screen: ``[DataCraft SQL
Studio]`` or ``[DataCraft pipeline editor]``. The last user message is a
sequence of sections. Each section is a label line followed by exactly one
line holding a compact JSON value
(``json.dumps(value, ensure_ascii=False, separators=(",", ":"))``, with
U+0085, U+2028 and U+2029 also escaped so no reader sees a line break)::

    DATASETS_JSON:
    [{"name":"매출","rows":3,"columns":[{"name":"id","type":"integer"}]}]
    CURRENT_SQL:
    "SELECT * FROM \\"매출\\""
    QUESTION:
    "월별 합계를 보여줘"

Labels: SQL Studio uses ``DATASETS_JSON``, ``CURRENT_SQL``, ``LAST_ERROR``
and ``QUESTION``; the pipeline editor uses ``DATASETS_JSON``,
``CURRENT_GRAPH_JSON``, ``NODE_SCHEMAS_JSON``, ``SELECTED_NODE`` and
``QUESTION``, in that order. ``QUESTION`` is always last and is a JSON string
too. A section that is switched off or empty is left out. Because every value
is single-line JSON, text from the user (names, SQL, the question) can never
forge a label line.

History: each earlier turn is one message with the same role, in order, the
last ten only. An assistant turn's SQL proposal follows its text after a blank
line, as a ``PROPOSED_SQL:`` line and a JSON string. History is text only.

Never sent: data rows, preview values, query results, quality values, file
names and paths, physical table names (``ds_<uuidhex>``). Sent: dataset
names, row counts, column names and types, version ids (pipelines only), the
user's own SQL, graph params (filter literals included) and check messages.
``LAST_ERROR`` has every single-quoted part replaced by ``'…'``, because an
engine message can quote a cell value (the browser already leaves engine
messages out; this is the second line of defence).

Budget: ``ai_max_context_chars`` caps the characters of all message contents
(the fixed instructions are not counted). Over it, the datasets the current
SQL does not read - or that no source node of the graph reads - lose their
columns and row count; still over, the request is refused with
``AI_CONTEXT_TOO_LARGE``. The same refusal applies when any one message is
longer than the relay accepts (``RELAY_MAX_MESSAGE_CHARS``), whatever the budget.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Collection
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.db.models import DatasetVersion
from app.domain.assistant_rules import (
    PIPELINE_ANSWER_SCHEMA,
    PIPELINE_SCHEMA_NAME,
    SQL_ANSWER_SCHEMA,
    SQL_SCHEMA_NAME,
    pipeline_rules_text,
    sql_rules_text,
)
from app.domain.pipeline import PipelineGraph, SourceNode
from app.schemas.assistant import (
    MAX_HISTORY_TURNS,
    AssistantTurn,
    ContextMessageOut,
    ContextPreviewOut,
    PipelineAssistantRequest,
    SqlAssistantRequest,
)
from app.services.query_executor import TableListing, list_tables
from app.services.sql_guard import referenced_datasets
from app.services.transformations import validate_graph

CONTEXT_TOO_LARGE_MESSAGE = "보낼 내용이 너무 깁니다. 대화를 새로 시작하거나 맥락을 줄여 주세요."
#: The relay refuses a message longer than this (``RelayMessage.content``), whatever the budget.
RELAY_MAX_MESSAGE_CHARS = 100_000

#: Line separators that ``json.dumps(..., ensure_ascii=False)`` leaves as they are.
_LINE_BREAKS = {"\x85": "\\u0085", "\u2028": "\\u2028", "\u2029": "\\u2029"}

#: A single-quoted part of a message, SQL style (``''`` is a quote inside it).
#: One left open (a clipped message) runs to the end.
_QUOTED = re.compile(r"'(?:[^']|'')*(?:'|\Z)")
MASKED_QUOTE = "'\u2026'"


@dataclass(frozen=True)
class AssistantPrompt:
    """Everything the relay needs for one question (the relay adds the model and key)."""

    instructions: str
    messages: list[dict[str, str]]
    schema_name: str
    json_schema: dict[str, Any]

    def preview(self) -> ContextPreviewOut:
        return ContextPreviewOut(
            instructions=self.instructions,
            messages=[ContextMessageOut.model_validate(message) for message in self.messages],
            schema_name=self.schema_name,
        )


def _json(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    for char, escaped in _LINE_BREAKS.items():
        text = text.replace(char, escaped)
    return text


def _section(label: str, value: Any) -> str:
    return f"{label}:\n{_json(value)}"


def mask_quoted(text: str) -> str:
    """``text`` with every single-quoted part replaced by ``'…'``.

    An engine message can quote a cell value ("Could not convert string
    'Kim' to INT32"); values never leave, whatever the browser sent.
    """
    return _QUOTED.sub(MASKED_QUOTE, text)


def _history(turns: list[AssistantTurn]) -> list[dict[str, str]]:
    messages = []
    for turn in turns[-MAX_HISTORY_TURNS:]:
        content = turn.text
        if turn.role == "assistant" and turn.sql:
            content = f"{turn.text}\n\n{_section('PROPOSED_SQL', turn.sql)}"
        messages.append({"role": turn.role, "content": content})
    return messages


def _dataset(listing: TableListing, *, columns: bool, version: bool) -> dict[str, Any]:
    entry: dict[str, Any] = {"name": listing.table.name}
    if version:
        entry["version_id"] = listing.table.version_id
    if columns:
        entry["rows"] = listing.row_count
        entry["columns"] = [{"name": c.name, "type": c.type} for c in listing.columns]
    return entry


def _fit(
    history: list[dict[str, str]], context: Callable[[bool], str], budget: int
) -> list[dict[str, str]]:
    """The messages with the fullest context that fits ``budget`` characters.

    ``context(reduced)`` builds the last message; ``reduced`` drops the columns
    of datasets the question is not about. Every message must also fit the
    relay's own limit, which a large budget does not lift.
    """
    for reduced in (False, True):
        messages = [*history, {"role": "user", "content": context(reduced)}]
        sizes = [len(message["content"]) for message in messages]
        if sum(sizes) <= budget and max(sizes) <= RELAY_MAX_MESSAGE_CHARS:
            return messages
    raise AppError(ErrorCode.AI_CONTEXT_TOO_LARGE, CONTEXT_TOO_LARGE_MESSAGE, status_code=413)


# --- SQL Studio -----------------------------------------------------------------


def build_sql_prompt(
    session: Session, settings: Settings, body: SqlAssistantRequest
) -> AssistantPrompt:
    listings = list_tables(session)
    current_sql = body.current_sql if body.include_current_sql else ""
    last_error = (
        mask_quoted(body.last_error) if body.include_last_error and body.last_error else None
    )
    # Only SQL that is sent decides which datasets matter.
    reads: Collection[str] = referenced_datasets(
        current_sql, [listing.table.name for listing in listings]
    )

    def context(reduced: bool) -> str:
        datasets = [
            _dataset(
                listing,
                columns=body.include_columns and (not reduced or listing.table.name in reads),
                version=False,
            )
            for listing in listings
        ]
        sections = [_section("DATASETS_JSON", datasets)]
        if current_sql.strip():
            sections.append(_section("CURRENT_SQL", current_sql))
        if last_error and last_error.strip():
            sections.append(_section("LAST_ERROR", last_error))
        sections.append(_section("QUESTION", body.question))
        return "\n".join(sections)

    return AssistantPrompt(
        instructions=sql_rules_text(),
        messages=_fit(_history(body.history), context, settings.ai_max_context_chars),
        schema_name=SQL_SCHEMA_NAME,
        json_schema=SQL_ANSWER_SCHEMA,
    )


# --- pipeline editor ------------------------------------------------------------


def _source_dataset_ids(session: Session, graph: PipelineGraph) -> set[str]:
    """Ids of the datasets whose versions the graph's source nodes read."""
    version_ids = {
        node.params.dataset_version_id
        for node in graph.nodes
        if isinstance(node, SourceNode) and node.params.dataset_version_id is not None
    }
    if not version_ids:
        return set()
    rows = session.execute(
        select(DatasetVersion.dataset_id).where(DatasetVersion.id.in_(version_ids))
    ).scalars()
    return set(rows)


def build_pipeline_prompt(
    session: Session, settings: Settings, body: PipelineAssistantRequest
) -> AssistantPrompt:
    listings = list_tables(session)
    used = _source_dataset_ids(session, body.graph)
    validation = validate_graph(session, body.graph)
    # Positions only place nodes on the canvas; the editor keeps them by node id.
    graph = body.graph.model_dump(mode="json", exclude={"nodes": {"__all__": {"position"}}})
    check: dict[str, Any] = {
        "valid": validation.valid,
        "issues": [
            {"node_id": issue.node_id, "field": issue.field, "message": issue.message}
            for issue in validation.issues
        ],
    }
    if body.include_columns:
        check["columns"] = {
            node_id: [{"name": c.name, "type": c.type} for c in columns]
            for node_id, columns in validation.node_schemas.items()
        }

    def context(reduced: bool) -> str:
        datasets = [
            _dataset(
                listing,
                columns=body.include_columns and (not reduced or listing.table.dataset_id in used),
                version=True,
            )
            for listing in listings
        ]
        sections = [
            _section("DATASETS_JSON", datasets),
            _section("CURRENT_GRAPH_JSON", graph),
            _section("NODE_SCHEMAS_JSON", check),
        ]
        if body.selected_node_id is not None:
            sections.append(_section("SELECTED_NODE", body.selected_node_id))
        sections.append(_section("QUESTION", body.question))
        return "\n".join(sections)

    return AssistantPrompt(
        instructions=pipeline_rules_text(),
        messages=_fit(_history(body.history), context, settings.ai_max_context_chars),
        schema_name=PIPELINE_SCHEMA_NAME,
        json_schema=PIPELINE_ANSWER_SCHEMA,
    )
