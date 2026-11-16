# Release check: the PRD demo end to end, offline, across a restart.
#
#   powershell -ExecutionPolicy Bypass -File scripts/release-check.ps1
#
# Uses only the disposable Compose project datacraft-e2e (port 3100, its own
# volume); the normal stack on port 3000 and its data are never touched.
#
# 1. Start the test stack with tests/e2e/offline.compose.yaml: neither
#    container can resolve or reach anything on the internet (the API's
#    network is internal anyway), only 127.0.0.1:<port> is published.
# 2. Prove it: lookups and connections to the internet fail from both
#    containers.
# 3. Run every Playwright spec, including the PRD demo (demo.spec.ts), whose
#    browser also refuses any request that is not to the app itself.
# 4. Restart the stack (docker compose restart) and run
#    demo-after-restart.spec.ts against the same data.
# 5. Check health and storage consistency, then remove the test stack.
param(
    [int]$Port = 3100,
    [switch]$Keep
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = 'datacraft-e2e'
$env:WEB_PORT = "$Port"
$env:DOCKER_CLI_HINTS = 'false'
$compose = @('-p', $project, '-f', (Join-Path $root 'compose.yaml'), '-f', (Join-Path $root 'tests/e2e/offline.compose.yaml'))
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

function Wait-Healthy {
    foreach ($attempt in 1..90) {
        $state = (& docker compose @compose ps --format '{{.Service}}={{.Health}}') -join ' '
        if ($state -match 'api=healthy' -and $state -match 'web=healthy') { return $true }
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

Push-Location $root
try {
    Invoke-Quiet { docker compose @compose down -v } | Out-Null
    Remove-TestVolume
    $code = Invoke-Quiet { docker compose @compose up --build -d }
    if ($code -ne 0) { throw 'docker compose up failed' }
    Check (Wait-Healthy) 'the offline test stack is healthy'

    # --- 2. no way out ------------------------------------------------------
    $api = (& docker compose @compose ps -q api) | Select-Object -First 1
    $web = (& docker compose @compose ps -q web) | Select-Object -First 1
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
    $ErrorActionPreference = 'Continue'
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'smoke-test.ps1') -WebPort $Port -Project $project
    $smoke = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    Check ($smoke -eq 0) 'smoke-test.ps1 passes against the test stack'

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
}
finally {
    if (-not $Keep) { Invoke-Quiet { docker compose @compose down -v } | Out-Null; Remove-TestVolume }
    Remove-Item Env:WEB_PORT -ErrorAction SilentlyContinue
    Remove-Item Env:E2E_BASE_URL -ErrorAction SilentlyContinue
    Pop-Location
}

if ($failures.Count -gt 0) {
    Write-Host "$($failures.Count) check(s) failed."
    exit 1
}
Write-Host 'Release check passed.'
exit 0
