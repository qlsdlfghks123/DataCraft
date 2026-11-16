# Opens DataCraft Studio in its own Edge app window (no address bar or tabs).
#
#   powershell -ExecutionPolicy Bypass -File scripts/open-app.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/open-app.ps1 -Project datacraft-e2e -Port 3100 -NoWindow
#
# The shortcut made by create-shortcut.ps1 runs this. When Docker Desktop is
# off it is started first; when the app's containers are stopped they are
# started. Existing containers are only started, never recreated, so a click
# never switches to a newer image: updating stays an explicit
# 'docker compose up --build -d' (README section 3). Without containers they
# are created from the installed images; without images nothing is built and
# the user is told how to install.
#
# A small window shows progress while it waits. The Korean messages live in
# open-app.messages.json (UTF-8) so that this file stays ASCII, which Windows
# PowerShell 5.1 needs. With -NoWindow there is no window and no dialog: the
# script prints what it does and exits 0 once the app answers (for checks).
param(
    # Compose project of the stack (datacraft-e2e for the disposable test stack).
    [string]$Project = 'datacraft-studio',
    # Web port. Default: WEB_PORT from the project's .env, else 3000.
    [int]$Port = 0,
    # Seconds to wait for Docker Desktop, then for the app to answer.
    [int]$DockerTimeout = 240,
    [int]$AppTimeout = 180,
    [switch]$NoWindow
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$messages = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'open-app.messages.json') | ConvertFrom-Json

if ($Port -le 0) {
    $Port = 3000
    $envFile = Join-Path $root '.env'
    if (Test-Path -LiteralPath $envFile) {
        foreach ($line in Get-Content -LiteralPath $envFile) {
            if ($line -match '^\s*WEB_PORT\s*=\s*(\d+)\s*$') { $Port = [int]$Matches[1] }
        }
    }
}
# Compose reads WEB_PORT for the published port and the allowed hosts.
$env:WEB_PORT = "$Port"
$env:DOCKER_CLI_HINTS = 'false'
$appUrl = "http://localhost:$Port/"
$healthUrl = "http://127.0.0.1:$Port/backend/health"
$composeFile = Join-Path $root 'compose.yaml'

# --- progress window -----------------------------------------------------------
$script:form = $null
$script:label = $null
$script:cancelled = $false
$script:closing = $false

function Pump {
    if ($script:form) { [System.Windows.Forms.Application]::DoEvents() }
    if ($script:cancelled) { exit 0 }
}

function Show-Status([string]$text) {
    if ($NoWindow) { Write-Output $text; return }
    if (-not $script:form) {
        Add-Type -AssemblyName System.Windows.Forms, System.Drawing
        [System.Windows.Forms.Application]::EnableVisualStyles()
        $form = New-Object System.Windows.Forms.Form
        $form.Text = $messages.title
        $form.FormBorderStyle = 'FixedDialog'
        $form.MaximizeBox = $false
        $form.MinimizeBox = $false
        $form.StartPosition = 'CenterScreen'
        $form.ClientSize = New-Object System.Drawing.Size(440, 120)
        $form.Font = New-Object System.Drawing.Font('Malgun Gothic', 10)
        try { $form.Icon = New-Object System.Drawing.Icon (Join-Path $root 'apps/web/app/favicon.ico') } catch { }
        $label = New-Object System.Windows.Forms.Label
        $label.Dock = 'Fill'
        $label.TextAlign = 'MiddleCenter'
        $label.Padding = New-Object System.Windows.Forms.Padding(12)
        $bar = New-Object System.Windows.Forms.ProgressBar
        $bar.Style = 'Marquee'
        $bar.Dock = 'Bottom'
        $bar.Height = 8
        $form.Controls.Add($label)
        $form.Controls.Add($bar)
        # Closing the window gives up waiting; nothing that was started is stopped.
        $form.Add_FormClosed({ if (-not $script:closing) { $script:cancelled = $true } })
        $form.Show()
        $script:form = $form
        $script:label = $label
    }
    $script:label.Text = $text
    Pump
}

function Close-Status {
    if ($script:form) {
        $script:closing = $true
        $script:form.Close()
        $script:form.Dispose()
        $script:form = $null
    }
}

function Stop-WithError([string]$text) {
    Close-Status
    if ($NoWindow) { Write-Output "ERROR: $text"; exit 1 }
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($text, $messages.title, 'OK', 'Warning')
    exit 1
}

