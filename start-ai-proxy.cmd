@echo off
chcp 65001 >nul
title Tiku AI Proxy
cd /d "%~dp0"
call npm run ai:proxy
echo.
echo Proxy stopped. You can close this window.
pause >nul
