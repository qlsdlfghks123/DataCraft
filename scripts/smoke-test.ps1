# Smoke test for a running DataCraft Studio stack.
#
#   docker compose up --build -d
#   powershell -ExecutionPolicy Bypass -File scripts/smoke-test.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/smoke-test.ps1 -WebPort 3100 -Project datacraft-e2e
#
# Checks: web and proxied API respond, the web port is bound to loopback only,
# the API port is not published, and the Host / Origin / CSRF policy rejects
# forged requests. Exits non-zero on the first failed expectation count.
param(
    [int]$WebPort = 3000,
    # Compose project of the stack (datacraft-e2e for the disposable test stack).
    [string]$Project = 'datacraft-studio'
)

$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$WebPort"
$failures = 0

function Assert-Equal([string]$Label, $Actual, $Expected) {
    if ("$Actual" -eq "$Expected") {
        Write-Output ("PASS  {0} => {1}" -f $Label, $Actual)
    }
    else {
        Write-Output ("FAIL  {0} => {1} (expected {2})" -f $Label, $Actual, $Expected)
        $script:failures++
    }
}

function Get-Status([string[]]$CurlArgs) {
    $code = & curl.exe -s -o NUL -w '%{http_code}' --max-time 15 @CurlArgs
    return $code
}

# --- Reachability ---------------------------------------------------------
Assert-Equal 'GET / (web)' (Get-Status @("$base/")) 200
Assert-Equal 'GET /settings (web)' (Get-Status @("$base/settings")) 200
Assert-Equal 'GET /backend/health (proxy)' (Get-Status @("$base/backend/health")) 200
Assert-Equal 'GET /backend/health via localhost' (Get-Status @("http://localhost:$WebPort/backend/health")) 200

$health = & curl.exe -s --max-time 15 "$base/backend/health" | ConvertFrom-Json
Assert-Equal 'health.status' $health.status 'ok'
Assert-Equal 'health.checks.storage' $health.checks.storage 'ok'

# --- Port exposure --------------------------------------------------------
$webPorts = (& docker compose -p $Project port web 3000) -join ' '
Assert-Equal 'web published address' $webPorts "127.0.0.1:$WebPort"

$apiPublished = (& docker compose -p $Project ps --format '{{.Service}} {{.Publishers}}' api) -join ' '
Assert-Equal 'api has no published host port' ($apiPublished -match 'PublishedPort:[1-9]') $false

$apiDirect = & curl.exe -s -o NUL -w '%{http_code}' --max-time 3 'http://127.0.0.1:8000/api/v1/health'
Assert-Equal 'api not reachable from host on :8000' $apiDirect '000'

# --- Host / Origin / CSRF policy -----------------------------------------
$origin = "http://127.0.0.1:$WebPort"
Assert-Equal 'rebinding Host is rejected' `
    (Get-Status @('-H', "Host: evil.example:$WebPort", "$base/backend/health")) 403
Assert-Equal 'forged X-Forwarded-Host cannot mask Host' `
    (Get-Status @('-H', "Host: evil.example:$WebPort", '-H', "X-Forwarded-Host: 127.0.0.1:$WebPort", "$base/backend/health")) 403
Assert-Equal 'foreign Origin read is rejected' `
    (Get-Status @('-H', 'Origin: http://evil.example', "$base/backend/health")) 403
Assert-Equal 'cross-site fetch metadata is rejected' `
    (Get-Status @('-H', 'Sec-Fetch-Site: cross-site', "$base/backend/health")) 403
Assert-Equal 'POST without Origin is rejected' `
    (Get-Status @('-X', 'POST', "$base/backend/health")) 403
Assert-Equal 'POST with foreign Origin is rejected' `
    (Get-Status @('-X', 'POST', '-H', 'Origin: http://evil.example', '-H', 'X-Requested-With: datacraft-web', "$base/backend/health")) 403
Assert-Equal 'POST without CSRF header is rejected' `
    (Get-Status @('-X', 'POST', '-H', "Origin: $origin", "$base/backend/health")) 403
Assert-Equal 'same-origin POST passes the guard (405 from route)' `
    (Get-Status @('-X', 'POST', '-H', "Origin: $origin", '-H', 'X-Requested-With: datacraft-web', "$base/backend/health")) 405

# --- Response headers -----------------------------------------------------
$headers = (& curl.exe -s -D - -o NUL --max-time 15 "$base/settings") -join "`n"
Assert-Equal 'CSP restricts connections to self' ($headers -match "(?i)content-security-policy:.*connect-src 'self'") $true
Assert-Equal 'no CORS headers on pages' ($headers -match '(?i)access-control-allow') $false
$apiHeaders = (& curl.exe -s -D - -o NUL --max-time 15 -H "Origin: $origin" "$base/backend/health") -join "`n"
Assert-Equal 'no CORS headers on API' ($apiHeaders -match '(?i)access-control-allow') $false
Assert-Equal 'API responses carry a request id' ($apiHeaders -match '(?i)x-request-id: [0-9a-f]{32}') $true

if ($failures -gt 0) {
    Write-Output "SMOKE TEST FAILED: $failures check(s) failed."
    exit 1
}
Write-Output 'SMOKE TEST PASSED.'
exit 0
