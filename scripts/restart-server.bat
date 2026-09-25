@echo off
REM ===========================================================================
REM  Mata Memorial Chapel - restart the backend.  DOUBLE-CLICK THIS FILE.
REM
REM  Windows refuses to execute .ps1 on double-click (it opens Notepad instead),
REM  so this launcher runs restart-server.ps1 for you with the right flags.
REM
REM  Restarting the API needs NO special rights and always works.
REM  Restarting the Cloudflare Tunnel needs Administrator: to get that, right-
REM  click this file and choose "Run as administrator". This launcher does not
REM  try to elevate itself - doing so silently swallowed the real output.
REM
REM  Anything you pass here is forwarded to the script, e.g.
REM      restart-server.bat -SkipTunnel
REM      restart-server.bat -Port 8080 -TimeoutSeconds 90
REM
REM  Set MARMATA_NOPAUSE=1 to skip the "press any key" hold at the end.
REM ===========================================================================
setlocal EnableExtensions
title Mata Memorial Chapel - Restart Server

set "RC=1"
set "PS1=%~dp0restart-server.ps1"

if not exist "%PS1%" (
    echo.
    echo ERROR: restart-server.ps1 was not found next to this launcher.
    echo        expected at: "%PS1%"
    goto :hold
)

net session >nul 2>&1
if errorlevel 1 (
    echo Running WITHOUT Administrator rights.
    echo   - the API will restart normally
    echo   - the Cloudflare Tunnel will be left alone
    echo   To restart the tunnel too, close this window, then right-click
    echo   restart-server.bat and choose "Run as administrator".
) else (
    echo Running as Administrator - the Cloudflare Tunnel will be restarted too.
)
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" %*
set "RC=%ERRORLEVEL%"

echo.
if "%RC%"=="0" (
    echo Finished - the API is up.
) else (
    echo ============================================================
    echo  RESTART FAILED - exit code %RC%
    echo  Read the messages above; uvicorn's own output is in logs\.
    echo ============================================================
)

:hold
if not "%MARMATA_NOPAUSE%"=="1" (
    echo.
    echo Press any key to close this window...
    pause >nul
)
exit /b %RC%