# --- helpers -------------------------------------------------------------------
function Format-Argument([string]$value) {
    if ($value -match '[\s"]') { return '"' + $value.Replace('"', '\"') + '"' }
    return $value
}

# Runs a program without a console window and without blocking the progress
# window; a run longer than the timeout is stopped and reported as failed.
function Invoke-Quiet([string]$file, [string[]]$arguments, [int]$timeoutSeconds = 30) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $file
    $info.Arguments = ($arguments | ForEach-Object { Format-Argument $_ }) -join ' '
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    try { $process = [System.Diagnostics.Process]::Start($info) } catch { return @{ Code = -1; Out = '' } }
    $out = $process.StandardOutput.ReadToEndAsync()
    $null = $process.StandardError.ReadToEndAsync()
    $deadline = (Get-Date).AddSeconds($timeoutSeconds)
    while (-not $process.HasExited) {
        if ((Get-Date) -gt $deadline) {
            try { $process.Kill() } catch { }
            return @{ Code = -1; Out = '' }
        }
        Pump
        Start-Sleep -Milliseconds 100
    }
    $process.WaitForExit()
    return @{ Code = $process.ExitCode; Out = $out.Result }
}

function Test-App {
    try {
        $response = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 3
        return $response.StatusCode -eq 200
    }
    catch { return $false }
}

function Test-Docker { return (Invoke-Quiet 'docker' @('info', '--format', '{{.ServerVersion}}') 15).Code -eq 0 }

function Wait-Until([scriptblock]$condition, [int]$seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        if (& $condition) { return $true }
        foreach ($tick in 1..20) { Pump; Start-Sleep -Milliseconds 100 }
    }
    return (& $condition)
}

function Open-AppWindow {
    Close-Status
    if ($NoWindow) { Write-Output "READY $appUrl"; exit 0 }
    $edge = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($edge) {
        Start-Process -FilePath $edge -ArgumentList "--app=$appUrl", '--window-size=1440,900'
    }
    else {
        Start-Process $appUrl
    }
    exit 0
}

# One launcher at a time: a second click while starting does nothing.
$mutex = New-Object System.Threading.Mutex($false, "Local\DataCraftStudioLauncher-$Project")
if (-not $mutex.WaitOne(0)) { exit 0 }

# --- 1. already running ---------------------------------------------------------
if (Test-App) { Open-AppWindow }
Show-Status $messages.checking

# --- 2. Docker Desktop -----------------------------------------------------------
if (-not (Test-Docker)) {
    Show-Status $messages.startingDocker
    $started = (Invoke-Quiet 'docker' @('desktop', 'start', '--detach') 60).Code -eq 0
    if (-not $started) {
        $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
        if (-not (Test-Path -LiteralPath $exe)) { Stop-WithError $messages.noDocker }
        Start-Process -FilePath $exe
    }
    if (-not (Wait-Until { Test-Docker } $DockerTimeout)) {
        Stop-WithError ($messages.dockerTimeout -f $DockerTimeout)
    }
}

# --- 3. the app's containers -------------------------------------------------------
# Docker Desktop restarts the containers by itself (restart: unless-stopped);
# give that a moment before starting anything.
if (-not (Wait-Until { Test-App } 10)) {
    Show-Status $messages.startingApp
    $compose = @('compose', '-p', $Project, '-f', $composeFile)
    $existing = (Invoke-Quiet 'docker' ($compose + @('ps', '-a', '-q')) 30).Out
    if ($existing -and $existing.Trim()) {
        $result = Invoke-Quiet 'docker' ($compose + @('start')) 120
    }
    else {
        foreach ($image in 'datacraft-studio/api:local', 'datacraft-studio/web:local') {
            if ((Invoke-Quiet 'docker' @('image', 'inspect', $image) 30).Code -ne 0) { Stop-WithError $messages.notInstalled }
        }
        $result = Invoke-Quiet 'docker' ($compose + @('up', '-d', '--no-build')) 180
    }
    if ($result.Code -ne 0) { Stop-WithError $messages.startFailed }

    # --- 4. wait until the app answers ---------------------------------------------
    Show-Status $messages.waitingApp
    if (-not (Wait-Until { Test-App } $AppTimeout)) {
        Stop-WithError ($messages.appTimeout -f $AppTimeout)
    }
}

Open-AppWindow
