"""The job runner: order, cancellation, shutdown and isolation of failures."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from functools import partial

import pytest

from app.workers.jobs import CancelToken, JobCancelled, JobRunner

WAIT = 10.0


@pytest.fixture
def runner() -> Iterator[JobRunner]:
    job_runner = JobRunner("test-jobs")
    job_runner.start()
    yield job_runner
    assert job_runner.stop(WAIT)


def test_jobs_run_one_at_a_time_in_submission_order(runner: JobRunner) -> None:
    order: list[str] = []
    running = 0
    overlaps = 0

    def work(name: str, _token: CancelToken) -> None:
        nonlocal running, overlaps
        running += 1
        overlaps += running > 1
        order.append(name)
        threading.Event().wait(0.01)
        running -= 1

    for index in range(8):
        runner.submit(f"job-{index}", partial(work, f"job-{index}"))

    assert runner.wait_idle(WAIT)
    assert order == [f"job-{index}" for index in range(8)]
    assert overlaps == 0


def test_work_runs_on_the_worker_thread(runner: JobRunner) -> None:
    seen: list[str] = []
    runner.submit("a", lambda _token: seen.append(threading.current_thread().name))

    assert runner.wait_idle(WAIT)
    assert seen == ["test-jobs"]


def test_a_running_job_can_be_cancelled(runner: JobRunner) -> None:
    started = threading.Event()
    outcome: list[str] = []

    def work(token: CancelToken) -> None:
        started.set()
        try:
            while True:
                token.raise_if_cancelled()
                threading.Event().wait(0.005)
        except JobCancelled as cancelled:
            outcome.append(cancelled.reason)

    runner.submit("slow", work)
    assert started.wait(WAIT)
    assert not runner.cancel_requested("slow")

    assert runner.cancel("slow") is True
    assert runner.wait_idle(WAIT)

    assert outcome == ["user"]
    # Once finished the runner no longer knows the job.
    assert runner.cancel("slow") is False
    assert not runner.cancel_requested("slow")


def test_a_queued_job_sees_its_cancellation_when_it_starts(runner: JobRunner) -> None:
    release = threading.Event()
    seen: list[bool] = []
    runner.submit("first", lambda _token: release.wait(WAIT))
    runner.submit("second", lambda token: seen.append(token.cancelled))

    assert runner.cancel("second") is True
    assert runner.cancel_requested("second")
    release.set()

    assert runner.wait_idle(WAIT)
    assert seen == [True]


def test_a_failing_job_does_not_stop_the_runner(runner: JobRunner) -> None:
    done: list[str] = []

    def explode(_token: CancelToken) -> None:
        raise RuntimeError("secret value 42")

    runner.submit("bad", explode)
    runner.submit("good", lambda _token: done.append("good"))

    assert runner.wait_idle(WAIT)
    assert done == ["good"]


def test_unknown_jobs_cannot_be_cancelled(runner: JobRunner) -> None:
    assert runner.cancel("nope") is False
    assert runner.cancel_requested("nope") is False
    assert runner.wait_idle(0)


def test_the_same_job_id_cannot_be_queued_twice(runner: JobRunner) -> None:
    release = threading.Event()
    runner.submit("a", lambda _token: release.wait(WAIT))

    with pytest.raises(RuntimeError):
        runner.submit("a", lambda _token: None)
    release.set()
    assert runner.wait_idle(WAIT)


def test_stop_interrupts_the_running_job_and_hands_queued_jobs_a_cancelled_token() -> None:
    runner = JobRunner("stopping")
    runner.start()
    started = threading.Event()
    reasons: list[str] = []

    def running(token: CancelToken) -> None:
        started.set()
        try:
            while True:
                token.raise_if_cancelled()
                threading.Event().wait(0.005)
        except JobCancelled as cancelled:
            reasons.append(f"running:{cancelled.reason}")

    def queued(token: CancelToken) -> None:
        try:
            token.raise_if_cancelled()
            reasons.append("queued:ran")
        except JobCancelled as cancelled:
            reasons.append(f"queued:{cancelled.reason}")

    runner.submit("running", running)
    runner.submit("queued", queued)
    assert started.wait(WAIT)

    assert runner.stop(WAIT) is True

    assert reasons == ["running:shutdown", "queued:shutdown"]
    with pytest.raises(RuntimeError):
        runner.submit("late", lambda _token: None)
    assert runner.stop(WAIT) is True


def test_a_user_cancel_is_not_relabelled_by_a_later_shutdown() -> None:
    token = CancelToken()
    token.cancel("user")
    token.cancel("shutdown")

    with pytest.raises(JobCancelled) as cancelled:
        token.raise_if_cancelled()
    assert cancelled.value.reason == "user"


def test_a_runner_that_was_never_started_refuses_jobs() -> None:
    runner = JobRunner()

    with pytest.raises(RuntimeError):
        runner.submit("a", lambda _token: None)
    assert runner.stop() is True
