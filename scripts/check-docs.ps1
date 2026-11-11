# Verifies that every `*.md` file referenced from the root guides exists.
# Usage: powershell -ExecutionPolicy Bypass -File scripts/check-docs.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$guides = @(
    'AGENTS.md', 'PRD.md', 'ARCHITECTURE.md', 'TASKS.md',
    'GIT_COMMIT_PLAN.md', 'README.md', 'CLAUDE_KICKOFF_PROMPT.md'
)
# References that are intentionally not files in this repository.
$allowMissing = @('CLAUDE.md', 'ADR-xxx.md')

$missing = @()
foreach ($guide in $guides) {
    $path = Join-Path $root $guide
    if (-not (Test-Path -LiteralPath $path)) {
        $missing += "$guide (guide itself is missing)"
        continue
    }
    $text = Get-Content -LiteralPath $path -Raw -Encoding UTF8
    $refs = [regex]::Matches($text, '[A-Za-z0-9_./-]+\.md') |
        ForEach-Object { $_.Value } | Sort-Object -Unique
    foreach ($ref in $refs) {
        $leaf = Split-Path -Leaf $ref
        if ($allowMissing -contains $leaf) { continue }
        if (-not (Test-Path -LiteralPath (Join-Path $root $ref))) {
            $missing += "$guide -> $ref"
        }
    }
}

if ($missing.Count -gt 0) {
    Write-Output 'Broken document references:'
    $missing | ForEach-Object { Write-Output "  $_" }
    exit 1
}
Write-Output "OK: all document references resolve ($($guides.Count) guides checked)."
exit 0
