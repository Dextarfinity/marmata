# Registers a Windows Scheduled Task that backs up the Mata Memorial Chapel
# database to C:\DATABASE_MARMATA_BACKUP. Run ONCE on the office server, from an
# **Administrator** PowerShell:
#
#     powershell -ExecutionPolicy Bypass -File .\setup_backup_task.ps1
#
# Defaults to a DAILY 02:00 backup. Daily rather than monthly is deliberate: the
# office records payments every working day, so a monthly schedule risks losing
# up to a month of collections, beneficiaries and claims after a disk failure.
# Override if you really want a different cadence:
#
#     .\setup_backup_task.ps1 -Frequency MONTHLY -At 02:00
#
# The task runs as SYSTEM so it fires even when nobody is logged in.

[CmdletBinding()]
param(
  [ValidateSet('DAILY', 'WEEKLY', 'MONTHLY')]
  [string]$Frequency = 'DAILY',

  [string]$At = '02:00',

  # How many dumps to keep. Each is ~20 MB today, so 30 daily dumps ~ 600 MB.
  [int]$Keep = 30,

  [string]$TaskName = 'Mata Memorial Chapel DB Backup'
)

$ErrorActionPreference = 'Stop'

$backendDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $backendDir 'backup_db.py'
if (-not (Test-Path $script)) { throw "backup_db.py not found at: $script" }
$script = (Resolve-Path $script).Path

# Find a real Python. A project venv is preferred when present, otherwise fall
# back to the interpreter on PATH -- but never to the Windows Store stub, which
# is a redirector that exits without running anything.
function Resolve-Python {
  $candidates = @(
    (Join-Path $backendDir '..\.venv\Scripts\python.exe'),
    (Join-Path $backendDir '..\..\.venv\Scripts\python.exe')
  )
  foreach ($c in $candidates) {
    if (Test-Path $c) { return (Resolve-Path $c).Path }
  }
  foreach ($cmd in (Get-Command python.exe -All -ErrorAction SilentlyContinue)) {
    if ($cmd.Source -and $cmd.Source -notmatch 'WindowsApps') {
      # Confirm it actually runs -- the stub resolves but produces no version.
      $v = & $cmd.Source --version 2>&1
      if ($LASTEXITCODE -eq 0 -and $v -match 'Python 3') { return $cmd.Source }
    }
  }

  # Standard install locations. This matters most here: the task runs as SYSTEM
  # with a minimal PATH that usually has no Python on it, so resolving to an
  # absolute path now is what keeps the nightly backup working unattended.
  $patterns = @(
    "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe",
    "$env:ProgramFiles\Python3*\python.exe",
    "${env:ProgramFiles(x86)}\Python3*\python.exe",
    'C:\Python3*\python.exe'
  )
  foreach ($pattern in $patterns) {
    foreach ($hit in @(Get-ChildItem $pattern -ErrorAction SilentlyContinue | Sort-Object FullName -Descending)) {
      $v = & $hit.FullName --version 2>&1
      if ($LASTEXITCODE -eq 0 -and $v -match 'Python 3') { return $hit.FullName }
    }
  }

  throw 'No usable Python found. Install Python 3 (or create a .venv) and re-run.'
}

$python = Resolve-Python
Write-Host "Python:  $python"
Write-Host "Script:  $script"

# The task runs as SYSTEM, which cannot always read a per-user Python install.
if ($python -like "$env:USERPROFILE*" -or $python -like '*\Users\*') {
  Write-Warning "That Python lives in a user profile. The task runs as SYSTEM, which may not be"
  Write-Warning "able to execute it. If the task reports 0x1 or 'Access is denied', reinstall"
  Write-Warning "Python for all users (or point the task at a machine-wide interpreter)."
  Write-Warning "Verify with:  schtasks /Run /TN `"$TaskName`"  then check C:\DATABASE_MARMATA_BACKUP"
}

# A plain "python script --keep N" command. Setting an environment variable here
# instead (set VAR=x && ...) is rejected by schtasks, which parses && itself.
$run = "`"$python`" `"$script`" --keep $Keep"

$args = @('/Create', '/TN', $TaskName, '/TR', $run, '/SC', $Frequency, '/ST', $At, '/RU', 'SYSTEM', '/RL', 'HIGHEST', '/F')
if ($Frequency -eq 'MONTHLY') { $args += @('/D', '1') }

schtasks @args | Out-Null
if ($LASTEXITCODE -ne 0) { throw "schtasks failed with exit code $LASTEXITCODE (are you running as Administrator?)" }

Write-Host ""
Write-Host "Scheduled task '$TaskName' registered." -ForegroundColor Green
Write-Host "  Schedule:  $Frequency at $At"
Write-Host "  Output:    C:\DATABASE_MARMATA_BACKUP  (keeping the newest $Keep dumps)"
Write-Host ""
Write-Host "  Run it now to confirm:   schtasks /Run /TN `"$TaskName`""
Write-Host "  Check the last result:   schtasks /Query /TN `"$TaskName`" /V /FO LIST"
Write-Host "  Remove it later:         schtasks /Delete /TN `"$TaskName`" /F"
Write-Host ""
Write-Host "A backup is only real once you've restored it. Test with:" -ForegroundColor Yellow
Write-Host "  createdb -U postgres mata_restore_test"
Write-Host "  psql -U postgres -d mata_restore_test -f C:\DATABASE_MARMATA_BACKUP\<newest>.sql"
