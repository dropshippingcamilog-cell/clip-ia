@echo off
rem Started hidden by "Iniciar Clip IA": checks every 15 s that PostgreSQL is running and starts it again if it stopped
rem (a crash, or Windows closing it). "Detener Clip IA" stops this watcher first, so it does not undo a requested stop.
setlocal
set "CLIPIA_HOME=%LOCALAPPDATA%\clip-ia"
set "PGBIN=%CLIPIA_HOME%\pgsql\bin"
set "PGDATA=%CLIPIA_HOME%\data"
set "CLIPIA_LOGS=%CLIPIA_HOME%\logs"
if not exist "%CLIPIA_LOGS%" mkdir "%CLIPIA_LOGS%"
set "LOG=%CLIPIA_LOGS%\db.log"
echo [%date% %time%] Vigilante de la base de datos iniciado >> "%LOG%"
:loop
"%PGBIN%\pg_ctl.exe" -D "%PGDATA%" status >nul 2>&1
if errorlevel 1 (
  for %%A in ("%LOG%") do if %%~zA GTR 5000000 move /y "%LOG%" "%LOG%.old" >nul
  echo [%date% %time%] PostgreSQL estaba detenido; se inicia de nuevo >> "%LOG%"
  "%PGBIN%\pg_ctl.exe" -D "%PGDATA%" -l "%CLIPIA_HOME%\postgres.log" -o "-p 5432 -c listen_addresses=127.0.0.1" -w -t 120 start >> "%LOG%" 2>&1
)
ping -n 16 127.0.0.1 >nul
goto loop
