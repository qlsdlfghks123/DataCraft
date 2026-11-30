"""Runs the API or the AI relay as a plain process of the desktop app (ADR-036).

    python -B -E -s -X utf8 -m app.local_server api
    python -B -E -s -X utf8 -m app.local_server relay

Without Docker there is no container to stop the process, cap its memory or
keep a second copy away from the data, so this runner does those jobs:

* It listens on ``127.0.0.1`` only, on ``DATACRAFT_PORT``.
* ``POST /_local/shutdown`` with the run's ``X-DataCraft-Shutdown`` token stops
  the server the same way Ctrl+C would (running jobs are recorded as
  interrupted and both stores are closed). Windows has no gentle signal a
  parent can send, and killing the process could cut DuckDB off mid-write.
* It stops by itself when the process ``DATACRAFT_PARENT_PID`` ends, so a
  crashed or killed desktop app never leaves it running.
* On Windows it puts itself in a Job Object with a memory ceiling of
  ``DATACRAFT_MEMORY_LIMIT_MB`` (the container's ``mem_limit``). Going over it
  fails the allocation, the process ends and the desktop app starts it again;
  unfinished work is cleaned up at startup as before.
* The API holds a lock file in the storage folder for as long as it runs, so a
  second API can never open the same DuckDB file (ADR-004).
* The API may call out only to a relay on this computer.

The runner reads only environment variables set by the desktop app; nothing
here is used by the Docker images.
"""

from __future__ import annotations

import ctypes
import hmac
import ipaddress
import os
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import IO, Any
from urllib.parse import urlsplit

SHUTDOWN_PATH = "/_local/shutdown"
SHUTDOWN_HEADER = b"x-datacraft-shutdown"
LOCK_FILENAME = ".datacraft.lock"
PARENT_POLL_SECONDS = 2.0
LOOPBACK = "127.0.0.1"

# Exit codes the desktop app tells apart (anything else is a crash).
EXIT_BAD_CONFIG = 2
EXIT_LOCKED = 3

ASGIApp = Callable[..., Any]


class ConfigError(Exception):
    """The environment the desktop app passed is not usable."""


def _kernel32() -> Any:
    """Windows only: the kernel32 functions the runner calls, with their C types.

    Without ``argtypes`` ctypes passes a Python int as a C int, which a 64-bit
    handle (such as GetCurrentProcess's pseudo handle -1) does not fit.
    """
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined,unused-ignore]
    handle, dword, boolean = wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL
    signatures: dict[str, tuple[list[Any], Any]] = {
        "OpenProcess": ([dword, boolean, dword], handle),
        "WaitForSingleObject": ([handle, dword], dword),
        "CloseHandle": ([handle], boolean),
        "GetCurrentProcess": ([], handle),
        "CreateJobObjectW": ([ctypes.c_void_p, wintypes.LPCWSTR], handle),
        "SetInformationJobObject": ([handle, ctypes.c_int, ctypes.c_void_p, dword], boolean),
        "AssignProcessToJobObject": ([handle, handle], boolean),
    }
    for name, (argtypes, restype) in signatures.items():
        function = getattr(kernel32, name)
        function.argtypes = argtypes
        function.restype = restype
    return kernel32


# --- shutdown request ----------------------------------------------------------


def with_shutdown_route(app: ASGIApp, token: str, request_stop: Callable[[], None]) -> ASGIApp:
    """Wrap ``app`` so that ``POST /_local/shutdown`` with ``token`` stops the server.

    It sits outside the app's own request guard: the caller is the desktop
    app, not a page, and the random per-run token is the only credential. A
    wrong or missing token gets the same 404 as any unknown path.
    """
    expected = token.encode()

    async def wrapped(scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] == "http" and scope.get("path") == SHUTDOWN_PATH:
            given = b""
            for name, value in scope.get("headers", []):
                if name == SHUTDOWN_HEADER:
                    given = value
            client = scope.get("client") or ("", 0)
            if (
                scope.get("method") == "POST"
                and client[0] == LOOPBACK
                and hmac.compare_digest(given, expected)
            ):
                await _respond(send, 202)
                request_stop()
                return
            await _respond(send, 404)
            return
        await app(scope, receive, send)

    return wrapped


async def _respond(send: Any, status: int) -> None:
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [(b"content-length", b"0"), (b"cache-control", b"no-store")],
        }
    )
    await send({"type": "http.response.body", "body": b""})


# --- parent watch --------------------------------------------------------------


def _pid_alive_posix(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def watch_parent(
    pid: int,
    on_gone: Callable[[], None],
    *,
    alive: Callable[[int], bool] | None = None,
    poll_seconds: float = PARENT_POLL_SECONDS,
) -> threading.Thread:
    """Call ``on_gone`` once the process ``pid`` has ended (checked in a daemon thread)."""

    def wait_windows() -> None:
        kernel32 = _kernel32()
        synchronize = 0x00100000
        handle = kernel32.OpenProcess(synchronize, False, pid)
        if not handle:
            # Already gone (or never ours to see).
            on_gone()
            return
        try:
            kernel32.WaitForSingleObject(handle, 0xFFFFFFFF)
        finally:
            kernel32.CloseHandle(handle)
        on_gone()

    def poll() -> None:
        check = alive or _pid_alive_posix
        while check(pid):
            time.sleep(poll_seconds)
        on_gone()

    target = wait_windows if sys.platform == "win32" and alive is None else poll
    thread = threading.Thread(target=target, name="parent-watch", daemon=True)
    thread.start()
    return thread


# --- memory ceiling (Windows Job Object) ---------------------------------------


def limit_memory(limit_mb: int) -> bool:
    """Cap this process's committed memory at ``limit_mb``; ``False`` where unsupported."""
    if sys.platform != "win32" or limit_mb <= 0:
        return False
    from ctypes import wintypes

    class IoCounters(ctypes.Structure):
        _fields_ = [(name, ctypes.c_ulonglong) for name in (
            "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
            "ReadTransferCount", "WriteTransferCount", "OtherTransferCount",
        )]  # fmt: skip

    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_longlong),
            ("PerJobUserTimeLimit", ctypes.c_longlong),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", BasicLimits),
            ("IoInfo", IoCounters),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    job_object_limit_process_memory = 0x00000100
    job_object_extended_limit_information = 9
    kernel32 = _kernel32()
    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        return False
    info = ExtendedLimits()
    info.BasicLimitInformation.LimitFlags = job_object_limit_process_memory
    info.ProcessMemoryLimit = limit_mb * 1024 * 1024
    if not kernel32.SetInformationJobObject(
        job, job_object_extended_limit_information, ctypes.byref(info), ctypes.sizeof(info)
    ):
        kernel32.CloseHandle(job)
        return False
    # The job handle stays open for the life of the process on purpose.
    return bool(kernel32.AssignProcessToJobObject(job, kernel32.GetCurrentProcess()))


