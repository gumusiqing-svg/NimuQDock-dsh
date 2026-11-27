@echo off
cd /d "%~dp0app"
"%~dp0app\node\node.exe" src/main.js >> "%~dp0bridge.log" 2>&1
