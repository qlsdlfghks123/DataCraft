"""The desktop app's process runner (ADR-036): shutdown token, parent watch, lock, config."""

from __future__ import annotations

import asyncio
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

from app.ai_relay.config import RelaySettings
from app.ai_relay.main import create_relay_app
from app.ai_relay.schemas import RELAY_TOKEN_HEADER
from app.local_server import (
    EXIT_BAD_CONFIG,
    EXIT_LOCKED,
    SHUTDOWN_PATH,
    ConfigError,
    RunConfig,
    check_relay_url,
    lock_storage,
    watch_parent,
    with_shutdown_route,
)
from app.services.assistant import RelayClient

TOKEN = "t" * 40
API_DIR = Path(__file__).resolve().parents[1]


# --- shutdown route ---------------------------------------------------------------


def _call(
    path: str,
    *,
    method: str = "POST",
    token: str | None = TOKEN,
    client: str = "127.0.0.1",
) -> tuple[int, bool, bool]:
    """(status, stop requested, passed to the app) for one request through the wrapper."""
    stopped: list[bool] = []
    reached: list[bool] = []

    async def inner(scope: dict[str, Any], receive: Any, send: Any) -> None:
        reached.append(True)
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    wrapped = with_shutdown_route(inner, TOKEN, lambda: stopped.append(True))
    headers = [] if token is None else [(b"x-datacraft-shutdown", token.encode())]
    scope = {
        "type": "http",
        "method": method,
        "path": path,
        "headers": headers,
        "client": (client, 50000),
    }
    sent: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b""}

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)

    asyncio.run(wrapped(scope, receive, send))
    return sent[0]["status"], bool(stopped), bool(reached)


def test_the_right_token_stops_the_server() -> None:
    assert _call(SHUTDOWN_PATH) == (202, True, False)


@pytest.mark.parametrize(
    ("kwargs", "label"),
    [
        ({"token": "x" * 40}, "wrong token"),
        ({"token": None}, "no token"),
        ({"token": TOKEN[:-1]}, "shorter token"),
        ({"method": "GET"}, "GET"),
        ({"client": "192.168.0.5"}, "not loopback"),
    ],
)
def test_anything_else_on_the_shutdown_path_is_not_found(
    kwargs: dict[str, Any], label: str
) -> None:
    status, stopped, reached = _call(SHUTDOWN_PATH, **kwargs)
    assert (status, stopped, reached) == (404, False, False), label


def test_other_paths_reach_the_app() -> None:
    assert _call("/api/v1/health", method="GET") == (200, False, True)


# --- parent watch -----------------------------------------------------------------


def test_parent_watch_calls_back_once_the_parent_is_gone() -> None:
    alive = threading.Event()
    alive.set()
    gone = threading.Event()
    watch_parent(1234, gone.set, alive=lambda _pid: alive.is_set(), poll_seconds=0.01)
    time.sleep(0.05)
    assert not gone.is_set()
    alive.clear()
    assert gone.wait(2)


# --- storage lock -----------------------------------------------------------------


def test_storage_lock_is_held_by_one_holder(tmp_path: Path) -> None:
    first = lock_storage(tmp_path / "storage")
    assert first is not None
    try:
        assert lock_storage(tmp_path / "storage") is None
    finally:
        first.close()
    again = lock_storage(tmp_path / "storage")
    assert again is not None
    again.close()


# --- configuration ----------------------------------------------------------------


def _env(tmp_path: Path, **overrides: str) -> dict[str, str]:
    env = {
        "DATACRAFT_PORT": "8210",
        "DATACRAFT_PARENT_PID": str(os.getpid()),
        "DATACRAFT_SHUTDOWN_TOKEN": TOKEN,
        "DATACRAFT_STORAGE_DIR": str(tmp_path / "storage"),
        "DATACRAFT_AI_RELAY_URL": "http://127.0.0.1:8211",
        "DATACRAFT_MEMORY_LIMIT_MB": "4096",
    }
    env.update(overrides)
    return {key: value for key, value in env.items() if value != "-"}


def test_config_reads_the_desktop_environment(tmp_path: Path) -> None:
    config = RunConfig("api", _env(tmp_path))
    assert (config.port, config.memory_limit_mb, config.storage_dir) == (
        8210,
        4096,
        tmp_path / "storage",
    )
    relay = RunConfig("relay", _env(tmp_path, DATACRAFT_STORAGE_DIR="-"))
    assert relay.storage_dir is None


@pytest.mark.parametrize(
    "overrides",
    [
        {"DATACRAFT_PORT": "80"},
        {"DATACRAFT_PORT": "-"},
        {"DATACRAFT_PARENT_PID": "abc"},
        {"DATACRAFT_SHUTDOWN_TOKEN": "short"},
        {"DATACRAFT_SHUTDOWN_TOKEN": "-"},
        {"DATACRAFT_STORAGE_DIR": "relative/storage"},
        {"DATACRAFT_STORAGE_DIR": "-"},
        {"DATACRAFT_MEMORY_LIMIT_MB": "10"},
        {"DATACRAFT_AI_RELAY_URL": "http://ai-relay:8100"},
    ],
)
def test_config_refuses_a_bad_environment(tmp_path: Path, overrides: dict[str, str]) -> None:
    with pytest.raises(ConfigError):
        RunConfig("api", _env(tmp_path, **overrides))


