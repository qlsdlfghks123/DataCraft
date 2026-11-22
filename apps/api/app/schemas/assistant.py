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
from app.schemas.sql import SqlText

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
