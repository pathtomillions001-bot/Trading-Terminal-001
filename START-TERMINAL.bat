@echo off
title Trading Terminal
cd /d "%~dp0"

rem Portable run from this folder (external drive is fine). Uses the Node copy sitting
rem in the "node" folder next to this file when there is one, otherwise Node on PATH.
set "NODE=node"
if exist "%~dp0node\node.exe" set "NODE=%~dp0node\node.exe"

"%NODE%" --version >nul 2>nul
if errorlevel 1 goto NONODE

if exist "node_modules\ws\package.json" goto RUN
echo First run from this folder: installing packages, one moment...
if exist "%~dp0node\npm.cmd" call "%~dp0node\npm.cmd" install
if not exist "%~dp0node\npm.cmd" call npm install
if errorlevel 1 goto FAIL

:RUN
start "" http://localhost:4700
echo.
echo Trading Terminal is running now. Leave this window open; close it to stop.
echo.
"%NODE%" --disable-warning=ExperimentalWarning src/index.js
pause
exit /b 0

:NONODE
echo Node.js was not found.
echo Install Node 22 LTS from https://nodejs.org
echo ...or unzip the official Windows zip from that site into a folder called
echo "node" right next to this file, so this exists:
echo   %~dp0node\node.exe
pause
exit /b 1

:FAIL
echo Something went wrong during install. Scroll up to see the message.
pause
exit /b 1
