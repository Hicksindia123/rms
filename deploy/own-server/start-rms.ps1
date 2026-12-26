<#
.SYNOPSIS
    One-click start of the RMS own server (used by Start-RMS.cmd).

.DESCRIPTION
    1. Starts Docker Desktop if its engine is not running (it does not always start by itself
       after a reboot) and waits until the engine answers.
    2. Starts the RMS stack with `rms.ps1 up` (database, login, storage, API, web app, tunnel).
    3. Opens the RMS address in the browser.
    Safe to run when everything is already running: nothing is restarted or lost.
#>
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Test-DockerEngine {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
    $ok = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $saved
    return $ok
}

Write-Host "`n==> Checking Docker" -ForegroundColor Cyan
if (-not (Test-DockerEngine)) {
    $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not (Test-Path $exe)) {
        Write-Host "ERROR: Docker Desktop is not installed at $exe" -ForegroundColor Red
        exit 1
    }
    Write-Host '    starting Docker Desktop (this can take a minute or two)'
    Start-Process $exe
    $deadline = (Get-Date).AddMinutes(5)
    while (-not (Test-DockerEngine)) {
        if ((Get-Date) -gt $deadline) {
            Write-Host 'ERROR: Docker did not start within 5 minutes. Open Docker Desktop and check it, then run this again.' -ForegroundColor Red
            exit 1
        }
        Start-Sleep -Seconds 5
    }
}
Write-Host '    Docker is running'

& (Join-Path $Here 'rms.ps1') up
if ($LASTEXITCODE -ne 0) {
    Write-Host 'ERROR: the RMS server did not start (see the messages above).' -ForegroundColor Red
    exit 1
}

# Open the public address (fixed-address mode), else the local one.
$url = 'http://localhost:18090'
$envFile = Join-Path $Here '.env'
if (Test-Path $envFile) {
    $line = Get-Content $envFile | Where-Object { $_ -match '^RMS_WEB_URL=' } | Select-Object -First 1
    if ($line) {
        $value = ($line -replace '^RMS_WEB_URL=', '').Trim().Trim('"')
        if ($value -match '^https?://') { $url = $value }
    }
}
Write-Host "`n==> RMS is running: $url" -ForegroundColor Green
Start-Process $url
