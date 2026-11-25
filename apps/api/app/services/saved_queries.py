"""Saved queries: SQL text the user chose to keep under a name (T33, ADR-024).

Saving never checks or runs the query; the gate decides when it is run. The
text and the name are never logged; audit events carry only the id.
"""

from __future__ import annotations

import unicodedata

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.models import AuditEvent, SavedQuery
from app.db.types import utcnow
from app.schemas.common import ErrorDetail
from app.services.sql_guard import MAX_SQL_LENGTH

logger = get_logger("saved_queries")

MAX_NAME_LENGTH = 100
#: More saved queries than this are refused.
MAX_SAVED_QUERIES = 500


def _invalid(field: str, message: str) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        "입력값이 올바르지 않습니다.",
        status_code=422,
        details=[ErrorDetail(field=field, message=message)],
    )


def clean_name(raw: str) -> str:
    name = unicodedata.normalize("NFC", raw).strip()
    if any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name):
        raise _invalid("name", "이름에 사용할 수 없는 문자가 있습니다.")
    if not name:
        raise _invalid("name", "이름을 입력해 주세요.")
    if len(name) > MAX_NAME_LENGTH:
        raise _invalid("name", f"이름은 {MAX_NAME_LENGTH}자까지 쓸 수 있습니다.")
    return name


def clean_sql(raw: str) -> str:
    if not raw.strip():
        raise _invalid("sql", "저장할 SQL을 입력해 주세요.")
    if len(raw) > MAX_SQL_LENGTH or "\x00" in raw:
        raise _invalid("sql", f"SQL은 {MAX_SQL_LENGTH:,}자까지 저장할 수 있습니다.")
    return raw


def _name_taken(name: str) -> AppError:
    return AppError(
        ErrorCode.CONFLICT,
        f"‘{name}’ 이름의 저장한 쿼리가 이미 있습니다. 다른 이름을 쓰거나 그 쿼리에 덮어쓰세요.",
        status_code=409,
    )


def _not_found() -> AppError:
    return AppError(ErrorCode.NOT_FOUND, "저장한 쿼리를 찾을 수 없습니다.", status_code=404)


def _ensure_free_name(session: Session, name: str, *, except_id: str | None = None) -> None:
    query = select(SavedQuery.id).where(SavedQuery.name == name)
    if except_id is not None:
        query = query.where(SavedQuery.id != except_id)
    if session.execute(query).first() is not None:
        raise _name_taken(name)


def list_saved_queries(session: Session) -> list[SavedQuery]:
    return list(
        session.execute(
            select(SavedQuery).order_by(SavedQuery.updated_at.desc(), SavedQuery.name)
        ).scalars()
    )


def get_saved_query(session: Session, query_id: str) -> SavedQuery:
    saved = session.get(SavedQuery, query_id)
    if saved is None:
        raise _not_found()
    return saved


def _commit(session: Session, name: str) -> None:
    try:
        session.commit()
    except IntegrityError as error:
        # Another request took the name between the check and the commit.
        session.rollback()
        raise _name_taken(name) from error


def create_saved_query(session: Session, name: str, sql: str) -> SavedQuery:
    name = clean_name(name)
    sql = clean_sql(sql)
    count = session.scalar(select(func.count()).select_from(SavedQuery)) or 0
    if count >= MAX_SAVED_QUERIES:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            f"쿼리는 {MAX_SAVED_QUERIES}개까지 저장할 수 있습니다. 쓰지 않는 쿼리를 지운 뒤 "
            "다시 저장해 주세요.",
            status_code=413,
        )
    _ensure_free_name(session, name)
    now = utcnow()
    saved = SavedQuery(name=name, sql=sql, created_at=now, updated_at=now)
    session.add(saved)
    session.flush()
    session.add(AuditEvent(event_type="saved_query.created", target_id=saved.id))
    _commit(session, name)
    logger.info("saved query created", extra={"saved_query_id": saved.id})
    return saved


def update_saved_query(session: Session, query_id: str, name: str, sql: str) -> SavedQuery:
    saved = get_saved_query(session, query_id)
    name = clean_name(name)
    sql = clean_sql(sql)
    _ensure_free_name(session, name, except_id=saved.id)
    saved.name = name
    saved.sql = sql
    session.add(AuditEvent(event_type="saved_query.updated", target_id=saved.id))
    _commit(session, name)
    logger.info("saved query updated", extra={"saved_query_id": saved.id})
    return saved


def delete_saved_query(session: Session, query_id: str) -> None:
    saved = get_saved_query(session, query_id)
    session.delete(saved)
    session.add(AuditEvent(event_type="saved_query.deleted", target_id=query_id))
    session.commit()
    logger.info("saved query deleted", extra={"saved_query_id": query_id})
