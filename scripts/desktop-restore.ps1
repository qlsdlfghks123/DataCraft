# Restores a backup into the storage folder of the desktop app run without
# Docker (ADR-036). Takes archives of desktop-backup.ps1 and of backup.ps1
# (the Docker volume) alike. The Docker version of the app uses restore.ps1.
#
#   powershell -ExecutionPolicy Bypass -File scripts/desktop-restore.ps1 -Archive <file>.tar.gz
#
# Safe by default, like restore.ps1:
# - The archive's checksum (<archive>.sha256) must match, and every entry must
#   be a plain relative path inside the archive (no "..", no absolute paths,
#   no links), with metadata.sqlite and analytics.duckdb present.
# - A storage folder that already holds data is only replaced with -Replace.
#   Even then a backup of the current data is written first (to -OutDir), and
#   the restore stops if that backup fails.
# - The archive is unpacked next to the storage folder and swapped in only
#   when that succeeded.
# Close DataCraft Studio first. At its next start the app migrates the catalog
# if the backup is from an older version and checks every published version.
param(
    [Parameter(Mandatory = $true)][string]$Archive,
    [string]$StorageDir = (Join-Path $env:LOCALAPPDATA 'DataCraftStudio\storage'),
    [switch]$Replace,
    [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'DataCraftStudio\backups')
)

$ErrorActionPreference = 'Stop'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path -LiteralPath $tar)) { throw "tar.exe was not found at $tar (Windows 10 1803 or later has it)." }
if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { throw "Backup file not found: $Archive" }
$Archive = (Resolve-Path -LiteralPath $Archive).Path

# 1. Checksum.
$checksumFile = "$Archive.sha256"
if (-not (Test-Path -LiteralPath $checksumFile)) { throw "Checksum file not found: $checksumFile" }
$expected = ((Get-Content -LiteralPath $checksumFile -TotalCount 1) -split '\s+')[0].ToLowerInvariant()
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Archive).Hash.ToLowerInvariant()
if ($expected -ne $actual) { throw 'The backup file does not match its checksum. It may be damaged; nothing was changed.' }

# 2. Contents: plain files and folders with safe relative names only.
$entries = & $tar -t -v -z -f $Archive
if ($LASTEXITCODE -ne 0) { throw 'The backup file could not be read.' }
$names = @()
foreach ($line in @($entries)) {
    $kind = $line.Substring(0, 1)
    if ($kind -ne '-' -and $kind -ne 'd') { throw "The backup contains a link or special file: $line" }
    # bsdtar: mode, links, owner, group, size, month, day, time-or-year, name
    $entry = ($line -split '\s+', 9)[8]
    if ($entry -notmatch '^\./' -or $entry -match '(^|/)\.\.(/|$)' -or $entry -match '\\') {
        throw "The backup contains an unsafe path: $entry"
    }
    $names += $entry.TrimEnd('/')
}
foreach ($required in './metadata.sqlite', './analytics.duckdb') {
    if ($names -notcontains $required) { throw "The backup has no $required." }
}

# 3. The app must be closed (it holds .datacraft.lock open while it runs).
$lock = Join-Path $StorageDir '.datacraft.lock'
if (Test-Path -LiteralPath $lock) {
    try { [System.IO.File]::Open($lock, 'Open', 'ReadWrite', 'None').Dispose() }
    catch { throw 'DataCraft Studio is running. Close its window, wait until it has stopped, and try again.' }
}

# 4. The target folder: new, empty, or replaced on request after a backup.
$hasData = Test-Path -LiteralPath (Join-Path $StorageDir 'metadata.sqlite')
if ($hasData -and -not $Replace) {
    throw "$StorageDir already holds data. Nothing was changed. Use -Replace to replace it (its current data is backed up first)."
}
if ($hasData) {
    Write-Host 'Backing up the current data before it is replaced...'
    $safety = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'desktop-backup.ps1') -StorageDir $StorageDir -OutDir $OutDir
    if ($LASTEXITCODE -ne 0) { throw 'The safety backup failed. Nothing was replaced.' }
    Write-Host "Current data saved to $(@($safety)[-1])"
}

# 5. Unpack next to the folder, then swap it in.
$partial = "$StorageDir.partial"
if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Recurse -Force }
New-Item -ItemType Directory -Force -Path $partial | Out-Null
& $tar -x -z -f $Archive -C $partial
if ($LASTEXITCODE -ne 0) {
    Remove-Item -LiteralPath $partial -Recurse -Force
    throw "Unpacking failed (exit code $LASTEXITCODE). Nothing was changed."
}
if (Test-Path -LiteralPath $StorageDir) {
    # Backed up above (or holds no data): the old folder goes.
    Remove-Item -LiteralPath $StorageDir -Recurse -Force
}
Move-Item -LiteralPath $partial -Destination $StorageDir
Write-Host "Restored $(Split-Path -Leaf $Archive) into $StorageDir ($($names.Count) entries). Open DataCraft Studio to use it."
