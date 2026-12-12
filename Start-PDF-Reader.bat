@echo off
rem Field PDF Reader launcher - starts a tiny local server (this computer only) and opens the browser.
cd /d "%~dp0"
title Field PDF Reader (close to stop)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port 8765
if errorlevel 1 pause
