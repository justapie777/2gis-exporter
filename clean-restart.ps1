# Принудительная очистка и перезапуск 2GIS Capture

Write-Host "╔══════════════════════════════════════════════════════════╗" -ForegroundColor Cyan
Write-Host "║     2GIS Capture - Full Clean & Restart                  ║" -ForegroundColor Cyan
Write-Host "╚══════════════════════════════════════════════════════════╝" -ForegroundColor Cyan
Write-Host ""

# 1. Убиваем все процессы Electron
Write-Host "[1/5] Killing Electron processes..." -ForegroundColor Yellow
Get-Process | Where-Object {
    $_.ProcessName -like "*electron*" -or 
    $_.ProcessName -like "*2GIS*" -or 
    $_.MainWindowTitle -like "*2GIS*"
} | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
Write-Host "   ✓ All processes killed" -ForegroundColor Green

# 2. Очищаем кэш AppData
Write-Host "[2/5] Clearing AppData cache..." -ForegroundColor Yellow
$appDataPaths = @(
    "$env:APPDATA\mapgl-capture-app",
    "$env:APPDATA\2gis-capture",
    "$env:LOCALAPPDATA\mapgl-capture-app"
)

foreach ($path in $appDataPaths) {
    if (Test-Path $path) {
        Remove-Item -Recurse -Force $path -ErrorAction SilentlyContinue
        Write-Host "   ✓ Cleared: $path" -ForegroundColor Green
    }
}

# 3. Очищаем кэш npm
Write-Host "[3/5] Clearing npm cache..." -ForegroundColor Yellow
if (Test-Path "node_modules\.cache") {
    Remove-Item -Recurse -Force "node_modules\.cache" -ErrorAction SilentlyContinue
    Write-Host "   ✓ npm cache cleared" -ForegroundColor Green
}

# 4. Пересобираем native addon
Write-Host "[4/5] Rebuilding native addon..." -ForegroundColor Yellow
Set-Location "native-addon"
& node-gyp rebuild 2>&1 | Out-Null
Set-Location ".."
Write-Host "   ✓ Native addon rebuilt" -ForegroundColor Green

# 5. Запускаем приложение
Write-Host "[5/5] Starting application..." -ForegroundColor Yellow
Write-Host ""
Write-Host "Starting Electron in development mode..." -ForegroundColor Cyan
Write-Host "DevTools will open automatically" -ForegroundColor Gray
Write-Host ""

$env:NODE_ENV = "development"
& electron . --disable-http-cache --disable-gpu-cache --disable-cache
