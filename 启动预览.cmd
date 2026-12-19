@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo  提库 · 启动本地预览
echo ============================================
echo.

rem 已经在跑：不再起第二个，直接开浏览器
netstat -ano | findstr ":5177" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo 服务器已经在跑，直接打开浏览器...
  start "" http://127.0.0.1:5177
  timeout /t 2 >nul
  exit /b 0
)

echo 正在启动（窗口会最小化，可以不管它）...
echo 启动后浏览器会自动打开 http://127.0.0.1:5177
echo 要停止：双击「停止服务器.cmd」
echo.
start "提库预览" /min "%~dp0预览服务器-自动重启.cmd"
timeout /t 2 >nul
start "" http://127.0.0.1:5177
exit /b 0
