@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 提库 · 预览服务器（自动重启）
echo ============================================
echo  提库 · 预览服务器
echo  这个窗口可以最小化，别关掉
echo  关掉 = 网页打不开（刷新报 ERR_FAILED）
echo  要停：双击「停止服务器.cmd」
echo ============================================
echo.

rem 手动停止时，停止脚本会放这个标记；下次启动先清掉
if exist "_tools\watchdog.stop" del "_tools\watchdog.stop" >nul 2>&1

:loop
echo [%date% %time%] 启动服务器...
node tools\dev-server.mjs
echo.
if exist "_tools\watchdog.stop" (
  echo [%date% %time%] 收到停止标记，不再重启。
  del "_tools\watchdog.stop" >nul 2>&1
  timeout /t 2 /nobreak >nul
  exit /b 0
)
echo [%date% %time%] 服务器停了（可能是端口被占或崩溃），3 秒后自动重启
timeout /t 3 /nobreak >nul
goto loop
