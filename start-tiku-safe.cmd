@echo off
chcp 65001 >nul
cd /d "%~dp0"
node tools\launch-pwa-safe.mjs --open
if errorlevel 1 (
  echo.
  echo 安全启动未完成。数据预检失败时不会自动修改或迁移数据。
  pause
)
