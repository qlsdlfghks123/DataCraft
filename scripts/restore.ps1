# Restores a backup made by backup.ps1 into the DataCraft Studio data volume.
#
#   powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\datacraft-datacraft-studio-20261115-120000.tar.gz
#
# Safe by default:
# - The archive's checksum (<archive>.sha256) must match, and every entry must
#   be a plain relative path inside the archive (no "..", no absolute paths,
#   no links), with metadata.sqlite and analytics.duckdb present.
# - A volume that already holds data is only replaced with -Replace. Even
#   then a backup of the current data is written first (to -OutDir), and the
#   restore stops if that backup fails.
# The API container is stopped during the restore and started again if it
# was running. At startup the app migrates the catalog if the backup is from
# an older version (making its own copy first) and checks that every
# published version still has its data; GET /api/v1/health reports the result.
param(
    [Parameter(Mandatory = $true)][string]$Archive,
    # Compose project whose volume is restored (datacraft-e2e for the test stack).
    [string]$Project = 'datacraft-studio',
    # Replace a volume that already holds data (after backing it up).
    [switch]$Replace,
    # Where the safety backup of replaced data is written.
    [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'
$env:DOCKER_CLI_HINTS = 'false'
$root = Split-Path -Parent $PSScriptRoot
# Windows PowerShell 5.1 leaves $PSScriptRoot empty in parameter defaults.
if (-not $OutDir) { $OutDir = Join-Path $root 'backups' }
$volume = "${Project}_datacraft_storage"
$image = 'datacraft-studio/api:local'

function Wait-ApiHealthy {
    # The API checks its storage at startup; report when it is ready again.
    $id = @(& docker compose -p $Project ps -q api)[0]
    if (-not $id) { return }
    foreach ($attempt in 1..90) {
        $state = & docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $id
        if ($state -eq 'healthy') { Write-Host 'The API is running again.'; return }
        Start-Sleep -Seconds 1
    }
    Write-Host "Warning: the API did not report healthy within 90 seconds. Check 'docker compose -p $Project ps'."
}

function Invoke-Docker {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "docker $($args[0]) failed (exit code $LASTEXITCODE)" }
}

if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { throw "Backup file not found: $Archive" }
$Archive = (Resolve-Path -LiteralPath $Archive).Path
$archiveDir = Split-Path -Parent $Archive
$name = Split-Path -Leaf $Archive

# 1. Checksum.
$checksumFile = "$Archive.sha256"
if (-not (Test-Path -LiteralPath $checksumFile)) { throw "Checksum file not found: $checksumFile" }
$expected = ((Get-Content -LiteralPath $checksumFile -TotalCount 1) -split '\s+')[0].ToLowerInvariant()
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Archive).Hash.ToLowerInvariant()
if ($expected -ne $actual) { throw 'The backup file does not match its checksum. It may be damaged; nothing was changed.' }

& docker info --format '{{.ServerVersion}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot reach the Docker engine. Start Docker Desktop and try again.' }
& docker image inspect $image | Out-Null
if ($LASTEXITCODE -ne 0) { throw "The API image '$image' is missing. Run 'docker compose up --build -d' once first." }

# 2. Contents: plain files and folders with safe relative names only.
$entries = & docker run --rm --network none --entrypoint tar -v "${archiveDir}:/backup:ro" $image -tvzf "/backup/$name"
if ($LASTEXITCODE -ne 0) { throw 'The backup file could not be read.' }
$names = @()
foreach ($line in @($entries)) {
    $kind = $line.Substring(0, 1)
    if ($kind -ne '-' -and $kind -ne 'd') { throw "The backup contains a link or special file: $line" }
    $entry = ($line -split '\s+', 6)[5]
    if ($entry -notmatch '^\./' -or $entry -match '(^|/)\.\.(/|$)') { throw "The backup contains an unsafe path: $entry" }
    $names += $entry
}
foreach ($required in './metadata.sqlite', './analytics.duckdb') {
    if ($names -notcontains $required) { throw "The backup has no $required." }
}

Push-Location $root
$wasRunning = $false
try {
    $running = & docker compose -p $Project ps --status running --services
    $wasRunning = @($running) -contains 'api'

    # 3. The target volume: new, empty, or replaced on request after a backup.
    & docker volume inspect $volume | Out-Null
    $exists = $LASTEXITCODE -eq 0
    $hasData = $false
    if ($exists) {
        $content = & docker run --rm --network none --entrypoint sh -v "${volume}:/app/storage:ro" $image -c 'ls -A /app/storage'
        $hasData = @($content | Where-Object { $_ -and $_ -ne 'duckdb-tmp' }).Count -gt 0
    }
    if ($hasData -and -not $Replace) {
        throw "The volume '$volume' already holds data. Nothing was changed. Use -Replace to replace it (its current data is backed up first)."
    }
    if ($hasData) {
        Write-Host 'Backing up the current data before it is replaced...'
        $safety = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'backup.ps1') -Project $Project -OutDir $OutDir
        if ($LASTEXITCODE -ne 0) { throw 'The safety backup failed. Nothing was replaced.' }
        Write-Host "Current data saved to $(@($safety)[-1])"
    }
    if ($wasRunning) {
        Write-Host 'Stopping the API during the restore...'
        Invoke-Docker compose -p $Project stop api | Out-Null
    }
    if (-not $exists) {
        # Labelled as Compose labels its own volumes, so the project manages it
        # afterwards like any volume it created (including 'down -v' for test stacks).
        Invoke-Docker volume create --label "com.docker.compose.project=$Project" `
            --label 'com.docker.compose.volume=datacraft_storage' $volume | Out-Null
    }

    # 4. Extract into an emptied volume. The mount point keeps the image's owner.
    $restore = 'find /app/storage -mindepth 1 -delete && tar -xzf /backup/$1 -C /app/storage --no-same-owner --no-same-permissions'
    Invoke-Docker run --rm --network none --entrypoint sh `
        -v "${volume}:/app/storage" -v "${archiveDir}:/backup:ro" $image -c $restore restore $name
    Write-Host "Restored $name into '$volume' ($($names.Count) entries)."
}
finally {
    if ($wasRunning) {
        Write-Host 'Starting the API again...'
        & docker compose -p $Project start api | Out-Null
        Wait-ApiHealthy
    }
    Pop-Location
}
