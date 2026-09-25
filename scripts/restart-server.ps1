# Restarts the Mata Memorial Chapel backend on the office server.
#
#     powershell -ExecutionPolicy Bypass -File .\scripts\restart-server.ps1
#
# Stops any running API process, starts a fresh one, and does not return until
# /health actually answers -- so a green message means the server is genuinely
# serving, not merely that a process was launched.
#
# Options:
#   -Public          force MARMATA_APP_ONLY=1 for this run (normally set in backend/.env)
#   -SkipTunnel      leave the Cloudflare Tunnel service alone
#   -Port <n>        default 8000
#   -TimeoutSeconds  how long to wait for /health (default 45)
#   -ProjectRoot     where the project lives; normally found automatically

[CmdletBinding()]
param(
  [switch]$Public,
  [switch]$SkipTunnel,
  [int]$Port = 8000,
  [int]$TimeoutSeconds = 45,
  [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'

# The project root is whichever folder holds backend\app\main.py, and we SEARCH
# for it rather than assuming this file sits in <root>\scripts\. That assumption
# broke the moment the script was copied to the Desktop: two levels up from
# C:\Users\USER\Desktop is C:\Users\USER, so it looked for C:\Users\USER\backend
# and died with a message that gave no hint of the real problem.
$scriptPath = $MyInvocation.MyCommand.Path
$scriptDir  = if ($scriptPath) { Split-Path -Parent $scriptPath } else { (Get-Location).Path }

$candidates = New-Object System.Collections.Generic.List[string]
if ($ProjectRoot)      { [void]$candidates.Add($ProjectRoot) }
if ($env:MARMATA_ROOT) { [void]$candidates.Add($env:MARMATA_ROOT) }
# Read the persisted value straight out of the registry too. setx / an Explorer
# environment change only reaches processes started afterwards, so without this
# a freshly set MARMATA_ROOT appears to do nothing until the next sign-in.
try {
  $persisted = (Get-ItemProperty -Path 'HKCU:\Environment' -Name 'MARMATA_ROOT' -ErrorAction Stop).MARMATA_ROOT
  if ($persisted) { [void]$candidates.Add([Environment]::ExpandEnvironmentVariables($persisted)) }
} catch { }
# the script's own folder, then each parent in turn
$walk = $scriptDir
while ($walk) {
  [void]$candidates.Add($walk)
  $parent = Split-Path -Parent $walk
  if (-not $parent -or $parent -eq $walk) { break }
  $walk = $parent
}

$ROOT = $null
foreach ($candidate in $candidates) {
  if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
  if (Test-Path (Join-Path $candidate 'backend\app\main.py')) {
    $ROOT = (Resolve-Path -LiteralPath $candidate).Path
    break
  }
}

if (-not $ROOT) {
  $lines = @('Could not find the MARMATA project - no backend\app\main.py under any of:')
  $lines += ($candidates | Where-Object { $_ } | ForEach-Object { "    $_" })
  $lines += ''
  $lines += 'Fix it in any one of these ways:'
  $lines += '  * Use a Desktop SHORTCUT to scripts\restart-server.bat instead of a copy'
  $lines += '    (a copy cannot see the project from where it sits).'
  $lines += '  * Pass the folder:   -ProjectRoot D:\path\to\marmata'
  $lines += '  * Set it once:       setx MARMATA_ROOT D:\path\to\marmata'
  throw ($lines -join [Environment]::NewLine)
}

$BackendDir = Join-Path $ROOT 'backend'
$LogDir     = Join-Path $ROOT 'logs'
$HealthUrl  = "http://127.0.0.1:$Port/health"
Write-Host "Project root: $ROOT"
if (-not (Test-Path (Join-Path $BackendDir '.env'))) {
  Write-Warning "backend\.env is missing -- the API will fail to reach the database. Copy .env.example and fill it in."
}

function Resolve-Python {
  # A project venv wins if one exists.
  foreach ($c in @((Join-Path $ROOT '.venv\Scripts\python.exe'), (Join-Path $BackendDir '..\.venv\Scripts\python.exe'))) {
    if (Test-Path $c) { return (Resolve-Path $c).Path }
  }

  # Then PATH -- but never the Windows Store stub under WindowsApps, which
  # resolves like a real python.exe and then exits without running anything.
  foreach ($cmd in (Get-Command python.exe -All -ErrorAction SilentlyContinue)) {
    if ($cmd.Source -and $cmd.Source -notmatch 'WindowsApps') {
      $v = & $cmd.Source --version 2>&1
      if ($LASTEXITCODE -eq 0 -and $v -match 'Python 3') { return $cmd.Source }
    }
  }

  # Finally the standard install locations. A scheduled task or a service runs
  # with a minimal PATH that often has no Python on it at all, so looking here
  # is what makes this work unattended.
  $patterns = @(
    "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe",
    "$env:ProgramFiles\Python3*\python.exe",
    "${env:ProgramFiles(x86)}\Python3*\python.exe",
    'C:\Python3*\python.exe'
  )
  foreach ($pattern in $patterns) {
    $hits = @(Get-ChildItem $pattern -ErrorAction SilentlyContinue | Sort-Object FullName -Descending)
    foreach ($hit in $hits) {
      $v = & $hit.FullName --version 2>&1
      if ($LASTEXITCODE -eq 0 -and $v -match 'Python 3') { return $hit.FullName }
    }
  }

  throw 'No usable Python found. Install Python 3 (or create a .venv) and re-run.'
}

function Get-ApiProcesses {
  # Match on the command line so we only ever touch OUR uvicorn, never some
  # unrelated Python the office may be running.
  Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -match 'uvicorn' -and $_.CommandLine -match 'app\.main:app' }
}

Write-Host "== Mata Memorial Chapel -- backend restart ==" -ForegroundColor Cyan

# ---------------------------------------------------------------- stop --------
$running = @(Get-ApiProcesses)
if ($running.Count -gt 0) {
  Write-Host "Stopping $($running.Count) running API process(es)..."
  foreach ($p in $running) {
    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch {
      Write-Warning "  could not stop PID $($p.ProcessId): $($_.Exception.Message)"
    }
  }
  Start-Sleep -Seconds 2
  if (@(Get-ApiProcesses).Count -gt 0) {
    Start-Sleep -Seconds 3
    if (@(Get-ApiProcesses).Count -gt 0) { throw 'An API process refused to stop -- restart aborted.' }
  }
  Write-Host "  stopped." -ForegroundColor Green
} else {
  Write-Host "No API process was running."
}

# Refuse to continue if something else still owns the port, rather than starting
# a server that will silently fail to bind.
$portOwner = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($portOwner) {
  $owner = Get-Process -Id $portOwner.OwningProcess -ErrorAction SilentlyContinue
  throw "Port $Port is still held by $($owner.ProcessName) (PID $($portOwner.OwningProcess)). Stop it and re-run."
}

# --------------------------------------------------------------- start --------
$python = Resolve-Python
New-Item -ItemType Directory -Force $LogDir | Out-Null
$stamp  = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$outLog = Join-Path $LogDir "backend_$stamp.out.log"
$errLog = Join-Path $LogDir "backend_$stamp.err.log"

if ($Public) { $env:MARMATA_APP_ONLY = '1' }

Write-Host "Starting API with $python"
# Redirection is handed to cmd rather than -RedirectStandardOutput on purpose:
# PowerShell keeps the redirected handles open, so the calling shell would not
# return until the server stopped -- the launcher would appear to hang.
$cmdLine = '"{0}" -m uvicorn app.main:app --host 127.0.0.1 --port {1} --app-dir . > "{2}" 2> "{3}"' -f $python, $Port, $outLog, $errLog
# /s plus one explicit outer quote pair: without /s, cmd applies its own quote
# stripping to an argument that already starts with a quote and mangles the line.
$proc = Start-Process -FilePath $env:ComSpec `
  -ArgumentList @('/d', '/s', '/c', "`"$cmdLine`"") `
  -WorkingDirectory $BackendDir `
  -WindowStyle Hidden `
  -PassThru

# --------------------------------------------------------------- verify -------
Write-Host "Waiting for $HealthUrl ..."
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$health = $null
while ((Get-Date) -lt $deadline) {
  if ($proc.HasExited) {
    Write-Host ""
    Write-Host "The API exited immediately (code $($proc.ExitCode)). Last error output:" -ForegroundColor Red
    if ((Test-Path $errLog) -and (Get-Item $errLog).Length -gt 0) {
      Get-Content $errLog -Tail 20 | ForEach-Object { "    $_" }
    } else {
      Write-Host "    (no log was written, so the interpreter never started -- check that" -ForegroundColor Red
      Write-Host "     $python exists and that backend\app\main.py is present)" -ForegroundColor Red
    }
    throw "Backend failed to start. Full log: $errLog"
  }
  try {
    $health = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 3 -ErrorAction Stop
    break
  } catch {
    Start-Sleep -Milliseconds 900
  }
}

if (-not $health) {
  throw "No response from $HealthUrl after $TimeoutSeconds seconds. Log: $errLog"
}

Write-Host ""
# $proc is the cmd wrapper; report the uvicorn process the office actually cares about.
$apiPid = (@(Get-ApiProcesses) | Select-Object -First 1).ProcessId
Write-Host "API is up (PID $(if ($apiPid) { $apiPid } else { $proc.Id }))." -ForegroundColor Green
Write-Host "  status:   $($health.status)"
Write-Host "  database: $($health.database)"
Write-Host "  logs:     $outLog"

if ($health.database -ne 'connected') {
  Write-Warning "The API is serving but cannot reach the database -- check DATABASE_URL in backend\.env."
}

# --------------------------------------------------------------- tunnel -------
if (-not $SkipTunnel) {
  $svc = Get-Service -Name 'cloudflared' -ErrorAction SilentlyContinue
  if ($svc) {
    Write-Host ""
    Write-Host "Restarting Cloudflare Tunnel service..."
    try {
      Restart-Service -Name 'cloudflared' -Force -ErrorAction Stop
      Start-Sleep -Seconds 2
      $svc = Get-Service -Name 'cloudflared'
      Write-Host "  cloudflared: $($svc.Status)" -ForegroundColor Green
    } catch {
      Write-Warning "  could not restart cloudflared: $($_.Exception.Message)"
      Write-Warning "  (needs an Administrator PowerShell)"
    }
  } else {
    Write-Host ""
    Write-Host "No cloudflared service installed -- the API is reachable on this machine only."
    Write-Host "See DEPLOY.md to publish it on matamemorial.com."
  }
}
