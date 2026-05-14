@echo off
echo ══════════════════════════════════════════════════════════
echo   2GIS Capture - Clean Restart
echo ═══════════════════════════════════════════════════════════
echo.

echo [1/3] Stopping Electron processes...
taskkill /F /IM electron.exe >nul 2>&1
taskkill /F /IM "2GIS Capture.exe" >nul 2>&1
timeout /t 2 /nobreak >nul

echo [2/3] Clearing Electron cache...
if exist "%APPDATA%\2gis-capture\Cache" (
    rmdir /s /q "%APPDATA%\2gis-capture\Cache"
    echo   ✓ Cache cleared
) else (
    echo   - No cache found
)

if exist "%APPDATA%\2gis-capture\GPUCache" (
    rmdir /s /q "%APPDATA%\2gis-capture\GPUCache"
    echo   ✓ GPU Cache cleared
)

if exist "%APPDATA%\2gis-capture\Code Cache" (
    rmdir /s /q "%APPDATA%\2gis-capture\Code Cache"
    echo   ✓ Code Cache cleared
)

echo.
echo [3/3] Starting application in dev mode...
echo.

npm run dev
