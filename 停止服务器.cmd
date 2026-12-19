@echo off
chcp 65001 >nul
title 提库 · 停止预览服务器
echo.
echo  正在停掉本地预览服务器（端口 5177）...
echo.

rem 先给自动重启窗口放停止标记，否则杀掉 node 后它 3 秒又拉起来
if not exist "_tools" mkdir "_tools" >nul 2>&1
echo stop > "_tools\watchdog.stop"

for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5177" ^| findstr "LISTENING"') do (
  echo  结束进程 %%a
  taskkill /F /PID %%a >nul 2>&1
)

echo.
echo  已停。自动重启窗口会在 3 秒内自己退出。
echo  下次用：双击「启动预览.cmd」
echo.
pause
