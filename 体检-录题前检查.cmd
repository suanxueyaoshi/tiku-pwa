@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 提库 · 录题前体检
echo.
node tools\check-backend.mjs
echo.
echo 上面如果显示「有问题」，请先按提示处理，再去录题。
echo 本窗口可以直接关闭。
echo.
pause
