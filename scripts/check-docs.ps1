# Verifies that every `*.md` file referenced from the project guides exists.
# The guides live in docs/. A reference resolves when the file exists next to
# the guide (e.g. `TASKS.md` from docs/AGENTS.md) or from the repository root
# (e.g. `docs/decisions/ADR-020-optional-ai-assistant.md`, `apps/api/README.md`).
# Usage: powershell -ExecutionPolicy Bypass -File scripts/check-docs.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$guides = @(
    'docs/AGENTS.md', 'docs/PRD.md', 'docs/ARCHITECTURE.md', 'docs/TASKS.md',
    'docs/GIT_COMMIT_PLAN.md', 'docs/README.md', 'docs/CLAUDE_KICKOFF_PROMPT.md',
    'docs/CLAUDE_CONTINUE_PROMPT.md'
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
    $guideDir = Split-Path -Parent $path
    $text = Get-Content -LiteralPath $path -Raw -Encoding UTF8
    $refs = [regex]::Matches($text, '[A-Za-z0-9_./-]+\.md') |
        ForEach-Object { $_.Value } | Sort-Object -Unique
    foreach ($ref in $refs) {
        $leaf = Split-Path -Leaf $ref
        if ($allowMissing -contains $leaf) { continue }
        $nextToGuide = Test-Path -LiteralPath (Join-Path $guideDir $ref)
        $fromRoot = Test-Path -LiteralPath (Join-Path $root $ref)
        if (-not ($nextToGuide -or $fromRoot)) {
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
