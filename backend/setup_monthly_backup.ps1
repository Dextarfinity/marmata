# Registers a monthly Windows Scheduled Task that backs up the MARMATA database
# to C:\DATABASE_MARMATA_BACKUP. Run this ONCE on the office server, in an
# **Administrator** PowerShell:
#
#     powershell -ExecutionPolicy Bypass -File .\setup_monthly_backup.ps1
#
# It schedules backup_db.py to run on the 1st of every month at 02:00, as SYSTEM,
# so it runs even when no one is logged in (the office PC stays on).

$ErrorActionPreference = "Stop"

$backendDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = Join-Path $backendDir "..\..\.venv\Scripts\python.exe"
$script = Join-Path $backendDir "backup_db.py"

if (-not (Test-Path $python)) { throw "Python venv not found at: $python" }
if (-not (Test-Path $script)) { throw "backup_db.py not found at: $script" }

$python = (Resolve-Path $python).Path
$script = (Resolve-Path $script).Path

$taskName = "MARMATA Monthly DB Backup"
$run = "`"$python`" `"$script`""

# /SC MONTHLY /D 1 = day 1 of every month; /ST 02:00 = 2 AM; SYSTEM + highest privileges.
schtasks /Create /TN $taskName /TR $run /SC MONTHLY /D 1 /ST 02:00 /RU SYSTEM /RL HIGHEST /F | Out-Null

Write-Host "Scheduled task '$taskName' registered." -ForegroundColor Green
Write-Host "  Runs: day 1 of every month at 02:00 -> C:\DATABASE_MARMATA_BACKUP"
Write-Host "  Test it right now with:"
Write-Host "      schtasks /Run /TN `"$taskName`""
Write-Host "  Remove it later with:"
Write-Host "      schtasks /Delete /TN `"$taskName`" /F"
