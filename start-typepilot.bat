@echo off
setlocal
cd /d "%~dp0"
title TypePilot Offline Server

set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE_EXE (
  echo Node.js 22.5 or newer is required to run TypePilot on Windows.
  echo Install it once from https://nodejs.org/ and then run this file again.
  echo.
  pause
  exit /b 1
)

echo Starting TypePilot offline server (database: data\tgurudb.db)...
echo Your browser will open automatically. Keep this window open while using TypePilot.
echo.
"%NODE_EXE%" server.js --open %*
if errorlevel 1 pause
