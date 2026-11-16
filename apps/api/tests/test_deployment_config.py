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

from app.core.config import Settings

ROOT = Path(__file__).resolve().parents[3]
COMPOSE = ROOT / "compose.yaml"
ENV_EXAMPLE = ROOT / ".env.example"

# Set by compose.yaml itself (the volume path, Host / Origin values derived from
# WEB_PORT, the internal service name), never read from `.env`.
FIXED = {"DATACRAFT_STORAGE_DIR", "DATACRAFT_ALLOWED_HOSTS", "DATACRAFT_INTERNAL_HOSTS"}
REFERENCE = re.compile(r'"?\$\{([A-Z][A-Z0-9_]*):-([^}]*)\}"?')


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
    text = COMPOSE.read_text(encoding="utf-8")
    return dict(re.findall(r"^\s+(DATACRAFT_[A-Z0-9_]+):\s*(.+?)\s*$", text, re.MULTILINE))


def field_name(variable: str) -> str:
    return variable.removeprefix("DATACRAFT_").lower()


def test_every_documented_setting_is_forwarded_with_its_documented_default() -> None:
    environment = api_environment()
    documented = {
        name: value
        for name, value in example_values().items()
        if name.startswith("DATACRAFT_") and name not in FIXED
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
