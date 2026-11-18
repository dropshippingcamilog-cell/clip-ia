# Clip IA — arquitectura para uso local

## Objetivo

La instalación principal es de un solo usuario en un PC Windows. La aplicación escucha en `127.0.0.1:3100`, el modo `LOCAL_MODE` autentica a la cuenta propietaria solo desde loopback y los archivos quedan en `var/private-media`. No se requiere desplegar ni ofrecer el producto como servicio.

## Componentes

- **Web:** Next.js App Router y React presentan proyectos, biblioteca, configuración y edición.
- **Base de datos:** PostgreSQL guarda cuentas, proyectos, trabajos, transcripciones, opciones y estados. Drizzle aplica los SQL versionados en `drizzle/`.
- **Cola y trabajador:** `pg-boss` usa PostgreSQL; un proceso Node separado transcribe, analiza, importa y renderiza. La UI no mantiene procesos de FFmpeg dentro de una petición web.
- **Medios:** todo se guarda en el disco del PC (`var/private-media`). El trabajador lee los originales directamente desde ahí, sin copiarlos.
- **Cuenta:** hay una sola cuenta propietaria, creada con `npm run bootstrap:owner`. No hay registro, correo ni verificación en dos pasos; una contraseña olvidada se cambia en el PC con `npm run owner:password`.
- **Video:** FFmpeg/FFprobe y modelos ONNX opcionales procesan localmente. Instala los modelos de caras, objetos, reidentificación, balón y hablante activo (`npm run models:install:active-speaker`, para «Escena movida») según los modos que uses.
- **IA externa:** el panel de Administración guarda las claves de proveedor cifradas en PostgreSQL. Transcripción, búsqueda de momentos y texto de miniatura pueden enviar audio o texto a APIs externas. El equipo local controla los archivos, pero esas funciones no son totalmente offline.

## Inicio en Windows

`Iniciar Clip IA.cmd` inicia PostgreSQL si encuentra la instalación en `%LOCALAPPDATA%\clip-ia\pgsql\bin`, aplica migraciones y arranca la web y el trabajador en segundo plano. Los logs se guardan en `%LOCALAPPDATA%\clip-ia\logs`. `Detener Clip IA.cmd` cierra los procesos que controla el lanzador.

La alternativa de desarrollo es iniciar la base con `docker compose --env-file .env up -d db`, aplicar `npm run db:migrate` y ejecutar `npm run dev`. En este camino la web y el trabajador se ejecutan juntos en modo desarrollo.

`LOCAL_MODE=true` omite login solo si `NODE_ENV` no es producción y el encabezado `Host` corresponde a localhost/loopback. La cuenta propietaria debe existir antes; el modo local no crea una identidad inicial.

## Flujo de un video

1. La UI crea un proyecto o una importación y solicita una carga autorizada.
2. El original se valida por tipo y tamaño y se escribe en almacenamiento privado.
3. El servidor crea un trabajo en PostgreSQL y lo publica en `pg-boss`.
4. El trabajador transcribe y propone clips mediante los proveedores elegidos, con los picos de volumen del audio y los resultados que anotaste en clips anteriores; estados, errores y reintentos quedan guardados.
5. El editor guarda recortes, seguimientos y encuadres manuales.
6. FFmpeg genera el archivo final en un directorio temporal: encuadre, acercamientos y subtítulos sobre el tiempo original; al final se recortan pausas y muletillas y se antepone el adelanto del mejor momento. El trabajador lo guarda junto al asset y actualiza el estado.

El código de seguimiento está en `src/lib/video/tracking/` (caras, personas, objetos, acción, formato de streamer) y el de encuadre en `src/lib/video/framing/`. `MEJORAS.md` resume lo que hace cada mejora y dónde vive.

## Diagnóstico y uso de disco

`npm run doctor` comprueba Node, conexión a PostgreSQL, FFmpeg/FFprobe, capacidades de codificación/subtítulos, yt-dlp, modelos y presencia de claves por entorno o Administración. No imprime claves. `npm run doctor:strict` devuelve error si faltan requisitos necesarios para procesar.

`npm run storage:report` mide `var/private-media`, `var/analysis` y `var/models`. `npm run storage:clean-analysis` pide una confirmación escrita y borra únicamente `var/analysis`; no toca medios ni modelos. Los temporales de los trabajadores se guardan en `%TEMP%` y se borran al cerrar cada tarea.

## Pruebas

- `npm test`: lógica unitaria.
- `npm run test:integration`: rutas de la API y tareas del trabajador contra una base PostgreSQL aparte (`clipia_test`, se crea sola en el mismo servidor). La IA y FFmpeg se sustituyen por dobles de prueba.
- `npm run test:e2e`: Playwright abre la aplicación en Chromium y verifica navegación y formularios visibles, sin requerir base de datos ni claves.
- `npm run test:e2e:render`: crea un video de prueba temporal, ejecuta el render de encuadre manual y divisiones con FFmpeg y comprueba dimensiones/duración con FFprobe.
- `npm run typecheck` y `npm run lint`: validaciones estáticas.
- La prueba de miniatura local se ejecuta aparte con `E2E_LOCAL_MODE=true` y requiere un video en la base local.

Las pruebas de navegador no cubren aún el ciclo completo de autenticación, base de datos y configuración de proveedores. El test de render sí ejecuta el encoder real, pero no simula el worker ni llama a APIs de IA.

## Límites de seguridad

- Mantén `.env`, `ACCESO-LOCAL.txt`, `var/private-media` y las claves guardadas fuera de repositorios y copias compartidas.
- No enlaces la aplicación a `0.0.0.0` ni reenvíes el puerto 3100 desde el router.
- Las importaciones por URL requieren internet y ejecutan yt-dlp localmente. Usa solo contenido autorizado y no importes enlaces desconocidos.
- La modalidad de usuario único es para un PC de confianza; otras personas con acceso al mismo Windows pueden acceder a los archivos y al proceso local.
