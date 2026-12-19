@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -Command "try { $r = Invoke-WebRequest 'http://127.0.0.1:5177/version.json' -UseBasicParsing -TimeoutSec 3; Write-Host '服务器活着，当前版本：' -NoNewline; Write-Host $r.Content -ForegroundColor Green } catch { Write-Host '服务器没在跑' -ForegroundColor Yellow }"
echo.
choice /c YN /m "要现在启动服务器吗（Y=启动 / N=退出）"
if errorlevel 2 goto :eof
start "" cmd /c "node tools\dev-server.mjs"
timeout /t 3 >nul
start http://127.0.0.1:5177