@echo off
rem Started hidden by "Iniciar Clip IA": runs the video worker loop with its output in the logs folder.
cd /d "%~dp0.."
set "CLIPIA_LOGS=%LOCALAPPDATA%\clip-ia\logs"
if not exist "%CLIPIA_LOGS%" mkdir "%CLIPIA_LOGS%"
call "%~dp0worker-loop.cmd" "%CLIPIA_LOGS%\worker.log"
