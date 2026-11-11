# Verifies that the API contract and the generated frontend types are in sync.
#
#   powershell -ExecutionPolicy Bypass -File scripts/check-api-contract.ps1
#
# 1. apps/api/openapi.json must match the running API definition.
# 2. apps/web/lib/types/openapi.d.ts must match what openapi-typescript
#    generates from that snapshot.
# To update both after an intentional API change:
#   cd apps/api; uv run python -m app.openapi_export
#   cd apps/web; npm run gen:api
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$failures = 0

Push-Location (Join-Path $root 'apps/api')
try {
    & uv run pytest -q tests/test_openapi_contract.py | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Output 'FAIL  apps/api/openapi.json is out of date'
        $failures++
    }
    else {
        Write-Output 'PASS  OpenAPI snapshot matches the API'
    }
}
finally { Pop-Location }

Push-Location (Join-Path $root 'apps/web')
try {
    $generated = Join-Path ([IO.Path]::GetTempPath()) "datacraft-openapi-$PID.d.ts"
    & npx --no-install openapi-typescript ../api/openapi.json -o $generated | Out-Null
    $expected = (Get-Content -Raw -LiteralPath $generated) -replace "`r`n", "`n"
    $actual = (Get-Content -Raw -LiteralPath 'lib/types/openapi.d.ts') -replace "`r`n", "`n"
    Remove-Item -LiteralPath $generated -Confirm:$false
    if ($expected -ne $actual) {
        Write-Output 'FAIL  apps/web/lib/types/openapi.d.ts is out of date'
        $failures++
    }
    else {
        Write-Output 'PASS  Frontend types match the OpenAPI snapshot'
    }
}
finally { Pop-Location }

if ($failures -gt 0) { exit 1 }
exit 0
