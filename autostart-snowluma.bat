@echo off
setlocal
cd /d "%~dp0"
set "LOG=%~dp0autostart.log"
call :log "---- check start ----"

netstat -ano | findstr /R /C:":3001 .*LISTENING" >nul
if not errorlevel 1 goto bridge

:proto_down
call :log "SnowLuma path: 3001 down"
netstat -ano | findstr /R /C:":5099 .*LISTENING" >nul
if not errorlevel 1 goto snow_inject
call :log "starting SnowLuma..."
wscript //nologo "%~dp0run-snowluma.vbs"
ping -n 6 127.0.0.1 >nul

:snow_inject
call :log "inject into QQ..."
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0snowluma-inject.ps1" >nul 2>&1
set /a TRIES=0

:snow_wait
ping -n 6 127.0.0.1 >nul
netstat -ano | findstr /R /C:":3001 .*LISTENING" >nul
if not errorlevel 1 goto proto_ok
set /a TRIES+=1
if %TRIES% LSS 24 goto snow_wait
call :log "SnowLuma not ready: login QQ at http://127.0.0.1:5099 then re-run"
goto bridge

:proto_ok
call :log "protocol online (3001)"

:bridge
netstat -ano | findstr /R /C:":3100 .*LISTENING" >nul
if not errorlevel 1 goto checkbridge
call :log "starting bridge..."
wscript //nologo "%~dp0run-bridge.vbs"
ping -n 6 127.0.0.1 >nul

:checkbridge
if exist "%~dp0check-bridge.ps1" powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-bridge.ps1"
call :log "---- check end ----"
exit /b 0

:log
echo [%date% %time%] %~1>>"%LOG%"
exit /b 0
