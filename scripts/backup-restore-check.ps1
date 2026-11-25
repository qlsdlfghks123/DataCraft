# Verifies backup.ps1 and restore.ps1 on a disposable stack.
#
#   powershell -ExecutionPolicy Bypass -File scripts/backup-restore-check.ps1
#
# Uses only the separate Compose project datacraft-e2e (port 3100, its own
# volume); the normal stack on port 3000 and its data are never touched.
# Steps: start the test stack, create a dataset, a pipeline run, a chart, a
# dashboard, a quality report and an export through the API, record what the
# API returns for them, back up, delete the test volume, restore into a clean
# volume, start again and compare. Also checks that a damaged archive and a
# restore over existing data without -Replace are refused.
#
# The test stack runs without the optional AI assistant, whatever .env or the
# calling shell says (COMPOSE_PROFILES=ai would add a relay holding the real
# key).
param(
    [int]$Port = 3100,
    [switch]$Keep
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = 'datacraft-e2e'
$env:WEB_PORT = "$Port"
$env:DOCKER_CLI_HINTS = 'false'
# An environment value overrides COMPOSE_PROFILES in .env, and a profile that
# no service uses enables nothing; backup.ps1 and restore.ps1 inherit it. Put
# back at the end.
$previousProfiles = $env:COMPOSE_PROFILES
$env:COMPOSE_PROFILES = 'backup-restore-check'
# 'down' with the AI profile and its test overlay, so that a relay or fake
# OpenAI server left behind by an earlier AI run is removed as well.
$down = @('-p', $project, '-f', (Join-Path $root 'compose.yaml'), '-f', (Join-Path $root 'tests/e2e/ai.compose.yaml'), '--profile', 'ai', 'down', '-v')
$base = "http://127.0.0.1:$Port/backend"
$headers = @{ 'Origin' = "http://127.0.0.1:$Port"; 'X-Requested-With' = 'datacraft-web' }
$work = Join-Path ([System.IO.Path]::GetTempPath()) ("datacraft-backup-check-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$failures = New-Object System.Collections.Generic.List[string]

function Remove-TestVolume {
    # Only the disposable test project's volume, by its fixed name.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & docker volume rm "${project}_datacraft_storage" 2>&1 | Out-Null
    $ErrorActionPreference = $previous
}

function Check([bool]$condition, [string]$message) {
    if ($condition) { Write-Host "PASS  $message" } else { Write-Host "FAIL  $message"; $failures.Add($message) }
}

function Api([string]$method, [string]$path, $body = $null) {
    $options = @{ Method = $method; Uri = "$base$path"; Headers = $headers; UseBasicParsing = $true }
    if ($null -ne $body) {
        $options.ContentType = 'application/json; charset=utf-8'
        $options.Body = [System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 20 -Compress))
    }
    $response = Invoke-WebRequest @options
    $text = [System.Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray())
    if ($text) { return $text | ConvertFrom-Json }
}

function Invoke-Script([string]$script, [string[]]$arguments) {
    # Runs another script of this folder and keeps its output in the work log.
    # Windows PowerShell 5.1 turns redirected native stderr into errors, so the
    # call runs with 'Continue' and is judged by its exit code and output only.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $script) @arguments 2>&1
        $code = $LASTEXITCODE
        $lines = @($output | ForEach-Object { "$_" })
        Add-Content -Path (Join-Path $work 'scripts.log') -Value ($lines -join [Environment]::NewLine)
        return [pscustomobject]@{ ExitCode = $code; Output = $lines }
    }
    finally { $ErrorActionPreference = $previous }
}

function Start-Stack {
    & docker compose -p $project up --build -d | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'docker compose up failed' }
    foreach ($attempt in 1..90) {
        $state = (& docker compose -p $project ps --format '{{.Service}}={{.Health}}') -join ' '
        if ($state -match 'api=healthy' -and $state -match 'web=healthy') { return }
        Start-Sleep -Seconds 2
    }
    throw 'the test stack did not become healthy'
}

function Get-Sha256([string]$path) {
    $response = Invoke-WebRequest -Uri "$base$path" -Headers $headers -UseBasicParsing
    $sha = [System.Security.Cryptography.SHA256]::Create()
    return ([System.BitConverter]::ToString($sha.ComputeHash($response.RawContentStream.ToArray())) -replace '-', '').ToLowerInvariant()
}

