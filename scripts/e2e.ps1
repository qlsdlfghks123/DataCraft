# Runs the Playwright end-to-end tests against a disposable stack.
#
#   powershell -ExecutionPolicy Bypass -File scripts/e2e.ps1
#
# A separate Compose project (datacraft-e2e, port 3100, its own volume) is
# built, tested and removed again. The normal stack on port 3000 and its data
# volume are never touched. Pass -Keep to leave the test stack running.
#
# The test stack runs without the optional AI assistant, whatever .env or the
# calling shell says (COMPOSE_PROFILES=ai would add a relay holding the real
# key). assistant.spec.ts is skipped here; release-check.ps1 runs it against
# a fake OpenAI server.
param(
    [int]$Port = 3100,
    [switch]$Keep
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = 'datacraft-e2e'
$env:WEB_PORT = "$Port"
$env:DOCKER_CLI_HINTS = 'false'
# An environment value overrides COMPOSE_PROFILES in .env, and a profile that
# no service uses enables nothing. Both variables are put back at the end.
$previousProfiles = $env:COMPOSE_PROFILES
$previousAiSpec = $env:DATACRAFT_E2E_AI
$env:COMPOSE_PROFILES = 'e2e-check'
Remove-Item Env:DATACRAFT_E2E_AI -ErrorAction SilentlyContinue
# 'down' with the AI profile and its test overlay, so that a relay or fake
# OpenAI server left behind by an earlier AI run is removed as well.
$down = @('-p', $project, '-f', (Join-Path $root 'compose.yaml'), '-f', (Join-Path $root 'tests/e2e/ai.compose.yaml'), '--profile', 'ai', 'down', '-v')
$exitCode = 1

function Restore-Variable([string]$name, $value) {
    # Puts an environment variable back as it was before this script.
    if ($null -eq $value) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
    else { Set-Item -Path "Env:$name" -Value $value }
}

Push-Location $root
try {
    # Start from an empty test volume, also if an earlier run left one behind.
    # (Windows PowerShell 5.1 turns redirected native stderr into errors under 'Stop'.)
    $ErrorActionPreference = 'Continue'
    & docker compose @down 2>&1 | Out-Null
    & docker volume rm "${project}_datacraft_storage" 2>&1 | Out-Null
    $ErrorActionPreference = 'Stop'
    & docker compose -p $project up --build -d | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'docker compose up failed' }

    $healthy = $false
    foreach ($attempt in 1..60) {
        $state = (& docker compose -p $project ps --format '{{.Service}}={{.Health}}') -join ' '
        if ($state -match 'api=healthy' -and $state -match 'web=healthy') { $healthy = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $healthy) { throw 'the test stack did not become healthy' }

    Push-Location (Join-Path $root 'tests/e2e')
    try {
        $env:E2E_BASE_URL = "http://127.0.0.1:$Port"
        & npx --no-install playwright test
        $exitCode = $LASTEXITCODE
    }
    finally { Pop-Location }
}
finally {
    if (-not $Keep) {
        # Removes only the disposable test project and its own volume.
        & docker compose @down | Out-Null
    }
    Remove-Item Env:WEB_PORT -ErrorAction SilentlyContinue
    Remove-Item Env:E2E_BASE_URL -ErrorAction SilentlyContinue
    Restore-Variable 'COMPOSE_PROFILES' $previousProfiles
    Restore-Variable 'DATACRAFT_E2E_AI' $previousAiSpec
    Pop-Location
}
exit $exitCode
