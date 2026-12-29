@echo off
title Elenchus
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Elenchus needs Node 24 or newer. Get it from https://nodejs.org
  pause
  exit /b 1
)
node launcher\start.mjs %*
if errorlevel 1 pause
