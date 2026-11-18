# Clip IA — uso personal en Windows

Clip IA es una aplicación web que se ejecuta en tu PC para importar o subir videos, buscar momentos, editar encuadres y renderizar clips. La interfaz y los archivos locales se sirven desde el equipo; no necesitas publicar la aplicación ni ofrecerla a otras personas.

## Qué ocurre en el equipo y qué puede salir de él

- Los originales, renders, miniaturas y modelos locales viven en `var/` por defecto.
- FFmpeg renderiza los clips en el PC. El seguimiento de caras, movimiento y objetos usa procesamiento local cuando los modelos correspondientes están instalados.
- La transcripción y la selección de momentos pueden enviar audio o texto de la transcripción a los proveedores configurados. OpenAI, Groq, OpenRouter, Anthropic, Gemini y Deepgram se configuran en **Administración**. Importar un enlace también necesita internet y yt-dlp.
- `LOCAL_MODE=true` omite el inicio de sesión solamente en desarrollo y para conexiones a `localhost` o `127.0.0.1`. La web local debe seguir enlazada a `127.0.0.1`; no la expongas a la red.

## Requisitos

- Windows 10/11, Node.js 22.12 o posterior y npm.
- PostgreSQL accesible en la dirección de `DATABASE_URL`. El lanzador incluido busca `pg_ctl.exe` en `%LOCALAPPDATA%\clip-ia\pgsql\bin`; también puedes iniciar PostgreSQL con Docker Compose.
- FFmpeg y FFprobe en `PATH`, o define `FFMPEG_PATH` y `FFPROBE_PATH`. Para subtítulos, FFmpeg debe incluir `libass`; para codificar, debe incluir `libx264`.
- yt-dlp en `PATH` o `YTDLP_PATH` si vas a importar enlaces.
- Claves de proveedor configuradas en Administración si quieres transcribir o detectar clips con IA. Esas tareas no son completamente locales.

## Primera configuración

1. Instala las dependencias con `npm ci`.
2. Copia `.env.example` a `.env` y cambia los valores `CHANGE_ME`. Configura `DATABASE_URL`, `BETTER_AUTH_SECRET` y `LOCAL_MODE=true` para uso personal.
3. Inicia PostgreSQL. El lanzador usa la instalación de `%LOCALAPPDATA%\clip-ia\pgsql\bin`. Como alternativa, ejecuta `docker compose --env-file .env up -d db` y luego usa los comandos npm directamente.
4. Aplica las migraciones: `npm run db:migrate`.
5. Si aún no existe la cuenta propietaria, crea una vez la cuenta con `npm run bootstrap:owner`, inyectando `OWNER_INITIAL_PASSWORD` de forma segura. El modo local sin login requiere esa cuenta.
6. Ejecuta `npm run doctor` para revisar PostgreSQL, FFmpeg, FFprobe, yt-dlp, modelos y configuración de IA.
7. Inicia con `Iniciar Clip IA.cmd` o `npm run dev`. Abre `http://127.0.0.1:3100`.

En PowerShell, el bootstrap puede recibir la contraseña sin guardarla en el archivo `.env`:

```powershell
$secure = Read-Host "Contraseña inicial" -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $env:OWNER_INITIAL_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  npm run bootstrap:owner
} finally {
  $env:OWNER_INITIAL_PASSWORD = $null
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  $secure.Dispose()
}
```

## Almacenamiento y limpieza

`npm run storage:report` muestra el tamaño de medios, diagnósticos y modelos sin revelar nombres privados. Para borrar solo los archivos de diagnóstico de `var/analysis`, ejecuta `npm run storage:clean-analysis` y confirma escribiendo `LIMPIAR ANALISIS`. El comando nunca borra originales, renders ni modelos. Elimina originales y renders desde Clip IA cuando ya no los necesites.

`.env`, `ACCESO-LOCAL.txt` y `var/` contienen secretos o datos locales y están excluidos de Git. No los compartas como parte de un reporte.

## Comandos útiles

- `npm run dev`: inicia web y trabajador en desarrollo.
- `npm run doctor`: comprueba dependencias y servicios; `npm run doctor:strict` falla si falta algo necesario para procesar.
- `npm run owner:password`: cambia la contraseña de la cuenta propietaria desde este PC (la pide dos veces sin mostrarla) y cierra las sesiones abiertas. No hay recuperación por correo.
- `npm run typecheck`: valida TypeScript.
- `npm test`: pruebas unitarias.
- `npm run test:integration`: pruebas de la API y del trabajador contra una base aparte (`clipia_test`), sin claves de IA.
- `npm run test:e2e`: pruebas de navegador para la interfaz pública; instala Chromium una vez con `npx playwright install chromium`.
- `npm run test:e2e:render`: prueba un render real de recorte y pantalla dividida; necesita FFmpeg con libx264.
- `npm run storage:report` / `npm run storage:clean-analysis`: revisar el uso de disco y limpiar diagnósticos con confirmación.
- `Detener Clip IA.cmd`: detiene los procesos que inició el lanzador de Windows.
- Para comprobar la miniatura autenticada de un proyecto local, en PowerShell define `$env:E2E_LOCAL_MODE = "true"` y ejecuta `npm run test:e2e -- e2e/local-dashboard-preview.spec.ts`. Requiere la base local y un proyecto con un video.

## Desarrollo

La aplicación usa Next.js 16, React 19, TypeScript estricto, PostgreSQL/Drizzle y un trabajador `pg-boss` separado. Los detalles del flujo local y sus límites están en [ARCHITECTURE.md](./ARCHITECTURE.md). `npm run lint` ejecuta ESLint.
