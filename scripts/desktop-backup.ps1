# Backs up the storage folder of the desktop app run without Docker (ADR-036)
# to a .tar.gz file. The Docker version of the app uses backup.ps1 instead.
#
#   powershell -ExecutionPolicy Bypass -File scripts/desktop-backup.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/desktop-backup.ps1 -OutDir D:\datacraft-backups
#
# The archive has the same layout as backup.ps1's, so either kind restores with
# desktop-restore.ps1 (and a desktop backup also restores into Docker with
# restore.ps1). Close DataCraft Studio first: the databases are copied only
# while no app holds them, which the app's lock file shows. Nothing in the
# storage folder is changed, except that a successful backup is recorded in
# last-backup.json (time, archive name and size), which the app shows in its
# settings. A <archive>.sha256 file next to the archive records its checksum.
# The last line of output is the archive path.
param(
    [string]$StorageDir = (Join-Path $env:LOCALAPPDATA 'DataCraftStudio\storage'),
    [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'DataCraftStudio\backups')
)

$ErrorActionPreference = 'Stop'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path -LiteralPath $tar)) { throw "tar.exe was not found at $tar (Windows 10 1803 or later has it)." }
if (-not (Test-Path -LiteralPath (Join-Path $StorageDir 'metadata.sqlite'))) {
    throw "No DataCraft data in $StorageDir. Check -StorageDir."
}

# The running app holds .datacraft.lock open; it cannot be opened exclusively then.
$lock = Join-Path $StorageDir '.datacraft.lock'
if (Test-Path -LiteralPath $lock) {
    try { [System.IO.File]::Open($lock, 'Open', 'ReadWrite', 'None').Dispose() }
    catch { throw 'DataCraft Studio is running. Close its window, wait until it has stopped, and try again.' }
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$name = "datacraft-desktop-$stamp.tar.gz"
$archive = Join-Path $OutDir $name

try {
    # Temporary engine files, half-written uploads/exports, SQL result files
    # (kept for an hour only) and the lock file are not data.
    & $tar -c -z -f $archive -C $StorageDir `
        --exclude=./duckdb-tmp --exclude=./uploads/.staging --exclude=./exports/.staging `
        --exclude=./exports/.sql-results --exclude=./.datacraft.lock .
    if ($LASTEXITCODE -ne 0) { throw "tar failed (exit code $LASTEXITCODE)" }

    $listing = & $tar -t -z -f $archive
    if ($LASTEXITCODE -ne 0) { throw 'The archive could not be read back.' }
    foreach ($required in './metadata.sqlite', './analytics.duckdb') {
        if (@($listing) -notcontains $required) { throw "The archive has no $required." }
    }

    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$archive.sha256" -Value "$hash  $name" -Encoding ascii
    $size = (Get-Item -LiteralPath $archive).Length
    Write-Host ("Backup written: {0} ({1:N0} bytes, {2} files, SHA-256 {3})" -f $archive, $size, @($listing).Count, $hash)

    $finished = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
    $record = '{"finished_at": "' + $finished + '", "file_name": "' + $name + '", "size_bytes": ' + $size + '}'
    try {
        [System.IO.File]::WriteAllText((Join-Path $StorageDir 'last-backup.json'), $record + "`n", (New-Object System.Text.UTF8Encoding($false)))
        Write-Host 'Recorded the backup time in the app (Settings > storage).'
    }
    catch {
        Write-Host "Warning: the backup is fine, but its time could not be recorded in the app: $($_.Exception.Message)"
    }
}
catch {
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
    throw
}

Write-Output $archive
