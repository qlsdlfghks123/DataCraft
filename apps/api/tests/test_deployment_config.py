"""The Compose file passes every documented setting to the API container.

Only Docker Compose reads `.env`: a `DATACRAFT_*` value reaches the API only
when `compose.yaml` forwards it as `${NAME:-default}`. A setting documented in
`.env.example` but not forwarded would be silently ignored, while the settings
screen keeps showing the default.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.ai_relay.config import RelaySettings
from app.core.config import Settings

ROOT = Path(__file__).resolve().parents[3]
COMPOSE = ROOT / "compose.yaml"
ENV_EXAMPLE = ROOT / ".env.example"

# Set by compose.yaml itself (the volume path, Host / Origin values derived from
# WEB_PORT, the internal service names), never read from `.env`.
FIXED = {
    "DATACRAFT_STORAGE_DIR",
    "DATACRAFT_ALLOWED_HOSTS",
    "DATACRAFT_INTERNAL_HOSTS",
    "DATACRAFT_AI_RELAY_URL",
}
# Read by the desktop app on this computer (its Docker mode, ADR-033/035), not by any service.
LAUNCHER = {"DATACRAFT_CLOSE_MODE"}
REFERENCE = re.compile(r'"?\$\{([A-Z][A-Z0-9_]*):-([^}]*)\}"?')


def service_block(name: str) -> str:
    """Text of one service under `services:` (from its header to the next service)."""
    text = COMPOSE.read_text(encoding="utf-8")
    services = text.split("\nservices:\n", 1)[1].split("\nnetworks:\n", 1)[0]
    match = re.search(rf"^  {re.escape(name)}:\n(.*?)(?=^  \S|\Z)", services, re.M | re.S)
    assert match is not None, f"service {name} not found in compose.yaml"
    return match[1]


def service_names() -> list[str]:
    text = COMPOSE.read_text(encoding="utf-8")
    services = text.split("\nservices:\n", 1)[1].split("\nnetworks:\n", 1)[0]
    return re.findall(r"^  ([a-z][a-z0-9_-]*):\n", services, re.M)


def service_networks(name: str) -> set[str]:
    match = re.search(r"^    networks:\n((?:      - .+\n)+)", service_block(name), re.M)
    assert match is not None, f"{name} lists no networks"
    return {line.strip().removeprefix("- ").strip() for line in match[1].splitlines()}


def network_block(name: str) -> str:
    text = COMPOSE.read_text(encoding="utf-8")
    networks = text.split("\nnetworks:\n", 1)[1].split("\nvolumes:\n", 1)[0]
    match = re.search(rf"^  {re.escape(name)}:(.*?)(?=^  \S|\Z)", networks, re.M | re.S)
    assert match is not None, f"network {name} not found in compose.yaml"
    return match[1]


def is_relay_variable(name: str) -> bool:
    return (
        name.startswith("DATACRAFT_AI_")
        and name.removeprefix("DATACRAFT_AI_").lower() in RelaySettings.model_fields
    )


def example_values() -> dict[str, str]:
    """`NAME=value` lines of .env.example (comments skipped)."""
    values: dict[str, str] = {}
    for line in ENV_EXAMPLE.read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([A-Z][A-Z0-9_]*)=(.*)", line.strip())
        if match:
            values[match[1]] = match[2]
    return values


def api_environment() -> dict[str, str]:
    """`DATACRAFT_*` entries of the api service: name -> value as written."""
    return _environment(service_block("api"))


def relay_environment() -> dict[str, str]:
    """`DATACRAFT_*` entries of the ai-relay service: name -> value as written."""
    return _environment(service_block("ai-relay"))


def _environment(block: str) -> dict[str, str]:
    return dict(re.findall(r"^\s+(DATACRAFT_[A-Z0-9_]+):\s*(.+?)\s*$", block, re.MULTILINE))


def field_name(variable: str) -> str:
    return variable.removeprefix("DATACRAFT_").lower()


def test_every_documented_setting_is_forwarded_with_its_documented_default() -> None:
    environment = api_environment()
    documented = {
        name: value
        for name, value in example_values().items()
        if name.startswith("DATACRAFT_")
        and name not in FIXED | LAUNCHER
        and not is_relay_variable(name)
    }
    assert documented, ".env.example lists no settings"
    for name, example in documented.items():
        assert name in environment, f"{name} is documented but compose.yaml does not pass it"
        reference = REFERENCE.fullmatch(environment[name])
        assert reference is not None, f"{name} is not read from .env: {environment[name]}"
        assert reference[1] == name, f"{name} reads ${{{reference[1]}}}"
        assert reference[2] == example, f"{name}: compose default {reference[2]} != {example}"


@pytest.mark.parametrize("name", sorted(api_environment()))
def test_forwarded_settings_exist_and_defaults_match_the_api(name: str) -> None:
    field = field_name(name)
    assert field in Settings.model_fields, f"{name} is not an API setting"
    reference = REFERENCE.fullmatch(api_environment()[name])
    if reference is None:
        assert name in FIXED, f"{name} has a fixed value but is not listed as fixed"
        return
    parsed = getattr(Settings.model_validate({field: reference[2]}), field)
    assert parsed == Settings.model_fields[field].default


def test_other_documented_values_are_read_by_compose() -> None:
    compose = COMPOSE.read_text(encoding="utf-8")
    for name, example in example_values().items():
        if name.startswith("DATACRAFT_"):
            continue
        assert f"${{{name}:-{example}}}" in compose, f"{name}={example} is not used by compose.yaml"


def test_fixed_settings_are_not_offered_in_env_example() -> None:
    # Offering them would suggest that changing them in .env has an effect.
    assert FIXED.isdisjoint(example_values())


# --- optional AI relay (ADR-020) ---

RELAY_FORWARDED = {
    "DATACRAFT_AI_MODEL",
    "DATACRAFT_AI_MAX_OUTPUT_TOKENS",
    "DATACRAFT_AI_UPSTREAM_TIMEOUT_SECONDS",
}


def test_the_block_helpers_see_every_service() -> None:
    # A new service must be added to the checks above, not silently skipped.
    assert set(service_names()) == {"api", "web", "ai-relay"}


def test_relay_runs_only_in_the_ai_profile() -> None:
    assert re.search(r'^    profiles: \["ai"\]$', service_block("ai-relay"), re.M)
    for name in service_names():
        if name != "ai-relay":
            assert "profiles:" not in service_block(name), f"{name} must always start"


def test_api_does_not_depend_on_the_relay() -> None:
    # The relay is profiled; the api must start and work without it.
    assert "ai-relay" not in service_block("api").replace("http://ai-relay:8100", "")
    assert "depends_on" not in service_block("api")


def test_relay_has_no_volume_and_is_locked_down() -> None:
    block = service_block("ai-relay")
    assert not re.search(r"^    volumes:", block, re.M)
    assert not re.search(r"^    (build|ports):", block, re.M)
    # The api image declares VOLUME paths; Docker would attach a persistent
    # anonymous volume to each one unless a tmpfs covers it.
    dockerfile = (ROOT / "apps" / "api" / "Dockerfile").read_text(encoding="utf-8")
    declared: list[str] = []
    for match in re.finditer(r"^VOLUME\s+(.+)$", dockerfile, re.M):
        declared += re.findall(r'"([^"]+)"', match[1]) or match[1].split()
    assert declared, "expected the api Dockerfile to declare a VOLUME"
    tmpfs_block = re.search(r"^    tmpfs:\n((?:      .+\n)+)", block, re.M)
    assert tmpfs_block is not None
    tmpfs_paths = {
        line.strip().removeprefix("- ").split(":")[0]
        for line in tmpfs_block[1].splitlines()
        if line.strip().startswith("- ")
    }
    for path in declared:
        assert path in tmpfs_paths, f"VOLUME {path} is not covered by a relay tmpfs"
    assert re.search(r"^    read_only: true$", block, re.M)
    assert re.search(r"^    cap_drop:\n      - ALL$", block, re.M)
    assert "no-new-privileges:true" in block
    assert re.search(r"^    mem_limit: 256m$", block, re.M)
    flat = re.sub(r'[\s",\[\]]+', " ", block)
    assert (
        "uvicorn app.ai_relay.main:app --host 0.0.0.0 --port 8100 --workers 1"
        " --no-server-header --no-access-log"
    ) in flat


def test_only_the_relay_reaches_the_internet() -> None:
    users = {name for name in service_names() if "ai_egress" in service_block(name)}
    assert users == {"ai-relay"}
    assert service_networks("api") == {"backend", "ai_link"}
    assert service_networks("ai-relay") == {"ai_link", "ai_egress"}
    assert "backend" not in service_networks("ai-relay")
    assert "ai_link" not in service_block("web")
    assert re.search(r"^\s+internal: true$", network_block("ai_link"), re.M)
    assert not re.search(r"internal:\s*true", network_block("ai_egress"))


def test_openai_key_is_passed_to_the_relay_only() -> None:
    holders = {name for name in service_names() if "OPENAI_API_KEY" in service_block(name)}
    assert holders == {"ai-relay"}
    assert "OPENAI_API_KEY: ${OPENAI_API_KEY:-}" in service_block("ai-relay")


def test_relay_settings_match_env_example_and_compose() -> None:
    environment = relay_environment()
    example = example_values()
    for name in sorted(RELAY_FORWARDED):
        assert name in example, f"{name} is not documented in .env.example"
        assert name in environment, f"{name} is not passed to the relay"
        reference = REFERENCE.fullmatch(environment[name])
        assert reference is not None, f"{name} is not read from .env: {environment[name]}"
        assert reference[1] == name
        field = name.removeprefix("DATACRAFT_AI_").lower()
        default = RelaySettings.model_fields[field].default
        for label, raw in (("compose", reference[2]), (".env.example", example[name])):
            parsed = getattr(RelaySettings.model_validate({field: raw}), field)
            assert parsed == default, f"{name}: {label} value {raw} != relay default {default}"
    # Not offered in .env.example and not read from it: base_url is a test-only
    # override, allowed_hosts is fixed by the default.
    for name in ("DATACRAFT_AI_BASE_URL", "DATACRAFT_AI_ALLOWED_HOSTS"):
        assert name not in example
        assert name not in environment


def test_relay_variables_are_documented_without_a_key_value() -> None:
    text = ENV_EXAMPLE.read_text(encoding="utf-8")
    assert "# COMPOSE_PROFILES=ai" in text
    assert re.search(r"^# OPENAI_API_KEY=$", text, re.M)
    values = example_values()
    assert "OPENAI_API_KEY" not in values
    assert "COMPOSE_PROFILES" not in values


def test_api_receives_the_relay_url_as_a_fixed_value() -> None:
    environment = api_environment()
    assert environment["DATACRAFT_AI_RELAY_URL"] == "http://ai-relay:8100"
    assert Settings().ai_relay_url == "http://ai-relay:8100"
