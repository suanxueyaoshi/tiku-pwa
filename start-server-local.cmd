@echo off
chcp 65001 >nul
title Tiku Local AI Server
cd /d "%~dp0"
set AI_LOCAL_OPEN=1
echo Local AI server: http://127.0.0.1:8787
echo Local trial mode: no cloud login needed. Paste one API Key in Settings.
node server/src/app.js
pause
