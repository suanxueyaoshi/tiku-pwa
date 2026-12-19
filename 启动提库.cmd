@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 提库 · 本地服务器
echo ============================================
echo   提库 · 本地服务器
echo   这个窗口可以最小化，关掉网页就打不开
echo   要停止：双击「停止提库.cmd」
echo ============================================
echo.

rem 启动逻辑统一在 start-tiku-server.cmd（云同步 + 5177），这里只负责提示和开浏览器
call "%~dp0start-tiku-server.cmd"
timeout /t 1 >nul
start "" http://127.0.0.1:5177/
exit /b 0
