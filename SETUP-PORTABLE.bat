@echo off
title Trading Terminal - one-time setup
cd /d "%~dp0"

rem One-time setup on this drive. Safe to run again. Afterwards just use START-TERMINAL.bat.

set "NODE=node"
if exist "%~dp0node\node.exe" set "NODE=%~dp0node\node.exe"
"%NODE%" --version >nul 2>nul
if errorlevel 1 goto NONODE

echo Installing the terminal's packages...
if exist "%~dp0node\npm.cmd" call "%~dp0node\npm.cmd" install
if not exist "%~dp0node\npm.cmd" call npm install
if errorlevel 1 goto FAIL

if not exist "data" mkdir "data"

echo.
echo Checking Python for the MT5 bridge...
py -3 --version >nul 2>nul
if not errorlevel 1 goto PYOK
where python >nul 2>nul
if not errorlevel 1 goto PYOK2
echo Python was not found. For MT5 auto-trading install Python 3 from https://www.python.org
echo (tick "Add python.exe to PATH" during install), then run this setup again.
echo The terminal itself works without Python - MT5 trading is the only part that needs it.
pause
exit /b 0

:PYOK
echo Installing the official MetaTrader5 package for Python...
py -3 -m pip install --upgrade MetaTrader5
goto DONE

:PYOK2
echo Installing the official MetaTrader5 package for Python...
python -m pip install --upgrade MetaTrader5
goto DONE

:DONE
echo.
echo Setup finished. Run START-TERMINAL.bat, then open the MT5 panel (bolt icon, left side)
echo and press "Test MT5 connection". Start with a DEMO broker account.
pause
exit /b 0

:NONODE
echo Node.js was not found.
echo Install Node 22 LTS from https://nodejs.org
echo ...or unzip the official Windows zip into a folder called "node" next to this file.
pause
exit /b 1

:FAIL
echo Something went wrong during install. Scroll up to see the message.
pause
exit /b 1
