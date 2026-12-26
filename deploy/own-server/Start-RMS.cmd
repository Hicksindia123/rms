@echo off
rem One-click start of the RMS own server: double-click this file.
rem Starts Docker Desktop if needed, then the RMS server, then opens RMS in the browser.
title Start RMS server
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-rms.ps1"
echo.
pause