# Everything the API says about the stored work, as one comparable text.
function Get-Fingerprint {
    $parts = [ordered]@{}
    $datasets = Api GET '/datasets?limit=1000'
    foreach ($item in @($datasets.items | Sort-Object name)) {
        $detail = Api GET "/datasets/$($item.id)"
        foreach ($version in @($detail.versions)) {
            $page = Api GET "/datasets/$($item.id)/versions/$($version.id)/preview?limit=100"
            $parts["dataset $($item.name) v$($version.version_number)"] = @{
                rows = $version.row_count; sha = $version.content_sha256; columns = $version.columns; preview = $page.rows
            }
            $reports = Api GET "/quality-reports?dataset_version_id=$($version.id)"
            foreach ($report in @($reports.items)) {
                $full = Api GET "/quality-reports/$($report.id)"
                $parts["quality $($report.id)"] = @{ findings = $full.findings; columns = $full.columns; duplicates = $full.duplicates }
            }
            $files = Api GET "/exports?dataset_version_id=$($version.id)"
            foreach ($file in @($files.items)) {
                $parts["export $($file.id)"] = @{ sha = $file.sha256; download = (Get-Sha256 "/exports/$($file.id)") }
            }
        }
    }
    $pipelines = Api GET '/pipelines?limit=1000'
    foreach ($item in @($pipelines.items | Sort-Object name)) {
        $pipeline = Api GET "/pipelines/$($item.id)"
        $runs = Api GET "/pipelines/$($item.id)/runs"
        $parts["pipeline $($item.name)"] = @{
            graph = $pipeline.current_revision.graph; revision = $pipeline.current_revision.revision_number
            runs = @($runs.items | ForEach-Object { @{ id = $_.id; status = $_.status; inputs = $_.inputs; output = $_.output_version_id; rows = $_.row_count } })
        }
    }
    $charts = Api GET '/charts?limit=1000'
    foreach ($item in @($charts.items | Sort-Object name)) {
        $data = Api GET "/charts/$($item.id)/data"
        $parts["chart $($item.name)"] = @{ config = $item.config; version = $item.dataset_version_id; data = $data }
    }
    $dashboards = Api GET '/dashboards?limit=1000'
    foreach ($item in @($dashboards.items | Sort-Object name)) {
        $dashboard = Api GET "/dashboards/$($item.id)"
        $parts["dashboard $($item.name)"] = @{ widgets = $dashboard.widgets }
    }
    $saved = Api GET '/sql/saved-queries'
    foreach ($item in @($saved.items | Sort-Object name)) {
        $parts["saved query $($item.name)"] = @{ sql = $item.sql; updated = $item.updated_at }
    }
    return ($parts | ConvertTo-Json -Depth 30 -Compress)
}