def test_config_refuses_an_unknown_role(tmp_path: Path) -> None:
    with pytest.raises(ConfigError):
        RunConfig("web", _env(tmp_path))


@pytest.mark.parametrize(
    "url", ["http://127.0.0.1:8211", "http://localhost:8211", "http://[::1]:8211"]
)
def test_relay_url_on_this_computer_is_accepted(url: str) -> None:
    check_relay_url(url)


@pytest.mark.parametrize(
    "url",
    [
        "https://api.openai.com/v1",
        "http://ai-relay:8100",
        "http://10.0.0.2:8211",
        "http://user:pw@127.0.0.1:8211",
        "file:///etc/passwd",
        "",
    ],
)
def test_relay_url_elsewhere_is_refused(url: str) -> None:
    with pytest.raises(ConfigError):
        check_relay_url(url)


# --- relay token ------------------------------------------------------------------


def _relay_client(token: str | None) -> TestClient:
    settings = RelaySettings(
        _env_file=None,
        OPENAI_API_KEY=None,
        relay_token=token,
        allowed_hosts="127.0.0.1:8211",
    )
    return TestClient(create_relay_app(settings), base_url="http://127.0.0.1:8211")


def test_relay_with_a_token_refuses_calls_without_it() -> None:
    client = _relay_client(TOKEN)
    assert client.get("/v1/status").status_code == 403
    assert client.get("/v1/status", headers={RELAY_TOKEN_HEADER: "nope"}).status_code == 403
    assert client.get("/v1/status", headers={RELAY_TOKEN_HEADER: TOKEN}).status_code == 200


def test_relay_without_a_token_works_as_before() -> None:
    assert _relay_client(None).get("/v1/status").status_code == 200


def test_the_api_sends_the_relay_token() -> None:
    seen: list[str | None] = []

    def fake(request: httpx2.Request) -> httpx2.Response:
        seen.append(request.headers.get(RELAY_TOKEN_HEADER))
        return httpx2.Response(200, json={"configured": False, "model": None})

    transport = httpx2.MockTransport(fake)
    RelayClient("http://127.0.0.1:8211", 5, transport=transport, token=TOKEN).status()
    RelayClient("http://ai-relay:8100", 5, transport=transport).status()
    assert seen == [TOKEN, None]


# --- the real process -------------------------------------------------------------


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _start(tmp_path: Path, port: int, parent_pid: int) -> subprocess.Popen[bytes]:
    env = {
        **{key: value for key, value in os.environ.items() if not key.startswith("DATACRAFT_")},
        **_env(tmp_path, DATACRAFT_PORT=str(port), DATACRAFT_PARENT_PID=str(parent_pid)),
        "DATACRAFT_ALLOWED_HOSTS": f"localhost:{port + 1},127.0.0.1:{port + 1}",
        "DATACRAFT_INTERNAL_HOSTS": f"127.0.0.1:{port},localhost:{port}",
    }
    return subprocess.Popen(
        [sys.executable, "-m", "app.local_server", "api"],
        cwd=API_DIR,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )


def _wait_healthy(port: int, process: subprocess.Popen[bytes]) -> None:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        assert process.poll() is None, process.stderr.read() if process.stderr else b""
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/health", timeout=2) as r:
                if r.status == 200:
                    return
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            time.sleep(0.2)
    pytest.fail("the API did not answer in time")


def _shutdown(port: int, token: str) -> int:
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}{SHUTDOWN_PATH}",
        method="POST",
        headers={"X-DataCraft-Shutdown": token},
    )
    try:
        with urllib.request.urlopen(request, timeout=5) as response:  # noqa: S310
            return int(response.status)
    except urllib.error.HTTPError as error:
        return int(error.code)


def test_the_api_process_runs_locks_and_stops_on_request(tmp_path: Path) -> None:
    port = _free_port()
    process = _start(tmp_path, port, os.getpid())
    try:
        _wait_healthy(port, process)
        # A second API on the same storage folder refuses to start.
        second = _start(tmp_path, _free_port(), os.getpid())
        assert second.wait(60) == EXIT_LOCKED
        # The wrong token changes nothing.
        assert _shutdown(port, "x" * 40) == 404
        assert process.poll() is None
        assert _shutdown(port, TOKEN) == 202
        assert process.wait(30) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    assert (tmp_path / "storage" / "metadata.sqlite").is_file()


def test_the_api_process_stops_when_its_parent_is_gone(tmp_path: Path) -> None:
    parent = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
    port = _free_port()
    process = _start(tmp_path, port, parent.pid)
    try:
        _wait_healthy(port, process)
        parent.kill()
        parent.wait()
        assert process.wait(30) == 0
    finally:
        for proc in (parent, process):
            if proc.poll() is None:
                proc.kill()
                proc.wait()


def test_a_bad_environment_exits_with_its_own_code(tmp_path: Path) -> None:
    env = {key: value for key, value in os.environ.items() if not key.startswith("DATACRAFT_")}
    result = subprocess.run(
        [sys.executable, "-m", "app.local_server", "api"],
        cwd=API_DIR,
        env=env,
        capture_output=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == EXIT_BAD_CONFIG
    assert b"DATACRAFT_PORT" in result.stderr
