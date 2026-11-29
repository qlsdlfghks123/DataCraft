"""Pipeline endpoints: saved graphs, validation and execution."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request, Response

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.models import PipelineRevision
from app.db.sqlite import SessionDep
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.pipelines import (
    PipelineCreate,
    PipelineListOut,
    PipelineOut,
    PipelineSummaryOut,
    PipelineUpdate,
    RecentRunListOut,
    RecentRunOut,
    RowCountRequest,
    RowCountsOut,
    RunListOut,
    RunOut,
    RunRequest,
    SourceVersionsOut,
    SourceVersionsRequest,
    ValidateRequest,
    ValidationOut,
    pipeline_out,
    row_counts_out,
    run_out,
    source_versions_out,
    validation_out,
)
from app.services import transformations
from app.services.transformations import RunServices
from app.workers.jobs import JobRunner

router = APIRouter(tags=["pipelines"])


def get_job_runner(request: Request) -> JobRunner:
    runner: JobRunner = request.app.state.job_runner
    return runner


def get_run_services(request: Request) -> RunServices:
    state = request.app.state
    return RunServices(
        session_factory=state.session_factory,
        store=state.analytics_store,
        settings=state.settings,
    )


JobRunnerDep = Annotated[JobRunner, Depends(get_job_runner)]
RunServicesDep = Annotated[RunServices, Depends(get_run_services)]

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
    runner: JobRunnerDep,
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
                last_run=run_out(session, runs[0], runner) if runs else None,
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
    "/pipelines/{pipeline_id}/archive",
    status_code=204,
    responses={**_NOT_FOUND, **_CONFLICT},
)
def archive(pipeline_id: UuidPath, session: SessionDep) -> Response:
    """Take a pipeline out of use. Its runs and the datasets it produced are kept.

    Refused (409) while one of its runs is queued or running.
    """
    transformations.archive_pipeline(session, transformations.get_pipeline(session, pipeline_id))
    return Response(status_code=204)


@router.post(
    "/pipelines/{pipeline_id}/validate", response_model=ValidationOut, responses=_NOT_FOUND
)
def validate(
    pipeline_id: UuidPath, session: SessionDep, body: ValidateRequest | None = None
) -> ValidationOut:
    """Check the graph without running it: structure, cycles, columns and types."""
    pipeline = transformations.get_pipeline(session, pipeline_id)
    if body is not None and body.graph is not None:
        result = transformations.validate_graph(session, body.graph)
    else:
        result = transformations.validate_revision(
            session, transformations.get_revision(session, pipeline)
        )
    return validation_out(result)


@router.post(
    "/pipelines/{pipeline_id}/row-counts",
    response_model=RowCountsOut,
    responses={
        **_NOT_FOUND,
        **_CONFLICT,
        408: {"model": ErrorResponse},
        413: {"model": ErrorResponse},
        429: {"model": ErrorResponse},
    },
)
def row_counts(
    pipeline_id: UuidPath,
    body: RowCountRequest,
    request: Request,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> RowCountsOut:
    """Rows reaching each input of one node and rows it passes on.

    Computed from the given (possibly unsaved) graph; nothing is stored. A
    count that cannot be made yet is null. One count runs at a time: a newer
    request stops the one still counting (which ends with 409). Stopped after
    the SQL time limit (408); a join over the join limit is refused (413).
    """
    transformations.get_pipeline(session, pipeline_id)
    gate: transformations.RowCountGate = request.app.state.row_count_gate
    counts = transformations.count_node_rows(
        session, store, settings, gate, body.graph, body.node_id
    )
    return row_counts_out(counts)


@router.post(
    "/pipelines/{pipeline_id}/source-versions",
    response_model=SourceVersionsOut,
    responses=_NOT_FOUND,
)
def source_versions(
    pipeline_id: UuidPath, body: SourceVersionsRequest, session: SessionDep
) -> SourceVersionsOut:
    """The dataset version every source node of the given graph reads.

    Says whether a newer published version exists and how its columns differ.
    Nothing is changed: moving a source to the latest version is an edit of
    the graph, validated and saved like any other.
    """
    transformations.get_pipeline(session, pipeline_id)
    return source_versions_out(transformations.source_versions(session, body.graph))


@router.post(
    "/pipelines/{pipeline_id}/run",
    status_code=202,
    response_model=RunOut,
    responses={**_NOT_FOUND, **_CONFLICT},
)
def run(
    pipeline_id: UuidPath,
    session: SessionDep,
    runner: JobRunnerDep,
    services: RunServicesDep,
    body: RunRequest | None = None,
) -> RunOut:
    """Queue a run of a revision. Poll ``GET /pipeline-runs/{id}`` for its progress.

    The graph is validated first; an invalid graph is refused (422) and never
    queued. A pipeline with an unfinished run cannot be started again (409).
    The result is published as a new immutable dataset version.
    """
    pipeline = transformations.get_pipeline(session, pipeline_id)
    revision: PipelineRevision = transformations.get_revision(
        session, pipeline, body.revision_id if body else None
    )
    queued = transformations.start_run(session, runner, services, pipeline, revision)
    return run_out(session, queued, runner)


@router.get("/pipelines/{pipeline_id}/runs", response_model=RunListOut, responses=_NOT_FOUND)
def list_pipeline_runs(
    pipeline_id: UuidPath,
    settings: SettingsDep,
    session: SessionDep,
    runner: JobRunnerDep,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> RunListOut:
    """Runs of this pipeline, newest first."""
    pipeline = transformations.get_pipeline(session, pipeline_id)
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    runs = transformations.list_runs(session, pipeline, limit=page_size)
    return RunListOut(items=[run_out(session, item, runner) for item in runs])


@router.get("/pipeline-runs", response_model=RecentRunListOut)
def list_recent_runs(
    settings: SettingsDep,
    session: SessionDep,
    runner: JobRunnerDep,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> RecentRunListOut:
    """The newest runs of every pipeline that is not archived, newest first."""
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    return RecentRunListOut(
        items=[
            RecentRunOut(pipeline_name=pipeline.name, run=run_out(session, run, runner))
            for run, pipeline in transformations.recent_runs(session, limit=page_size)
        ]
    )


@router.get("/pipeline-runs/{run_id}", response_model=RunOut, responses=_NOT_FOUND)
def get_run(run_id: UuidPath, session: SessionDep, runner: JobRunnerDep) -> RunOut:
    """State, progress, result and error of one run."""
    return run_out(session, transformations.get_run(session, run_id), runner)


@router.post("/pipeline-runs/{run_id}/cancel", response_model=RunOut, responses=_NOT_FOUND)
def cancel_run(run_id: UuidPath, session: SessionDep, runner: JobRunnerDep) -> RunOut:
    """Stop a queued or running run. A finished run is returned unchanged.

    A queued run is cancelled at once. A running run reports
    ``cancel_requested`` and becomes ``cancelled`` shortly after, unless its
    result was already being stored. Nothing is published for a cancelled run.
    """
    current = transformations.get_run(session, run_id)
    return run_out(session, transformations.cancel_run(session, runner, current), runner)


@router.post(
    "/pipeline-runs/{run_id}/retry",
    status_code=202,
    response_model=RunOut,
    responses={**_NOT_FOUND, **_CONFLICT},
)
def retry_run(
    run_id: UuidPath, session: SessionDep, runner: JobRunnerDep, services: RunServicesDep
) -> RunOut:
    """Queue a new run of the same revision for a failed, interrupted or cancelled run."""
    previous = transformations.get_run(session, run_id)
    queued = transformations.retry_run(session, runner, services, previous)
    return run_out(session, queued, runner)
