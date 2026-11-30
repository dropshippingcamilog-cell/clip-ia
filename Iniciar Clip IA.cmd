@echo off
setlocal
cd /d "%~dp0"
title Clip IA - inicio
set "CLIPIA_HOME=%LOCALAPPDATA%\clip-ia"
set "PATH=%CLIPIA_HOME%\node;%PATH%"
set "PGBIN=%CLIPIA_HOME%\pgsql\bin"
set "PGDATA=%CLIPIA_HOME%\data"

if not exist "%PGBIN%\pg_ctl.exe" (
  echo No se encontro PostgreSQL en "%PGBIN%".
  pause
  exit /b 1
)
where npm >nul 2>&1 || (
  echo No se encontro Node.js/npm en el PATH.
  pause
  exit /b 1
)

echo Iniciando base de datos...
"%PGBIN%\pg_ctl.exe" -D "%PGDATA%" status >nul 2>&1
if errorlevel 1 (
  rem PostgreSQL runs in its own hidden console so closing any window (or Ctrl+C) cannot stop it.
  powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath '%PGBIN%\pg_ctl.exe' -ArgumentList @('-D', '%PGDATA%', '-l', '%CLIPIA_HOME%\postgres.log', '-o', '\"-p 5432 -c listen_addresses=127.0.0.1\"', 'start')"
)

rem Wait until the database accepts connections: after an unclean shutdown it first runs a short recovery,
rem and pg_ctl reports it as running before it can be used.
for /l %%i in (1,1,120) do (
  "%PGBIN%\pg_isready.exe" -q -h 127.0.0.1 -p 5432 && goto dbready
  ping -n 2 127.0.0.1 >nul
)
echo No se pudo iniciar PostgreSQL. Revisa "%CLIPIA_HOME%\postgres.log".
pause
exit /b 1
:dbready

rem A hidden watcher starts PostgreSQL again if it stops later (crash, Windows closing it). Only one runs at a time.
powershell -NoProfile -Command "$found = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*run-db.cmd*' } | Measure-Object; if ($found.Count -gt 0) { exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -WorkingDirectory '%~dp0.' -FilePath '%~dp0scripts\run-db.cmd'"
)

echo Aplicando migraciones pendientes...
call node --env-file=.env node_modules\drizzle-kit\bin.cjs migrate >nul
if errorlevel 1 (
  echo Las migraciones fallaron.
  pause
  exit /b 1
)

echo Revisando requisitos para procesar videos...
call node scripts\preflight.mjs
if errorlevel 1 echo El diagn??stico encontr?? requisitos pendientes; la web puede abrirse, pero algunas funciones no estar??n disponibles.

rem The worker and the web run hidden in the background (no windows that could be closed by accident) and restart
rem themselves if they stop. They are checked separately, so whichever part is missing gets started.
rem Logs: %LOCALAPPDATA%\clip-ia\logs\worker.log and web.log. Use "Detener Clip IA" to stop everything.
powershell -NoProfile -Command "$found = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -like '*run-worker.cmd*' -or $_.CommandLine -like '*worker-loop.cmd*' -or $_.CommandLine -like '*src/worker/index.ts*') } | Measure-Object; if ($found.Count -gt 0) { exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo Iniciando el procesador de videos en segundo plano...
  powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -WorkingDirectory '%~dp0.' -FilePath '%~dp0scripts\run-worker.cmd'"
)

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing http://localhost:3100/login -TimeoutSec 3; if ($r.Content -like '*Clip IA*') { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1 && goto ready

echo Iniciando la web en segundo plano...
powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -WorkingDirectory '%~dp0.' -FilePath '%~dp0scripts\run-web.cmd'"

echo Esperando a que la web responda...
for /l %%i in (1,1,60) do (
  powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing http://localhost:3100/login -TimeoutSec 2; if ($r.Content -like '*Clip IA*') { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1 && goto ready
  timeout /t 2 /nobreak >nul
)
echo La web tarda en responder; abrela manualmente en http://localhost:3100/login
goto end

:ready
start "" http://localhost:3100/login
:end
echo Listo. Clip IA queda funcionando en segundo plano: abre http://localhost:3100.
echo Puedes cerrar esta ventana. Para apagarlo usa "Detener Clip IA".
timeout /t 5 >nul
