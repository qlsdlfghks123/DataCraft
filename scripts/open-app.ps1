# Opens DataCraft Studio in its own Edge app window (no address bar or tabs)
# and, when that window is closed, stops the app again.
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
# Once the app was installed from its own window (its "install" button, ADR-034),
# the shortcut opens the installed app instead, whose window can hide the
# operating system's title bar behind the app's own.
#
# The window uses an Edge profile of its own (under %LOCALAPPDATA%), so its
# windows can be told apart from the user's other Edge windows. This script
# then stays in the background until the last DataCraft window is closed and
# does what DATACRAFT_CLOSE_MODE in .env (or -CloseMode) says (ADR-033):
#   ask    (default) stop the app's containers; then quit Docker Desktop and
#          shut down the then idle WSL VM (VmmemWSL). If other containers are
#          still running, ask first whether to quit Docker Desktop as well.
#   docker the same, without asking.
#   app    stop the app's containers; quit Docker Desktop only when no other
#          container is running.
#   none   leave everything running (the behaviour before ADR-033).
# 'wsl --shutdown' runs only when no WSL distribution is running any more, so
# another distribution (Ubuntu, ...) is never stopped. Containers are stopped,
# never removed; volumes (the app's data) are not touched. What happened is
# written to %LOCALAPPDATA%\DataCraftStudio\launcher.log.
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
    # What closing the last app window stops. Default: DATACRAFT_CLOSE_MODE
    # from the project's .env, else 'ask'.
    [ValidateSet('', 'ask', 'docker', 'app', 'none')]
    [string]$CloseMode = '',
    [switch]$NoWindow
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$messages = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'open-app.messages.json') | ConvertFrom-Json

$envPort = 3000
$envCloseMode = 'ask'
$envFile = Join-Path $root '.env'
if (Test-Path -LiteralPath $envFile) {
    foreach ($line in Get-Content -LiteralPath $envFile) {
        if ($line -match '^\s*WEB_PORT\s*=\s*(\d+)\s*$') { $envPort = [int]$Matches[1] }
        if ($line -match '^\s*DATACRAFT_CLOSE_MODE\s*=\s*(ask|docker|app|none)\s*$') { $envCloseMode = $Matches[1].ToLowerInvariant() }
    }
}
if ($Port -le 0) { $Port = $envPort }
if (-not $CloseMode) { $CloseMode = $envCloseMode }
# Compose reads WEB_PORT for the published port and the allowed hosts.
$env:WEB_PORT = "$Port"
$env:DOCKER_CLI_HINTS = 'false'
$appUrl = "http://localhost:$Port/"
$healthUrl = "http://127.0.0.1:$Port/backend/health"
$composeFile = Join-Path $root 'compose.yaml'
$compose = @('compose', '-p', $Project, '-f', $composeFile)
$dataDir = Join-Path $env:LOCALAPPDATA 'DataCraftStudio'
$edgeProfile = Join-Path $dataDir "edge-$Project"
$logFile = Join-Path $dataDir 'launcher.log'
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
# wsl.exe writes UTF-16 unless told otherwise.
$env:WSL_UTF8 = '1'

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

# --- locks ---------------------------------------------------------------------
# launch: held while starting the app and while stopping it, so the two never
#         overlap. A second click while starting does nothing.
# watch:  held by the one launcher that waits for the app's windows to close.
# stop:   held while stopping; a click then waits and starts the app again.
$launchLock = New-Object System.Threading.Mutex($false, "Local\DataCraftStudioLauncher-$Project")
$watchLock = New-Object System.Threading.Mutex($false, "Local\DataCraftStudioWatcher-$Project")
$stopLock = New-Object System.Threading.Mutex($false, "Local\DataCraftStudioStopping-$Project")

function Enter-Lock($lock, [int]$milliseconds = 0) {
    try { return $lock.WaitOne($milliseconds) }
    catch [System.Threading.AbandonedMutexException] { return $true }
}

function Exit-Lock($lock) {
    try { $lock.ReleaseMutex() } catch { }
}

