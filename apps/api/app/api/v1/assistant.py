"""Optional AI assistant endpoints (ADR-020).

The API reaches OpenAI only through the data-free ``ai-relay``; with the
Compose profile ``ai`` off, the status is ``off`` and a question is
``AI_UNAVAILABLE``. Proposals come back checked and are never run or saved:
the user applies them. These are plain ``def`` endpoints, so a question that
waits for the model holds a worker thread, not the event loop.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request

from app.core.config import SettingsDep
from app.db.sqlite import SessionDep
from app.schemas.assistant import (
    AssistantStatusOut,
    ContextPreviewOut,
    PipelineAssistantOut,
    PipelineAssistantRequest,
    SqlAssistantOut,
    SqlAssistantRequest,
)
from app.schemas.common import ErrorResponse
from app.services import assistant
from app.services.assistant import AssistantGate, RelayClient
from app.services.assistant_context import build_pipeline_prompt, build_sql_prompt

router = APIRouter(prefix="/assistant", tags=["assistant"])


def get_relay(request: Request) -> RelayClient:
    relay: RelayClient = request.app.state.assistant_relay
    return relay


def get_gate(request: Request) -> AssistantGate:
    gate: AssistantGate = request.app.state.assistant_gate
    return gate


RelayDep = Annotated[RelayClient, Depends(get_relay)]
GateDep = Annotated[AssistantGate, Depends(get_gate)]

_TOO_LARGE: dict[int | str, dict[str, object]] = {413: {"model": ErrorResponse}}
_ASK_ERRORS: dict[int | str, dict[str, object]] = {
    status: {"model": ErrorResponse} for status in (413, 429, 502, 503, 504)
}


@router.get("/status", response_model=AssistantStatusOut)
def status(relay: RelayDep) -> AssistantStatusOut:
    """Whether the assistant can answer.

    ``off``: no relay answers. ``not_configured``: the relay has no key.
    ``ready``: questions can be asked; ``model`` names the model.
    """
    return relay.status()


@router.post("/sql", response_model=SqlAssistantOut, responses=_ASK_ERRORS)
def ask_sql(
    body: SqlAssistantRequest,
    settings: SettingsDep,
    session: SessionDep,
    relay: RelayDep,
    gate: GateDep,
) -> SqlAssistantOut:
    """Answer a SQL Studio question. A proposed query is checked by the SQL gate, never run.

    Errors: ``AI_CONTEXT_TOO_LARGE`` (413), ``RESOURCE_LIMIT`` (429, too many
    questions at once), ``AI_RATE_LIMITED`` (429), ``AI_AUTH_FAILED`` and
    ``AI_BAD_RESPONSE`` (502), ``AI_UNAVAILABLE`` and ``AI_NOT_CONFIGURED``
    (503), ``AI_TIMEOUT`` (504).
    """
    with gate.slot():
        return assistant.ask_sql(session, settings, relay, body)


@router.post("/sql/context-preview", response_model=ContextPreviewOut, responses=_TOO_LARGE)
def preview_sql(
    body: SqlAssistantRequest, settings: SettingsDep, session: SessionDep
) -> ContextPreviewOut:
    """Exactly what ``POST /assistant/sql`` would send for this request. Nothing is sent."""
    return build_sql_prompt(session, settings, body).preview()


@router.post("/pipeline", response_model=PipelineAssistantOut, responses=_ASK_ERRORS)
def ask_pipeline(
    body: PipelineAssistantRequest,
    settings: SettingsDep,
    session: SessionDep,
    relay: RelayDep,
    gate: GateDep,
) -> PipelineAssistantOut:
    """Answer a pipeline question with a complete graph, checked and compared, never saved.

    A proposed graph that cannot be read is dropped: the answer then has
    ``proposal: null`` and ``proposal_error``. Errors as for ``/assistant/sql``.
    """
    with gate.slot():
        return assistant.ask_pipeline(session, settings, relay, body)


@router.post("/pipeline/context-preview", response_model=ContextPreviewOut, responses=_TOO_LARGE)
def preview_pipeline(
    body: PipelineAssistantRequest, settings: SettingsDep, session: SessionDep
) -> ContextPreviewOut:
    """Exactly what ``POST /assistant/pipeline`` would send for this request. Nothing is sent."""
    return build_pipeline_prompt(session, settings, body).preview()