Push-Location $root
try {
    & docker compose @down | Out-Null
    Remove-TestVolume
    Start-Stack

    # --- seed ---------------------------------------------------------------
    $csv = Join-Path $work 'sales.csv'
    $lines = @('order_id,region,amount,sold_on', '1,Seoul,1200,2026-01-03', '2,Busan,800,2026-01-20',
        '2,Busan,800,2026-01-20', '3,,,2026-02-01', '4,Seoul,300,2026-02-11', '5,Daegu,=1+1,2026-03-09')
    [System.IO.File]::WriteAllText($csv, ($lines -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))
    $imported = & curl.exe -s -f -X POST "$base/datasets/import" -H "Origin: http://127.0.0.1:$Port" `
        -H 'X-Requested-With: datacraft-web' -F "file=@$csv;type=text/csv" | ConvertFrom-Json
    $versionId = $imported.version.id
    Check ($null -ne $versionId) 'a CSV was imported'

    $graph = @{
        schema_version = 1
        nodes = @(
            @{ id = 'src'; type = 'source'; params = @{ dataset_version_id = $versionId } },
            @{ id = 'dedupe'; type = 'drop_duplicates'; params = @{} },
            @{ id = 'out'; type = 'output'; params = @{ dataset_name = 'clean sales' } }
        )
        edges = @(
            @{ source = 'src'; target = 'dedupe'; target_handle = 'input' },
            @{ source = 'dedupe'; target = 'out'; target_handle = 'input' }
        )
        settings = @{}
    }
    $pipeline = Api POST '/pipelines' @{ name = 'backup check'; graph = $graph }
    $run = Api POST "/pipelines/$($pipeline.id)/run"
    foreach ($attempt in 1..60) {
        $run = Api GET "/pipeline-runs/$($run.id)"
        if ($run.status -ne 'queued' -and $run.status -ne 'running') { break }
        Start-Sleep -Milliseconds 500
    }
    Check ($run.status -eq 'succeeded') 'the pipeline run succeeded'

    $chart = Api POST '/charts' @{
        name = 'sales by region'; dataset_version_id = $run.output_version_id
        config = @{ chart_type = 'bar'; x = 'region'; y = @{ function = 'count' } }
    }
    $dashboard = Api POST '/dashboards' @{ name = 'backup board' }
    Api PUT "/dashboards/$($dashboard.id)" @{ widgets = @(@{ chart_id = $chart.id; x = 0; y = 0; w = 6; h = 4 }) } | Out-Null
    Api POST '/quality-reports' @{ dataset_version_id = $versionId } | Out-Null
    Api POST "/datasets/$($imported.dataset.id)/versions/$versionId/export" @{ format = 'csv' } | Out-Null
    Api POST "/datasets/$($run.output_dataset_id)/versions/$($run.output_version_id)/export" @{ format = 'parquet' } | Out-Null
    Api POST '/sql/saved-queries' @{ name = 'sales by region'; sql = 'SELECT region, count(*) AS n FROM "clean sales" GROUP BY 1' } | Out-Null
    Check ($null -eq (Api GET '/settings/storage').last_backup) 'no backup is recorded before the first one'

    $before = Get-Fingerprint
    Check ($before.Length -gt 1000) 'the stored work was recorded'

    # --- back up, remove, restore ----------------------------------------------
    $backup = Invoke-Script 'backup.ps1' @('-Project', $project, '-OutDir', $work)
    $archive = $backup.Output[-1]
    Check ($backup.ExitCode -eq 0 -and (Test-Path $archive)) 'backup.ps1 wrote an archive'
    Check ((Api GET '/health').status -eq 'ok') 'the API is running again after the backup'
    $recorded = (Api GET '/settings/storage').last_backup
    Check ($null -ne $recorded -and $recorded.file_name -eq (Split-Path -Leaf $archive)) 'the app shows the backup that was just made'

    # Restoring over existing data without -Replace is refused and changes nothing.
    $refused = Invoke-Script 'restore.ps1' @('-Project', $project, '-Archive', $archive)
    Check ($refused.ExitCode -ne 0 -and ($refused.Output -join ' ') -match 'already holds data') 'a restore over existing data without -Replace is refused'

    # A damaged archive is refused before anything is touched.
    $damaged = Join-Path $work 'damaged.tar.gz'
    $bytes = [System.IO.File]::ReadAllBytes($archive)
    $bytes[$bytes.Length - 20] = $bytes[$bytes.Length - 20] -bxor 0xFF
    [System.IO.File]::WriteAllBytes($damaged, $bytes)
    Copy-Item "$archive.sha256" "$damaged.sha256"
    $damagedRun = Invoke-Script 'restore.ps1' @('-Project', $project, '-Archive', $damaged)
    Check ($damagedRun.ExitCode -ne 0 -and ($damagedRun.Output -join ' ') -match 'checksum') 'a damaged archive is refused'

    # The test volume only: remove it, restore into a clean volume, start again.
    & docker compose @down | Out-Null
    $volumes = & docker volume ls --quiet --filter "name=${project}_datacraft_storage"
    Check (@($volumes).Count -eq 0 -or -not @($volumes)[0]) 'the test volume was removed'
    $restoredRun = Invoke-Script 'restore.ps1' @('-Project', $project, '-Archive', $archive)
    Check ($restoredRun.ExitCode -eq 0) 'restore.ps1 restored into a clean volume'
    # A volume made by restore.ps1 belongs to the Compose project like one Compose made,
    # so 'down -v' of the test project removes it again.
    # (No double quotes in the template: Windows PowerShell 5.1 strips them from native arguments.)
    $labels = & docker volume inspect "${project}_datacraft_storage" --format '{{json .Labels}}' | ConvertFrom-Json
    $owner = if ($labels) { $labels.'com.docker.compose.project' } else { '' }
    Check ($owner -eq $project) "the restored volume is labelled for project $project ($owner)"
    Start-Stack

    $health = Api GET '/health'
    Check ($health.status -eq 'ok' -and $health.checks.consistency -eq 'ok') 'health and consistency are ok after the restore'
    $after = Get-Fingerprint
    Check ($after -eq $before) 'datasets, pipelines, runs, charts, dashboards, quality reports, exports and saved queries are identical'
    # The record is written after the archive, so the restored volume holds the one
    # before it (none here).
    Check ($null -eq (Api GET '/settings/storage').last_backup) 'the restored volume holds the backup record it had when it was backed up'

    # The restored data is usable, not only readable.
    $again = Api POST '/sql/query' @{ query_id = [guid]::NewGuid().ToString(); sql = 'SELECT count(*) AS n FROM "clean sales"' }
    Check ($again.rows[0][0] -eq 5) 'a query over the restored data returns the expected result'
}
finally {
    if (-not $Keep) {
        & docker compose @down | Out-Null
        Remove-TestVolume
    }
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
    Remove-Item Env:WEB_PORT -ErrorAction SilentlyContinue
    if ($null -eq $previousProfiles) { Remove-Item Env:COMPOSE_PROFILES -ErrorAction SilentlyContinue }
    else { $env:COMPOSE_PROFILES = $previousProfiles }
    Pop-Location
}

if ($failures.Count -gt 0) {
    Write-Host "$($failures.Count) check(s) failed."
    exit 1
}
Write-Host 'All backup and restore checks passed.'
exit 0