# --- storage lock ----------------------------------------------------------------


def lock_storage(storage_dir: Path) -> IO[bytes] | None:
    """Hold an exclusive lock on the storage folder; ``None`` when another process has it.

    The returned file must stay open: the lock ends when it is closed or the
    process ends, so a crash never leaves a stale lock behind.
    """
    storage_dir.mkdir(parents=True, exist_ok=True)
    handle = open(storage_dir / LOCK_FILENAME, "a+b")  # noqa: SIM115 - held for the process
    try:
        if sys.platform == "win32":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


# --- configuration ---------------------------------------------------------------


def _required_int(env: dict[str, str], name: str, low: int, high: int) -> int:
    raw = env.get(name, "").strip()
    try:
        value = int(raw)
    except ValueError:
        raise ConfigError(f"{name} must be a whole number") from None
    if not low <= value <= high:
        raise ConfigError(f"{name} must be between {low} and {high}")
    return value


def check_relay_url(url: str) -> None:
    """The API may reach out only to a relay on this computer."""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    loopback = host == "localhost"
    if not loopback:
        try:
            loopback = ipaddress.ip_address(host).is_loopback
        except ValueError:
            loopback = False
    if parts.scheme != "http" or not loopback or parts.username or parts.password:
        raise ConfigError("DATACRAFT_AI_RELAY_URL must be an http address on this computer")


class RunConfig:
    def __init__(self, role: str, env: dict[str, str]) -> None:
        if role not in {"api", "relay"}:
            raise ConfigError("the role must be 'api' or 'relay'")
        self.role = role
        self.port = _required_int(env, "DATACRAFT_PORT", 1024, 65535)
        self.parent_pid = _required_int(env, "DATACRAFT_PARENT_PID", 1, 2**31 - 1)
        token = env.get("DATACRAFT_SHUTDOWN_TOKEN", "")
        if len(token) < 32:
            raise ConfigError("DATACRAFT_SHUTDOWN_TOKEN must be set (32 characters or more)")
        self.shutdown_token = token
        limit = env.get("DATACRAFT_MEMORY_LIMIT_MB", "").strip()
        self.memory_limit_mb = (
            _required_int(env, "DATACRAFT_MEMORY_LIMIT_MB", 256, 1 << 20) if limit else 0
        )
        if role == "api":
            storage = env.get("DATACRAFT_STORAGE_DIR", "").strip()
            if not storage or not Path(storage).is_absolute():
                raise ConfigError("DATACRAFT_STORAGE_DIR must be an absolute folder path")
            self.storage_dir: Path | None = Path(storage)
            check_relay_url(env.get("DATACRAFT_AI_RELAY_URL", ""))
        else:
            self.storage_dir = None


# --- running ---------------------------------------------------------------------


def _load_app(role: str) -> ASGIApp:
    # Imported only now: building the app reads the environment.
    if role == "api":
        from app.main import app as api_app

        return api_app
    from app.ai_relay.main import app as relay_app

    return relay_app


def run(role: str, env: dict[str, str] | None = None) -> int:
    import uvicorn

    try:
        config = RunConfig(role, dict(os.environ if env is None else env))
    except ConfigError as error:
        print(f"datacraft local server: {error}", file=sys.stderr)
        return EXIT_BAD_CONFIG

    if config.memory_limit_mb:
        try:
            limited = limit_memory(config.memory_limit_mb)
        except (OSError, ctypes.ArgumentError, AttributeError) as error:
            limited = False
            print(f"datacraft local server: {error!r}", file=sys.stderr)
        if not limited and sys.platform == "win32":
            print("datacraft local server: the memory limit could not be set", file=sys.stderr)

    lock = None
    if config.storage_dir is not None:
        lock = lock_storage(config.storage_dir)
        if lock is None:
            print("datacraft local server: the storage folder is in use", file=sys.stderr)
            return EXIT_LOCKED

    server: uvicorn.Server | None = None

    def request_stop() -> None:
        if server is not None:
            server.should_exit = True

    app = with_shutdown_route(_load_app(role), config.shutdown_token, request_stop)
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host=LOOPBACK,
            port=config.port,
            workers=1,
            # The app writes its own access log with the route path only.
            access_log=False,
            server_header=False,
            date_header=False,
            lifespan="on",
            log_config=None,
        )
    )
    watch_parent(config.parent_pid, request_stop)
    try:
        server.run()
    finally:
        if lock is not None:
            lock.close()
    return 0 if server.started else 1


def main() -> None:
    role = sys.argv[1] if len(sys.argv) > 1 else ""
    sys.exit(run(role))


if __name__ == "__main__":
    main()
