"""Pipeline endpoints: saved graphs, validation and execution."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query

from app.api.v1.datasets import UUID_PATTERN, AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.models import PipelineRevision
from app.db.sqlite import SessionDep
from app.domain.graph import GraphValidationError, compile_graph
from app.schemas.common import ErrorResponse
from app.schemas.pipelines import (
    PipelineCreate,
    PipelineListOut,
    PipelineOut,
    PipelineSummaryOut,
    PipelineUpdate,
    RunListOut,
    RunOut,
    RunRequest,
    ValidateRequest,
    ValidationOut,
    column_out,
    issue_out,
    pipeline_out,
    run_out,
)
from app.services import transformations

router = APIRouter(tags=["pipelines"])

UuidPath = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]
_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorResponse}}
_CONFLICT: dict[int | str, dict[str, object]] = {409: {"model": ErrorResponse}}


@router.post("/pipelines", status_code=201, response_model=PipelineOut, responses=_CONFLICT)
def create(body: PipelineCreate, session: SessionDep) -> PipelineOut:
    """Save a new pipeline. The graph may still be incomplete; it is checked on validate/run."""
    pipeline, revision = transformations.create_pipeline(
        session, name=body.name, description=body.description, graph=body.graph
    )
    return pipeline_out(pipeline, revision)


@router.get("/pipelines", response_model=PipelineListOut)
def list_all(
    settings: SettingsDep,
    session: SessionDep,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> PipelineListOut:
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    pipelines, total = transformations.list_pipelines(session, offset=offset, limit=page_size)
    items: list[PipelineSummaryOut] = []
    for pipeline in pipelines:
        revision = transformations.get_revision(session, pipeline)
        runs = transformations.list_runs(session, pipeline, limit=1)
        items.append(
            PipelineSummaryOut(
                id=pipeline.id,
                name=pipeline.name,
                description=pipeline.description,
                created_at=pipeline.created_at,
                updated_at=pipeline.updated_at,
                revision_number=revision.revision_number,
                last_run=run_out(session, runs[0]) if runs else None,
            )
        )
    return PipelineListOut(items=items, total=total, offset=offset, limit=page_size)


@router.get("/pipelines/{pipeline_id}", response_model=PipelineOut, responses=_NOT_FOUND)
def get_one(pipeline_id: UuidPath, session: SessionDep) -> PipelineOut:
    pipeline = transformations.get_pipeline(session, pipeline_id)
    return pipeline_out(pipeline, transformations.get_revision(session, pipeline))


@router.put(
    "/pipelines/{pipeline_id}",
    response_model=PipelineOut,
    responses={**_NOT_FOUND, **_CONFLICT},
)
def update(pipeline_id: UuidPath, body: PipelineUpdate, session: SessionDep) -> PipelineOut:
    """Rename and/or save the graph as a new revision. Old revisions are kept."""
    pipeline = transformations.get_pipeline(session, pipeline_id)
    revision = transformations.update_pipeline(
        session, pipeline, name=body.name, description=body.description, graph=body.graph
    )
    return pipeline_out(pipeline, revision)


@router.post(
    "/pipelines/{pipeline_id}/validate", response_model=ValidationOut, responses=_NOT_FOUND
)
def validate(
    pipeline_id: UuidPath, session: SessionDep, body: ValidateRequest | None = None
) -> ValidationOut:
    """Check the graph without running it: structure, cycles, columns and types."""
    pipeline = transformations.get_pipeline(session, pipeline_id)
    if body is not None and body.graph is not None:
        try:
            compiled = compile_graph(body.graph, transformations.source_resolver(session))
        except GraphValidationError as error:
            return ValidationOut(
                valid=False, issues=[issue_out(i) for i in error.issues], output_columns=[]
            )
        return ValidationOut(
            valid=True,
            issues=[],
            output_columns=[column_out(c) for c in compiled.output.schema.columns],
        )
    result = transformations.validate_revision(
        session, transformations.get_revision(session, pipeline)
    )
    return ValidationOut(
        valid=result.valid,
        issues=[issue_out(issue) for issue in result.issues],
        output_columns=[column_out(column) for column in result.output_columns],
    )


@router.post(
    "/pipelines/{pipeline_id}/run",
    status_code=201,
    response_model=RunOut,
    responses={**_NOT_FOUND, **_CONFLICT, 413: {"model": ErrorResponse}},
)
def run(
    pipeline_id: UuidPath,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
    body: RunRequest | None = None,
) -> RunOut:
    """Run a revision and publish its result as a new immutable dataset version."""
    pipeline = transformations.get_pipeline(session, pipeline_id)
    revision: PipelineRevision = transformations.get_revision(
        session, pipeline, body.revision_id if body else None
    )
    finished = transformations.run_pipeline(session, store, settings, pipeline, revision)
    return run_out(session, finished)


@router.get("/pipelines/{pipeline_id}/runs", response_model=RunListOut, responses=_NOT_FOUND)
def list_pipeline_runs(
    pipeline_id: UuidPath,
    settings: SettingsDep,
    session: SessionDep,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> RunListOut:
    """Runs of this pipeline, newest first."""
    pipeline = transformations.get_pipeline(session, pipeline_id)
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    runs = transformations.list_runs(session, pipeline, limit=page_size)
    return RunListOut(items=[run_out(session, item) for item in runs])


@router.get("/pipeline-runs/{run_id}", response_model=RunOut, responses=_NOT_FOUND)
def get_run(run_id: UuidPath, session: SessionDep) -> RunOut:
    return run_out(session, transformations.get_run(session, run_id))
