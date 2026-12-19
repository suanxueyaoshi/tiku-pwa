@echo off
cd /d "%~dp0"
netstat -ano | findstr ":8787" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 exit /b 0
start "Tiku Sync" /min cmd /c "node server\src\app.js"
exit /b 0
