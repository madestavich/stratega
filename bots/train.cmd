@echo off
rem Stratega bots: continuous training on all CPU cores.
rem Double-click, or run: bots\train.cmd --workers 6
rem Stop: Ctrl+C (progress is saved; the next start continues).
chcp 65001 >nul
cd /d "%~dp0.."
node bots\local-train.mjs %*
pause
