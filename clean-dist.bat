@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title 2GIS Capture - clean dist only

echo Stopping app if running...
taskkill /IM "2GIS-Capture.exe" /F >nul 2>&1
taskkill /IM "2GIS Capture.exe" /F >nul 2>&1
timeout /t 2 /nobreak >nul

echo Running npm run clean:dist ...
call npm run clean:dist
set "ERR=%ERRORLEVEL%"

echo.
if %ERR% neq 0 (
  echo clean:dist finished with errors (code %ERR%). See report above.
) else (
  echo All known build folders removed from project root.
)
echo.
pause
endlocal
exit /b %ERR%
