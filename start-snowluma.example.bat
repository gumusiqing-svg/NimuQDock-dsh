@echo off
rem 复制为 snowluma\start-snowluma.bat 后使用（路径按你的实际安装位置改）
cd /d "%~dp0pkg"
node.exe index.mjs >> "%~dp0snowluma.log" 2>&1