function Write-Log([string]$text) {
    try {
        if (-not (Test-Path -LiteralPath $dataDir)) { $null = New-Item -ItemType Directory -Path $dataDir -Force }
        if ((Test-Path -LiteralPath $logFile) -and (Get-Item -LiteralPath $logFile).Length -gt 256KB) {
            Move-Item -LiteralPath $logFile -Destination "$logFile.old" -Force
        }
        $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
        Add-Content -LiteralPath $logFile -Value "$stamp [$Project] $text" -Encoding UTF8
    }
    catch { }
}

# --- the app window ----------------------------------------------------------------
# Browser processes of the app's own Edge profile (not its helper processes).
function Get-AppBrowserIds {
    $found = @()
    foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue)) {
        $line = $process.CommandLine
        if ($line -and $line.IndexOf($edgeProfile, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $line -notmatch '--type=') {
            $found += [int]$process.ProcessId
        }
    }
    return $found
}

$script:browserIds = @()
function Test-AppWindow {
    # Cheap check on the known processes first; look them up again only when
    # none of them shows a window.
    foreach ($pass in 1, 2) {
        if ($pass -eq 2) { $script:browserIds = @(Get-AppBrowserIds) }
        foreach ($id in $script:browserIds) {
            $process = Get-Process -Id $id -ErrorAction SilentlyContinue
            if ($process -and $process.MainWindowHandle -ne [IntPtr]::Zero) { return $true }
        }
    }
    return $false
}

