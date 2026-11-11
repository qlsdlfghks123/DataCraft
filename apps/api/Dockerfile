# syntax=docker/dockerfile:1

# ---- build: resolve locked dependencies into /app/.venv ----
FROM python:3.14-slim AS build

ENV PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_NO_CACHE=1

COPY --from=ghcr.io/astral-sh/uv:0.10.12 /uv /usr/local/bin/uv

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

# ---- runtime ----
FROM python:3.14-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:${PATH}" \
    DATACRAFT_STORAGE_DIR=/app/storage

WORKDIR /app

# Unprivileged user; the storage directory is the only writable location and
# is backed by a named volume (which inherits this ownership on first use).
RUN useradd --system --uid 10001 --no-create-home --home-dir /app datacraft \
    && mkdir -p /app/storage \
    && chown datacraft:datacraft /app/storage

COPY --from=build /app/.venv /app/.venv
COPY alembic.ini ./
COPY alembic ./alembic
COPY app ./app

USER datacraft
EXPOSE 8000
VOLUME ["/app/storage"]

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=2)"]

# One worker only: a single process owns the embedded DuckDB file (ADR-004).
# uvicorn's access log is off because it records query strings; the app writes
# its own access log with the route path only.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-server-header", "--no-access-log"]
