@echo off
rem Started hidden by "Iniciar Clip IA": runs the web (port 3100) and restarts it if it stops; output goes to the logs folder.
cd /d "%~dp0.."
set "CLIPIA_LOGS=%LOCALAPPDATA%\clip-ia\logs"
if not exist "%CLIPIA_LOGS%" mkdir "%CLIPIA_LOGS%"
set "LOG=%CLIPIA_LOGS%\web.log"
:loop
for %%A in ("%LOG%") do if %%~zA GTR 20000000 move /y "%LOG%" "%LOG%.old" >nul
echo [%date% %time%] Iniciando web >> "%LOG%"
call npm run dev:web >> "%LOG%" 2>&1
echo [%date% %time%] La web se detuvo; se reinicia en 5 s >> "%LOG%"
ping -n 6 127.0.0.1 >nul
goto loop
