@echo off
rem Stratega bots: continuous training on all CPU cores.
rem Double-click (asks for match settings), or run: bots\train.cmd --workers 6 --gold 2000
rem Stop: Ctrl+C (progress is saved; the next start continues).
chcp 65001 >nul
cd /d "%~dp0.."
if "%~1"=="" (node bots\local-train.mjs --ask) else (node bots\local-train.mjs %*)
pause
