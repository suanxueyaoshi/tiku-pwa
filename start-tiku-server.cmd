@echo off
cd /d "%~dp0"
call "%~dp0start-sync-backend.cmd"
netstat -ano | findstr ":5177" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 exit /b 0
start "Tiku Server" /min cmd /c "node tools\dev-server.mjs"
exit /b 0
