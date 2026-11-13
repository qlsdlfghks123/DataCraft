"""The local job runner: one background thread, one job at a time (ADR-007).

There is no queue service. Jobs are submitted by the API process and run in
submission order on a single thread, which also keeps heavy work off the
request threads and gives DuckDB a single writer at a time. State that must
survive a restart lives in SQLite, not here: after a restart nothing is
running, and startup marks every unfinished job as interrupted.
"""

from __future__ import annotations

import queue
import threading
from collections.abc import Callable
from typing import Literal

from app.core.logging import get_logger

CancelReason = Literal["user", "shutdown"]

logger = get_logger("jobs")


class JobCancelled(Exception):
    """Raised inside a job when it was asked to stop."""

    def __init__(self, reason: CancelReason) -> None:
        super().__init__(reason)
        self.reason: CancelReason = reason


class CancelToken:
    """Tells a job that it should stop. The job checks it at safe points."""

    def __init__(self) -> None:
        self._event = threading.Event()
        self._reason: CancelReason = "user"

    def cancel(self, reason: CancelReason = "user") -> None:
        if not self._event.is_set():
            self._reason = reason
            self._event.set()

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()

    def raise_if_cancelled(self) -> None:
        if self._event.is_set():
            raise JobCancelled(self._reason)


#: The return value is ignored: a job records its own outcome.
Work = Callable[[CancelToken], object]


class JobRunner:
    def __init__(self, name: str = "datacraft-jobs") -> None:
        self._name = name
        self._queue: queue.SimpleQueue[tuple[str, Work] | None] = queue.SimpleQueue()
        self._lock = threading.Lock()
        self._tokens: dict[str, CancelToken] = {}
        self._idle = threading.Event()
        self._idle.set()
        self._thread: threading.Thread | None = None
        self._stopping = False

    def start(self) -> None:
        with self._lock:
            if self._thread is not None:
                raise RuntimeError("job runner already started")
            self._thread = threading.Thread(target=self._run, name=self._name, daemon=True)
            self._thread.start()

    def submit(self, job_id: str, work: Work) -> None:
        """Queue ``work``. It is called on the worker thread with the job's token.

        ``work`` must record its own outcome and should not raise.
        """
        with self._lock:
            if self._thread is None or self._stopping:
                raise RuntimeError("job runner is not running")
            if job_id in self._tokens:
                raise RuntimeError("job already submitted")
            self._tokens[job_id] = CancelToken()
            self._idle.clear()
        self._queue.put((job_id, work))

    def cancel(self, job_id: str) -> bool:
        """Ask a queued or running job to stop. False if the job is not known here."""
        with self._lock:
            token = self._tokens.get(job_id)
        if token is None:
            return False
        token.cancel("user")
        return True

    def cancel_requested(self, job_id: str) -> bool:
        with self._lock:
            token = self._tokens.get(job_id)
        return token is not None and token.cancelled

    def wait_idle(self, timeout: float | None = None) -> bool:
        """Block until nothing is queued or running. Returns False on timeout."""
        return self._idle.wait(timeout)

    def stop(self, timeout: float = 30.0) -> bool:
        """Stop accepting jobs, ask every job to stop and wait for the thread.

        Jobs still queued are handed their already-cancelled token, so each
        records itself as interrupted instead of silently disappearing.
        """
        with self._lock:
            thread = self._thread
            if thread is None or self._stopping:
                return True
            self._stopping = True
            for token in self._tokens.values():
                token.cancel("shutdown")
        self._queue.put(None)
        thread.join(timeout)
        return not thread.is_alive()

    def _run(self) -> None:
        while True:
            item = self._queue.get()
            if item is None:
                return
            job_id, work = item
            with self._lock:
                token = self._tokens[job_id]
            try:
                work(token)
            except BaseException as exc:
                # Only the type is logged: the message may contain user data.
                logger.error(
                    "job raised instead of recording its outcome",
                    extra={"job_id": job_id, "exception_type": type(exc).__name__},
                )
            finally:
                with self._lock:
                    del self._tokens[job_id]
                    if not self._tokens:
                        self._idle.set()
