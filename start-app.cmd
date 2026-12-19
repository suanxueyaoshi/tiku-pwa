@echo off
chcp 65001 >nul
title Tiku PWA
cd /d "%~dp0"
start "Tiku-Server" cmd /k "start-server-local.cmd"
start "Tiku-PWA" cmd /k "npm run dev"
timeout /t 5 >nul
start "" http://127.0.0.1:5177/
exit
