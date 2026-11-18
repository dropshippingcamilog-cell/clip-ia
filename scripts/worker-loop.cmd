@echo off
rem Keeps the video worker running: restarts it 5 s after it stops, or waits 60 s when another worker is already active.
rem Usage: worker-loop.cmd [log file]. Without a log file the output goes to this console.
rem --watch reloads the worker when its source modules change, keeping it in sync with the web/API during development.
cd /d "%~dp0.."
set "LOG=%~1"
:loop
if defined LOG (
  for %%A in ("%LOG%") do if %%~zA GTR 20000000 move /y "%LOG%" "%LOG%.old" >nul
  echo [%date% %time%] Iniciando procesador de videos >> "%LOG%"
  node --watch --env-file=.env --conditions=react-server --import tsx src/worker/index.ts >> "%LOG%" 2>&1
) else (
  node --watch --env-file=.env --conditions=react-server --import tsx src/worker/index.ts
)
if %errorlevel% EQU 3 (
  ping -n 61 127.0.0.1 >nul
) else (
  if defined LOG (echo [%date% %time%] El procesador se detuvo; se reinicia en 5 s >> "%LOG%") else (echo El procesador se detuvo; se reinicia en 5 s.)
  ping -n 6 127.0.0.1 >nul
)
goto loop
