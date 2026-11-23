# Release check: the PRD demo end to end, offline, across a restart; then the
# optional AI assistant against a fake OpenAI server.
#
#   powershell -ExecutionPolicy Bypass -File scripts/release-check.ps1
#
# Uses only the disposable Compose project datacraft-e2e (port 3100, its own
# volume); the normal stack on port 3000 and its data are never touched.
#
# 1. Start the test stack with tests/e2e/offline.compose.yaml: neither
#    container can resolve or reach anything on the internet (the API's
#    network is internal anyway), only 127.0.0.1:<port> is published. The AI
#    profile is off, so this is the stack without the assistant.
# 2. Prove it: lookups and connections to the internet fail from both
#    containers.
# 3. Run every Playwright spec, including the PRD demo (demo.spec.ts), whose
#    browser also refuses any request that is not to the app itself.
# 4. Restart the stack (docker compose restart) and run
#    demo-after-restart.spec.ts against the same data.
# 5. Check health and storage consistency.
# 6. The AI assistant (ADR-020): start the stack again from an empty volume
#    with the profile ai and tests/e2e/ai.compose.yaml, whose relay holds a
#    test key and talks to a fake OpenAI server (tests/e2e/fake-openai)
#    instead of OpenAI. Prove that the API still has no way out and cannot
#    reach the relay's outbound network, that the web server cannot reach
#    the relay, that only the relay holds the key, and that the relay has no
#    volume and a read-only file system; then run assistant.spec.ts and check
#    that no log holds a question or the key. Remove the test stack (with the
#    profile: a plain 'down' would leave the relay running).
param(
    [int]$Port = 3100,
    [switch]$Keep
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = 'datacraft-e2e'
$env:WEB_PORT = "$Port"
$env:DOCKER_CLI_HINTS = 'false'
# Profiles come from this script only: COMPOSE_PROFILES=ai in .env or in the
# calling shell must not add the relay (and a real key) to stages 1-5. A
# profile that no service uses enables nothing; '--profile ai' adds to it.
# Both variables are put back as they were at the end.
$previousProfiles = $env:COMPOSE_PROFILES
$previousAiSpec = $env:DATACRAFT_E2E_AI
$env:COMPOSE_PROFILES = 'release-check'
# assistant.spec.ts runs in stage 6 only, never on the stack without the assistant.
Remove-Item Env:DATACRAFT_E2E_AI -ErrorAction SilentlyContinue
$compose = @('-p', $project, '-f', (Join-Path $root 'compose.yaml'), '-f', (Join-Path $root 'tests/e2e/offline.compose.yaml'))
# The same stack with the assistant on (stage 6). Every 'down' uses it, so a
# relay left behind by an earlier run is removed too.
$aiCompose = $compose + @('-f', (Join-Path $root 'tests/e2e/ai.compose.yaml'), '--profile', 'ai')
$failures = New-Object System.Collections.Generic.List[string]

function Remove-TestVolume {
    # Only the disposable test project's volume, by its fixed name.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & docker volume rm "${project}_datacraft_storage" 2>&1 | Out-Null
    $ErrorActionPreference = $previous
}

function Check([bool]$condition, [string]$message) {
    if ($condition) { Write-Host "PASS  $message" } else { Write-Host "FAIL  $message"; $failures.Add($message) }
}

function Wait-Healthy([string[]]$arguments = $compose, [string[]]$services = @('api', 'web')) {
    foreach ($attempt in 1..90) {
        $state = @(& docker compose @arguments ps --format '{{.Service}}={{.Health}}')
        $healthy = @($services | Where-Object { $state -contains "$_=healthy" })
        if ($healthy.Count -eq $services.Count) { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

function Invoke-Quiet([scriptblock]$block) {
    # Windows PowerShell 5.1 turns native stderr into errors under 'Stop'.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $block 2>&1 | Out-Null; return $LASTEXITCODE }
    finally { $ErrorActionPreference = $previous }
}

function Invoke-Playwright([hashtable]$environment, [string[]]$arguments) {
    Push-Location (Join-Path $root 'tests/e2e')
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $env:E2E_BASE_URL = "http://127.0.0.1:$Port"
        foreach ($key in $environment.Keys) { Set-Item -Path "Env:$key" -Value $environment[$key] }
        # Shown on the console, not returned: only the exit code is the result.
        & npx --no-install playwright test @arguments | Out-Host
        return $LASTEXITCODE
    }
    finally {
        foreach ($key in $environment.Keys) { Remove-Item -Path "Env:$key" -ErrorAction SilentlyContinue }
        $ErrorActionPreference = $previous
        Pop-Location
    }
}

function Invoke-SmokeTest {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'smoke-test.ps1') -WebPort $Port -Project $project | Out-Host
        return $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $previous }
}

function Restore-Variable([string]$name, $value) {
    # Puts an environment variable back as it was before this script.
    if ($null -eq $value) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
    else { Set-Item -Path "Env:$name" -Value $value }
}

function Get-ContainerId([string[]]$arguments, [string]$service) {
    return (& docker compose @arguments ps -q $service) | Select-Object -First 1
}

Push-Location $root
try {
    Invoke-Quiet { docker compose @aiCompose down -v } | Out-Null
    Remove-TestVolume
    $code = Invoke-Quiet { docker compose @compose up --build -d }
    if ($code -ne 0) { throw 'docker compose up failed' }
    Check (Wait-Healthy) 'the offline test stack is healthy'

    # --- 2. no way out ------------------------------------------------------
    $api = Get-ContainerId $compose 'api'
    $web = Get-ContainerId $compose 'web'
    $lookup = "import socket,sys`ntry:`n    socket.getaddrinfo('example.com', 443)`nexcept OSError:`n    sys.exit(1)"
    $connect = "import socket,sys`ntry:`n    socket.create_connection(('1.1.1.1', 443), timeout=3)`nexcept OSError:`n    sys.exit(1)"
    Check ((Invoke-Quiet { docker exec $api python -c $lookup }) -ne 0) 'the API cannot resolve internet names'
    Check ((Invoke-Quiet { docker exec $api python -c $connect }) -ne 0) 'the API cannot connect to the internet'
    $webFetch = "fetch('https://example.com',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0)).catch(()=>process.exit(1))"
    Check ((Invoke-Quiet { docker exec $web node -e $webFetch }) -ne 0) 'the web server cannot reach internet names'
    $published = & docker compose @compose port web 3000
    Check ($published -match "^127\.0\.0\.1:$Port$") "only 127.0.0.1:$Port is published ($published)"
    # An exposed but unpublished port is reported as ':0' (or as an error).
    $ErrorActionPreference = 'Continue'
    $apiPort = ((& docker compose @compose port api 8000 2>&1) | Out-String).Trim()
    $ErrorActionPreference = 'Stop'
    Check ($apiPort -eq '' -or $apiPort -eq ':0' -or $apiPort -match 'no port') "the API has no published port ($apiPort)"
    Check ((Invoke-SmokeTest) -eq 0) 'smoke-test.ps1 passes against the test stack'

    # --- 3. every browser test, the PRD demo included -----------------------
    $code = Invoke-Playwright @{} @()
    Check ($code -eq 0) 'all Playwright specs pass offline, including the PRD demo'

    # --- 4. restart and look again -----------------------------------------------
    $code = Invoke-Quiet { docker compose @compose restart }
    Check ($code -eq 0 -and (Wait-Healthy)) 'the stack restarted and is healthy again'
    $code = Invoke-Playwright @{ DEMO_AFTER_RESTART = '1' } @('demo-after-restart.spec.ts')
    Check ($code -eq 0) 'after the restart the demo data, pipeline, query, dashboard and export are intact'

    # --- 5. health -----------------------------------------------------------------
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/backend/health" -Headers @{ Origin = "http://127.0.0.1:$Port" } -UseBasicParsing
    Check ($health.status -eq 'ok' -and $health.checks.consistency -eq 'ok') 'health and storage consistency are ok'

    # --- 6. the AI assistant, with a fake OpenAI server -------------------------------
    Invoke-Quiet { docker compose @aiCompose down -v } | Out-Null
    Remove-TestVolume
    $code = Invoke-Quiet { docker compose @aiCompose up -d }
    if ($code -ne 0) { throw 'docker compose up with the AI profile failed' }
    Check (Wait-Healthy $aiCompose @('api', 'web', 'ai-relay', 'fake-openai')) 'the AI test stack is healthy (api, web, ai-relay, fake-openai)'
    $api = Get-ContainerId $aiCompose 'api'
    $web = Get-ContainerId $aiCompose 'web'
    $relay = Get-ContainerId $aiCompose 'ai-relay'

    # Positive controls first, so the "cannot" checks below cannot pass merely
    # because an exec or a name lookup does not work at all: the API resolves
    # and reaches the relay over ai_link, the web server reaches the API.
    $apiRelay = "import socket,sys`ntry:`n    socket.getaddrinfo('ai-relay', 8100)`n    socket.create_connection(('ai-relay', 8100), timeout=3).close()`nexcept OSError:`n    sys.exit(1)"
    Check ((Invoke-Quiet { docker exec $api python -c $apiRelay }) -eq 0) 'the API resolves and reaches the relay (ai-relay:8100)'
    $webApi = "fetch('http://api:8000/api/v1/health',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0)).catch(()=>process.exit(1))"
    Check ((Invoke-Quiet { docker exec $web node -e $webApi }) -eq 0) 'the web server reaches the API (api:8000)'
    # With offline.compose.yaml the API has no name server, so this one
    # repeats stage 2; the connection by address below needs no name.
    Check ((Invoke-Quiet { docker exec $api python -c $lookup }) -ne 0) 'with the AI profile on, the API still cannot resolve internet names'
    Check ((Invoke-Quiet { docker exec $api python -c $connect }) -ne 0) 'with the AI profile on, the API still cannot connect to the internet (1.1.1.1:443)'
    $apiFake = "import socket,sys`ntry:`n    socket.create_connection(('fake-openai', 8200), timeout=3)`nexcept OSError:`n    sys.exit(1)"
    Check ((Invoke-Quiet { docker exec $api python -c $apiFake }) -ne 0) "the API cannot reach the relay's outbound network (fake-openai:8200)"
    $webRelay = "fetch('http://ai-relay:8100/v1/status',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0)).catch(()=>process.exit(1))"
    Check ((Invoke-Quiet { docker exec $web node -e $webRelay }) -ne 0) 'the web server cannot reach the AI relay (ai-relay:8100)'
    $webFake = "fetch('http://fake-openai:8200/healthz',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0)).catch(()=>process.exit(1))"
    Check ((Invoke-Quiet { docker exec $web node -e $webFake }) -ne 0) 'the web server cannot reach the fake OpenAI server (fake-openai:8200)'
    # printenv exits 1 for an unset variable; any other code means the check itself failed.
    $code = Invoke-Quiet { docker exec $api printenv OPENAI_API_KEY }
    Check ($code -eq 1) "the API container has no OPENAI_API_KEY (printenv exit code $code)"
    $code = Invoke-Quiet { docker exec $web printenv OPENAI_API_KEY }
    Check ($code -eq 1) "the web container has no OPENAI_API_KEY (printenv exit code $code)"
    # The same command finds it in the relay (its value is never printed).
    Check ((Invoke-Quiet { docker exec $relay printenv OPENAI_API_KEY }) -eq 0) 'the relay container holds OPENAI_API_KEY'

    $mounts = ((& docker inspect --format '{{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}' $relay) -join ' ').Trim()
    $tmpfs = ((& docker inspect --format '{{range $path, $options := .HostConfig.Tmpfs}}{{$path}} {{end}}' $relay) -join ' ').Trim()
    # The tmpfs over /app/storage ties the result to the relay container (an
    # inspect of nothing would also show no mounts).
    Check ($mounts -notmatch '(volume|bind):' -and @($tmpfs -split '\s+') -contains '/app/storage') "the AI relay has no volume or bind mount, only tmpfs (mounts: '$mounts', tmpfs: '$tmpfs')"
    $readOnly = (& docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' $relay) | Select-Object -First 1
    Check ($readOnly -eq 'true') "the AI relay's root file system is read-only ($readOnly)"
    $relayHealth = (& docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' $relay) | Select-Object -First 1
    Check ($relayHealth -eq 'healthy') "the AI relay's healthcheck reports healthy ($relayHealth)"

    try {
        $status = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/backend/assistant/status" -Headers @{ Origin = "http://127.0.0.1:$Port" } -UseBasicParsing
        $assistantState = "$($status.state), model $($status.model)"
    }
    catch { $assistantState = "request failed: $($_.Exception.Message)" }
    Check ($assistantState -match '^ready,') "/backend/assistant/status is ready ($assistantState)"
    Check ((Invoke-SmokeTest) -eq 0) 'smoke-test.ps1 passes against the AI test stack'

    $code = Invoke-Playwright @{ DATACRAFT_E2E_AI = '1' } @('assistant.spec.ts')
    Check ($code -eq 0) 'assistant.spec.ts passes: SQL and pipeline proposals via the relay and the fake OpenAI server'

    $ErrorActionPreference = 'Continue'
    $appLogs = (& docker compose @aiCompose logs --no-color api web ai-relay 2>&1) | Out-String
    $fakeLogs = (& docker compose @aiCompose logs --no-color fake-openai 2>&1) | Out-String
    $ErrorActionPreference = 'Stop'
    Check ($fakeLogs -match '200 sql_answer' -and $fakeLogs -match '200 pipeline_answer') 'the answers came from the fake OpenAI server'
    # The token is in every question of assistant.spec.ts.
    Check ($appLogs -match 'ai relay generate' -and $appLogs -notmatch 'E2E-AI-QUESTION' -and $appLogs -notmatch 'test-key-not-secret') 'no question and no key in the api, web and relay logs'
}
finally {
    if (-not $Keep) { Invoke-Quiet { docker compose @aiCompose down -v } | Out-Null; Remove-TestVolume }
    Remove-Item Env:WEB_PORT -ErrorAction SilentlyContinue
    Remove-Item Env:E2E_BASE_URL -ErrorAction SilentlyContinue
    Restore-Variable 'COMPOSE_PROFILES' $previousProfiles
    Restore-Variable 'DATACRAFT_E2E_AI' $previousAiSpec
    Pop-Location
}

if ($failures.Count -gt 0) {
    Write-Host "$($failures.Count) check(s) failed."
    exit 1
}
Write-Host 'Release check passed.'
exit 0