# --- stopping ------------------------------------------------------------------------
function Get-Lines([string]$text) {
    return @(($text -replace "`0", '') -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}

function Get-RunningWsl {
    $installed = @(Get-Lines (Invoke-Quiet $wsl @('--list', '--quiet') 30).Out)
    # With nothing running wsl prints a (localized) sentence instead of names;
    # only names of installed distributions count.
    return @(Get-Lines (Invoke-Quiet $wsl @('--list', '--running', '--quiet') 30).Out | Where-Object { $installed -contains $_ })
}

function Get-RunningContainers([string[]]$filter = @()) {
    $result = Invoke-Quiet 'docker' (@('ps', '--format', '{{.ID}} {{.Names}}') + $filter) 30
    if ($result.Code -ne 0) { return @() }
    return @(Get-Lines $result.Out | ForEach-Object {
            $parts = $_ -split ' ', 2
            [pscustomobject]@{ Id = $parts[0]; Name = $parts[1] }
        })
}

function Confirm-StopDocker($others) {
    Add-Type -AssemblyName System.Windows.Forms
    $names = @($others | Select-Object -First 3 | ForEach-Object { $_.Name }) -join ', '
    if ($others.Count -gt 3) { $names = $messages.askDockerMore -f $names, ($others.Count - 3) }
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
    try {
        $answer = [System.Windows.Forms.MessageBox]::Show($owner, ($messages.askDocker -f $others.Count, $names), $messages.title, 'YesNo', 'Question', 'Button1')
    }
    finally { $owner.Dispose() }
    return $answer -eq [System.Windows.Forms.DialogResult]::Yes
}

function Stop-AppStack {
    Write-Log "app window closed; close mode '$CloseMode'"
    if (-not (Test-Docker)) { Write-Log 'Docker is not running; nothing to stop'; return }

    # 1. The app's own containers. Stopped, not removed; the volume stays.
    $result = Invoke-Quiet 'docker' ($compose + @('stop')) 180
    $left = @(Get-RunningContainers @('--filter', "label=com.docker.compose.project=$Project"))
    if ($left.Count -gt 0) {
        # For example the AI relay when its profile is no longer in .env.
        $result = Invoke-Quiet 'docker' (@('stop') + @($left | ForEach-Object { $_.Id })) 120
    }
    Write-Log "app containers stopped (exit $($result.Code))"

    # 2. Docker Desktop, unless other containers keep it busy.
    $others = @(Get-RunningContainers)
    if ($others.Count -gt 0) {
        $names = @($others | ForEach-Object { $_.Name }) -join ', '
        $stopDocker = switch ($CloseMode) {
            'docker' { $true }
            'ask' { Confirm-StopDocker $others }
            default { $false }
        }
        if (-not $stopDocker) { Write-Log "Docker Desktop left running for other containers: $names"; return }
        Write-Log "quitting Docker Desktop although other containers run: $names"
    }
    $result = Invoke-Quiet 'docker' @('desktop', 'stop') 180
    Write-Log "docker desktop stop (exit $($result.Code))"
    if ($result.Code -ne 0) { return }

    # 3. The WSL VM (VmmemWSL). It ends by itself a minute after its last
    # distribution stops; shut it down right away when nothing else uses it.
    $null = Wait-Until { @(Get-RunningWsl | Where-Object { $_ -like 'docker-desktop*' }).Count -eq 0 } 60
    $running = @(Get-RunningWsl)
    if ($running.Count -gt 0) { Write-Log "WSL left running for: $($running -join ', ')"; return }
    $result = Invoke-Quiet $wsl @('--shutdown') 60
    Write-Log "wsl --shutdown (exit $($result.Code))"
}

# Called with the launch lock held, right after the app window was opened.
function Watch-AppWindow {
    # Keep the launch lock until the window shows, so a watcher that is about
    # to stop the app sees it.
    if (-not (Wait-Until { Test-AppWindow } 30)) { Write-Log 'app window not found; not watching it'; return }
    # Another launcher already watches this profile's windows (all of them).
    if (-not (Enter-Lock $watchLock)) { return }
    Exit-Lock $launchLock
    Write-Log 'watching the app window'
    while ($true) {
        $closedChecks = 0
        while ($closedChecks -lt 3) {
            Start-Sleep -Seconds 2
            if (Test-AppWindow) { $closedChecks = 0 } else { $closedChecks++ }
        }
        $null = Enter-Lock $stopLock
        $null = Enter-Lock $launchLock -1
        # A click may have opened a new window in the meantime.
        if (Test-AppWindow) { Exit-Lock $launchLock; Exit-Lock $stopLock; continue }
        # Leftover processes of the app's own profile (never the user's Edge).
        foreach ($id in @(Get-AppBrowserIds)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
        try { Stop-AppStack } catch { Write-Log "stopping failed: $($_.Exception.Message)" }
        Exit-Lock $launchLock
        Exit-Lock $stopLock
        Exit-Lock $watchLock
        exit 0
    }
}

# Edge (Chromium) names an installed web app after its manifest id, here the
# start URL (app/manifest.ts sets id "/"): the first 16 bytes of its SHA-256
# written with the letters a-p instead of the hex digits 0-f.
function Get-WebAppId([string]$manifestId) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $hash = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($manifestId)) }
    finally { $sha.Dispose() }
    return -join ($hash[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
}

function Test-WebAppInstalled([string]$appId) {
    return Test-Path -LiteralPath (Join-Path $edgeProfile "Default\Web Applications\Manifest Resources\$appId")
}

function Open-AppWindow {
    Close-Status
    if ($NoWindow) { Write-Output "READY $appUrl"; exit 0 }
    $edge = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($edge) {
        if (-not (Test-Path -LiteralPath $edgeProfile)) { $null = New-Item -ItemType Directory -Path $edgeProfile -Force }
        # Installed (its own "install" button), the window opens as the
        # installed app, which can hide the operating system's title bar
        # (ADR-034); before that it is a plain app window.
        $appId = Get-WebAppId $appUrl
        $target = if (Test-WebAppInstalled $appId) { @("--app-id=$appId", '--profile-directory=Default') } else { @("--app=$appUrl", '--window-size=1440,900') }
        Write-Log "opening the app window ($($target[0]))"
        Start-Process -FilePath $edge -ArgumentList ($target + @(
                "--user-data-dir=`"$edgeProfile`"",
                '--no-first-run', '--no-default-browser-check',
                # A new profile is otherwise signed in to the Windows account on its
                # own and opens a sync consent dialog over the app.
                '--disable-features=msImplicitSignin', '--disable-sync'
            ))
        if ($CloseMode -ne 'none') { Watch-AppWindow }
    }
    else {
        Start-Process $appUrl
    }
    Exit-Lock $launchLock
    exit 0
}

if (-not (Enter-Lock $launchLock)) {
    # Starting already: a second click does nothing.
    if (Enter-Lock $stopLock) { Exit-Lock $stopLock; exit 0 }
    # Stopping after the window was closed: wait, then start again.
    Show-Status $messages.closing
    if (-not (Wait-Until { Enter-Lock $launchLock 0 } 300)) { Stop-WithError $messages.closingTimeout }
}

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
