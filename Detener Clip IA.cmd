@echo off
setlocal
set "CLIPIA_HOME=%LOCALAPPDATA%\clip-ia"
set "CLIPIA_DIR=%~dp0"
rem First the database watcher (without /t, so PostgreSQL is not killed abruptly): otherwise it would start it again.
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*run-db.cmd*' } | ForEach-Object { taskkill /pid $_.ProcessId /f 2>&1 | Out-Null }"
echo Cerrando la web y el procesador de videos...
rem Procesos de "Iniciar Clip IA.cmd" (ventanas marcadas o scripts ocultos de scripts) y cualquier proceso node de esta carpeta.
powershell -NoProfile -Command "$dir = $env:CLIPIA_DIR.TrimEnd('\'); Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'cmd.exe' -and ($_.CommandLine -like '*CLIPIA_WINDOW=*' -or $_.CommandLine -like '*run-worker.cmd*' -or $_.CommandLine -like '*run-web.cmd*' -or $_.CommandLine -like '*worker-loop.cmd*')) -or ($_.Name -eq 'node.exe' -and ($_.CommandLine -like ('*' + $dir + '*') -or $_.CommandLine -like '*src/worker/index.ts*')) } | ForEach-Object { taskkill /pid $_.ProcessId /t /f 2>&1 | Out-Null }"
echo Deteniendo base de datos...
"%CLIPIA_HOME%\pgsql\bin\pg_ctl.exe" -D "%CLIPIA_HOME%\data" stop -m fast >nul 2>&1
echo Clip IA detenido.
timeout /t 3 >nul 2>&1
