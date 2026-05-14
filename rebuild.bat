@echo off
setlocal EnableExtensions
cd /d "%~dp0"

REM ASCII only: cmd.exe often mangles UTF-8 without BOM
title 2GIS Capture - rebuild

echo.
echo Stopping 2GIS Capture if running...
taskkill /IM "2GIS-Capture.exe" /F >nul 2>&1
taskkill /IM "2GIS Capture.exe" /F >nul 2>&1
timeout /t 2 /nobreak >nul

echo Clean + portable build...
echo.

call npm run rebuild
set "ERR=%ERRORLEVEL%"

echo.
if %ERR% neq 0 (
  echo BUILD FAILED (code %ERR%).
  echo Close the app launched from dist and Explorer windows inside dist, then run this again.
) else (
  echo OK: dist\2GIS-Capture.exe
)
echo.
pause
endlocal
exit /b %ERR%
