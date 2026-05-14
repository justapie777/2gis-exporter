Write-Host "========================================" -ForegroundColor Cyan
Write-Host "MapGL Capture - Build Script" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Check if node_modules exists
if (-Not (Test-Path "node_modules")) {
    Write-Host "Installing dependencies..." -ForegroundColor Yellow
    npm install
    if ($LASTEXITCODE -ne 0) {
        Write-Host "ERROR: npm install failed!" -ForegroundColor Red
        exit 1
    }
    Write-Host "Dependencies installed successfully!" -ForegroundColor Green
} else {
    Write-Host "Dependencies already installed." -ForegroundColor Green
}

Write-Host ""
Write-Host "Building native addon (optional)..." -ForegroundColor Yellow
npm run addon:build
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARNING: Native addon build failed. App will use JavaScript fallback." -ForegroundColor Yellow
} else {
    Write-Host "Native addon built successfully!" -ForegroundColor Green
}

Write-Host ""
Write-Host "Building portable EXE..." -ForegroundColor Yellow
npm run build
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: Build failed!" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host "Build completed successfully!" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host ""

# Check if dist folder exists and show EXE
if (Test-Path "dist") {
    Write-Host "EXE file location:" -ForegroundColor Cyan
    Get-ChildItem "dist" -Filter "*.exe" | ForEach-Object {
        Write-Host "  $($_.FullName)" -ForegroundColor White
        Write-Host "  Size: $([math]::Round($_.Length / 1MB, 2)) MB" -ForegroundColor Gray
    }
} else {
    Write-Host "WARNING: dist folder not found!" -ForegroundColor Red
}

Write-Host ""
Write-Host "Press any key to exit..."
$null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
