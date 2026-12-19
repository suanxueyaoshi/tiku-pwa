@echo off
rem Compatibility entry: same as start-tiku-server.cmd (cloud sync + dev server).
rem Keep this filename: start-tiku.vbs and older desktop shortcuts still call it.
call "%~dp0start-tiku-server.cmd"
exit /b 0
