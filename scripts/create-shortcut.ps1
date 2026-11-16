# Creates "DataCraft Studio" shortcuts on the desktop and in the Start menu.
#
#   powershell -ExecutionPolicy Bypass -File scripts/create-shortcut.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/create-shortcut.ps1 -Remove
#
# Each shortcut runs open-app.ps1 from this folder: it starts Docker Desktop
# and the app when they are not running and then opens the app in its own
# Edge window. Running this again replaces the shortcuts (for example after
# the project folder was moved). -Remove deletes exactly these two files.
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$name = 'DataCraft Studio.lnk'
$paths = @(
    (Join-Path ([Environment]::GetFolderPath('Desktop')) $name),
    (Join-Path ([Environment]::GetFolderPath('Programs')) $name)
)

if ($Remove) {
    foreach ($path in $paths) {
        if (Test-Path -LiteralPath $path) {
            Remove-Item -LiteralPath $path -Confirm:$false
            Write-Output "Removed $path"
        }
    }
    exit 0
}

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$launcher = Join-Path $PSScriptRoot 'open-app.ps1'
$icon = Join-Path $root 'apps\web\app\favicon.ico'
$shell = New-Object -ComObject WScript.Shell
foreach ($path in $paths) {
    $shortcut = $shell.CreateShortcut($path)
    $shortcut.TargetPath = $powershell
    $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`""
    $shortcut.WorkingDirectory = $root
    $shortcut.IconLocation = "$icon,0"
    # 7 = minimized: the console stays out of sight until it hides itself.
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'DataCraft Studio'
    $shortcut.Save()
    Write-Output "Created $path"
}
