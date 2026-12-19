@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 提库 · 排错启动（正常请用无黑框的 vbs）
echo 这个窗口只用来排错：正常启动请双击「启动提库.vbs」或桌面的「启动提库（无黑框）」。
echo 下面如果报错，把最后几行发我。
echo.
node tools\launch-pwa.mjs
echo.
echo 服务已经交给后台；这个窗口可以关掉。
pause
