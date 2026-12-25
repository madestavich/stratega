@echo off
rem Stratega bots: battle viewer. Opens http://localhost:8090/ in the browser.
rem Double-click, or run: bots\viewer.cmd --port 8091
rem Stop: Ctrl+C.
chcp 65001 >nul
cd /d "%~dp0.."
node bots\viewer-server.mjs --open %*
pause
