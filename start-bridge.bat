@echo off
set "APP=%~dp0"
if exist "%~dp0app\src\main.js" set "APP=%~dp0app\"
cd /d "%APP%"
set "NODE=node.exe"
if exist "%APP%node\node.exe" set "NODE=%APP%node\node.exe"
"%NODE%" src/main.js >> "%~dp0bridge.log" 2>&1
