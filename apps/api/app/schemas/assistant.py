"""AI assistant API contracts (ADR-020).

The server keeps no conversation: the browser sends the recent turns with
every question. History is text only; a past graph proposal is never sent
back, because the current graph goes with every pipeline question.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from app.domain.pipeline import NodeId, PipelineGraph
from app.schemas.common import ApiModel
from app.schemas.pipelines import ValidationOut
from app.schemas.sql import SqlTableRefOut, SqlText
from app.services.sql_guard import DenyReason

MAX_HISTORY_TURNS = 10
MAX_TURN_TEXT_LENGTH = 8000
MAX_QUESTION_LENGTH = 2000
MAX_LAST_ERROR_LENGTH = 1000

Question = Annotated[str, StringConstraints(min_length=1, max_length=MAX_QUESTION_LENGTH)]
Role = Literal["user", "assistant"]


class AssistantTurn(ApiModel):
    """One earlier message of the conversation."""

    role: Role
    text: Annotated[str, StringConstraints(max_length=MAX_TURN_TEXT_LENGTH)]
    #: The SQL an assistant answer proposed. Sent back with that answer's text.
    sql: SqlText | None = None


History = Annotated[list[AssistantTurn], Field(max_length=MAX_HISTORY_TURNS)]


class SqlAssistantRequest(ApiModel):
    question: Question
    history: History = Field(default_factory=list)
    #: What is in the SQL editor now.
    current_sql: SqlText = ""
    #: Reason code and message of the last check or run of that SQL.
    last_error: Annotated[str, StringConstraints(max_length=MAX_LAST_ERROR_LENGTH)] | None = None
    include_current_sql: bool = True
    include_last_error: bool = True
    #: Off: datasets are sent by name only.
    include_columns: bool = True


class PipelineAssistantRequest(ApiModel):
    question: Question
    history: History = Field(default_factory=list)
    #: The graph in the editor, unsaved changes included. Always sent.
    graph: PipelineGraph
    selected_node_id: NodeId | None = None
    #: Off: datasets are sent by name and version id only, and no node columns.
    include_columns: bool = True


class ContextMessageOut(ApiModel):
    role: Role
    content: str


class ContextPreviewOut(ApiModel):
    """Exactly what would be sent to the relay for a question (the key is never part of it)."""

    instructions: str
    messages: list[ContextMessageOut]
    schema_name: str


class AssistantStatusOut(ApiModel):
    """``off``: no relay answers (the ``ai`` profile is not on). ``not_configured``: no key."""

    state: Literal["off", "not_configured", "ready"]
    #: The model the relay uses; only when ``ready``.
    model: str | None


class AssistantUsageOut(ApiModel):
    """Tokens OpenAI counted for one answer."""

    input_tokens: int
    output_tokens: int


class SqlProposalOut(ApiModel):
    """A query the AI proposed and the SQL gate's decision on it. It was never run."""

    sql: str
    valid: bool
    #: Stable reason code and Korean explanation when the gate refuses it.
    reason: DenyReason | None
    message: str | None
    #: Datasets the query would read; empty when it is refused.
    tables: list[SqlTableRefOut]


class SqlAssistantOut(ApiModel):
    #: Plain text, never markup.
    reply: str
    #: None when the answer proposes no query.
    proposal: SqlProposalOut | None
    usage: AssistantUsageOut


class NodeChangeOut(ApiModel):
    id: str
    type: str


class GraphChangesOut(ApiModel):
    """How a proposed graph differs from the graph the question was asked about.

    A node is the same when its id and type are the same; it changed when its
    params differ. Positions are ignored. ``removed`` is shown as a warning.
    """

    added: list[NodeChangeOut]
    removed: list[NodeChangeOut]
    changed: list[NodeChangeOut]
    edges_added: int
    edges_removed: int
    #: Names of the graph-level settings whose values differ, sorted.
    settings_changed: list[str] = Field(default_factory=list)


class PipelineProposalOut(ApiModel):
    """A complete graph the AI proposed, checked like a graph from the editor.

    Nodes carry no position: the editor keeps the place of every node it
    already has and places the new ones.
    """

    graph: PipelineGraph
    changes: GraphChangesOut
    validation: ValidationOut


class PipelineAssistantOut(ApiModel):
    #: Plain text, never markup.
    reply: str
    #: None when the answer proposes no graph or its graph could not be read.
    proposal: PipelineProposalOut | None
    #: Why a proposed graph was dropped (it could not be read as a graph).
    proposal_error: str | None
    usage: AssistantUsageOut
