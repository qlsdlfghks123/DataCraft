# Backs up the DataCraft Studio data volume to a .tar.gz file.
#
#   powershell -ExecutionPolicy Bypass -File scripts/backup.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/backup.ps1 -OutDir D:\datacraft-backups
#
# The archive holds everything the app stores: the catalog (metadata.sqlite),
# the analytics database (analytics.duckdb), uploaded originals, exports and
# the catalog's own pre-migration backups. The API container is stopped while
# the files are copied, so both databases are captured in a consistent state,
# and started again afterwards. Nothing in the volume is changed or deleted,
# except that a successful backup is recorded in last-backup.json (time, archive
# name and size), which the app shows in its settings.
# A <archive>.sha256 file next to the archive records its checksum, which
# restore.ps1 verifies.
#
# Only the app's own API image is used (nothing is downloaded) and the copy
# runs without network access. The last line of output is the archive path.
param(
    # Compose project whose volume is backed up (datacraft-e2e for the test stack).
    [string]$Project = 'datacraft-studio',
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

& docker info --format '{{.ServerVersion}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot reach the Docker engine. Start Docker Desktop and try again.' }
& docker volume inspect $volume | Out-Null
if ($LASTEXITCODE -ne 0) { throw "The data volume '$volume' does not exist. Check -Project." }
& docker image inspect $image | Out-Null
if ($LASTEXITCODE -ne 0) { throw "The API image '$image' is missing. Run 'docker compose up --build -d' once first." }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$name = "datacraft-$Project-$stamp.tar.gz"
$archive = Join-Path $OutDir $name

Push-Location $root
$wasRunning = $false
try {
    $running = & docker compose -p $Project ps --status running --services
    $wasRunning = @($running) -contains 'api'
    if ($wasRunning) {
        Write-Host 'Stopping the API while the files are copied...'
        Invoke-Docker compose -p $Project stop api | Out-Null
    }

    # Temporary engine files, half-written uploads/exports and SQL result files
    # (kept for an hour only) are not data.
    Invoke-Docker run --rm --network none --entrypoint tar `
        -v "${volume}:/app/storage:ro" -v "${OutDir}:/backup" $image `
        --exclude=./duckdb-tmp --exclude=./uploads/.staging --exclude=./exports/.staging `
        --exclude=./exports/.sql-results `
        -czf "/backup/$name" -C /app/storage .

    # Read the archive back: it must list the catalog and the analytics database.
    $listing = & docker run --rm --network none --entrypoint tar -v "${OutDir}:/backup:ro" $image -tzf "/backup/$name"
    if ($LASTEXITCODE -ne 0) { throw 'The archive could not be read back.' }
    foreach ($required in './metadata.sqlite', './analytics.duckdb') {
        if (@($listing) -notcontains $required) { throw "The archive has no $required. Is the volume empty?" }
    }

    $hash = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash.ToLowerInvariant()
    Set-Content -Path "$archive.sha256" -Value "$hash  $name" -Encoding ascii
    $size = (Get-Item $archive).Length
    Write-Host ("Backup written: {0} ({1:N0} bytes, {2} files, SHA-256 {3})" -f $archive, $size, @($listing).Count, $hash)

    # Record the backup in the volume so the app can show when it was made
    # (the archive itself is on this computer, out of the API's sight). Only
    # the file name is recorded, never the folder. A failure here does not
    # undo the backup.
    $finished = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
    $recordName = ".last-backup-$stamp.json"
    $recordPath = Join-Path $OutDir $recordName
    $record = '{"finished_at": "' + $finished + '", "file_name": "' + $name + '", "size_bytes": ' + $size + '}'
    try {
        [System.IO.File]::WriteAllText($recordPath, $record + "`n", (New-Object System.Text.UTF8Encoding($false)))
        Invoke-Docker run --rm --network none --entrypoint cp `
            -v "${volume}:/app/storage" -v "${OutDir}:/backup:ro" $image `
            "/backup/$recordName" /app/storage/last-backup.json
        Write-Host 'Recorded the backup time in the app (Settings > storage).'
    }
    catch {
        Write-Host "Warning: the backup is fine, but its time could not be recorded in the app: $($_.Exception.Message)"
    }
    finally {
        Remove-Item -Force $recordPath -ErrorAction SilentlyContinue
    }
}
catch {
    if (Test-Path $archive) { Remove-Item $archive -Force }
    throw
}
finally {
    if ($wasRunning) {
        Write-Host 'Starting the API again...'
        & docker compose -p $Project start api | Out-Null
        Wait-ApiHealthy
    }
    Pop-Location
}

Write-Output $archive
