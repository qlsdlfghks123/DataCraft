"""Job status endpoints (imports now; pipeline runs and exports later)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Path, Query
from sqlalchemy import func, select

from app.api.v1.datasets import UUID_PATTERN
from app.core.config import SettingsDep
from app.core.errors import AppError, ErrorCode
from app.db.models import Job
from app.db.sqlite import SessionDep
from app.schemas.common import ApiModel, ErrorResponse

router = APIRouter(prefix="/jobs", tags=["jobs"])

JobStatusName = Literal["queued", "running", "succeeded", "failed", "interrupted", "cancelled"]


class JobOut(ApiModel):
    id: str
    kind: str
    status: JobStatusName
    progress: int
    # Stable code plus a user-safe message; never raw exception text.
    error_code: str | None
    error_message: str | None
    result: dict[str, Any] | None
    created_at: datetime
    updated_at: datetime


class JobListOut(ApiModel):
    items: list[JobOut]
    total: int
    offset: int
    limit: int


def job_out(job: Job) -> JobOut:
    return JobOut(
        id=job.id,
        kind=job.kind,
        status=job.status,
        progress=job.progress,
        error_code=job.error_code,
        error_message=job.error_message,
        result=job.result_json,
        created_at=job.created_at,
        updated_at=job.updated_at,
    )


@router.get("", response_model=JobListOut)
def list_jobs(
    settings: SettingsDep,
    session: SessionDep,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> JobListOut:
    """Jobs, newest first."""
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    total = session.execute(select(func.count()).select_from(Job)).scalar_one()
    jobs = session.execute(
        select(Job).order_by(Job.created_at.desc(), Job.id).offset(offset).limit(page_size)
    ).scalars()
    return JobListOut(
        items=[job_out(job) for job in jobs], total=total, offset=offset, limit=page_size
    )


@router.get("/{job_id}", response_model=JobOut, responses={404: {"model": ErrorResponse}})
def get_job(
    job_id: Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)],
    session: SessionDep,
) -> JobOut:
    job = session.get(Job, job_id)
    if job is None:
        raise AppError(ErrorCode.NOT_FOUND, "작업을 찾을 수 없습니다.", status_code=404)
    return job_out(job)
