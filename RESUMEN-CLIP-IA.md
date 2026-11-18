# Resumen para continuar: mejoras de encuadre en CLIP IA

Proyecto: `C:\Users\cagaleano\Documents\CLIP IA\CLIP IA` (Next.js + Postgres + worker ffmpeg). Responde siempre en español.

## Objetivo
El usuario pidió analizar los clips hechos con sus modos de encuadre y proponer mejoras respetando el contexto de cada modo. Se analizaron 104 clips reales (80 follow, 24 kick_streamer) y se propusieron 7 mejoras opt-in. El usuario eligió "Todas por etapas" y dijo "sigue por donde ibas".

## Las 7 mejoras y su estado
1. Margen de seguridad del rostro en el borde (busyScene "Escena movida"): HECHA en la copia espejo (flag `edgeSafety`).
2. Guarda del autoZoom cerca del borde: HECHA (mismo flag `edgeSafety`).
3. Mejor ubicación de subtítulos cuando chocan con rostro, jugada o marcador (7 avisos): PENDIENTE, sin código escrito.
4. Suavizar saltos bruscos de seguimiento del hablante que no coinciden con un corte real (6 avisos): PENDIENTE, sin código escrito.
5. Aviso de subtítulos quemados: ya existe en render.ts (~1420). Hecha.
6. technicalQuality en clips de Kick sin perfil: no requiere código; al re-renderizar se añade la puntuación. Hecha.
7. Recorte de pantalla negra al inicio/final (1 clip con 2,3 s): PENDIENTE, baja prioridad.

Etapas: 1 = ítems 5 y 6 (hecha). 2 = ítems 1 y 2 (hecha). 3 = ítems 3 y 4 (en curso). 4 = ítem 7 (pendiente). Luego typecheck, tests y lint en el espejo, y un informe final.

## Dónde está el trabajo
NADA se ha modificado en el proyecto real. Todo está en una copia espejo:

`C:\Users\CAGALE~1\AppData\Local\Temp\claude\6eb2dd49f70788b5\86fdc40d-37f4-4ee0-98bd-0147995de39b\scratchpad\mirror`

(su `node_modules` es un junction al real). Transcripción completa de la sesión anterior, si hace falta consultar algo exacto:
`C:\Users\cagaleano\.claude\projects\C--Users-cagaleano-Documents-CLIP-IA-CLIP-IA\86fdc40d-37f4-4ee0-98bd-0147995de39b.jsonl` (20 MB: NO leerla entera, buscar con Grep).

### Cambios ya hechos en el espejo (etapa 2, todos los tests en verde)
- `src/lib/db/schema.ts`: `edgeSafety?: boolean` en `ClipRenderOptions`.
- `src/app/api/clips/[clipId]/render/route.ts`: `edgeSafety: z.boolean().optional()` en el zod.
- `src/lib/video/tracking/review.ts`: `EDGE_SAFETY_LIMIT = 0.08`; `pathNeedsCorrection` usa ese límite si `edgeSafety`.
- `src/worker/tasks/render.ts`: `edgeSafety` se reenvía en pre-render, genericCorrection y finalCorrection; la guarda del punch-in del autoZoom descarta punch-ins sobre frames con rostro cerca del borde si `options.edgeSafety === true`.
- `src/lib/video/tracking/review-planned.test.ts`: bloque "«Rostro seguro» (edgeSafety)" con 2 tests; 14/14 pasan.
- Typecheck OK y suite completa: 135 archivos / 1084 tests en verde.

## Reglas permanentes (respetar)
- Preguntar antes de cambiar código en el proyecto real, antes de copiar al real y antes de reiniciar el worker. Primero construir solo en el espejo.
- Nunca lanzar renders de prueba; decirle al usuario qué probar y cómo. Pruebas sugeridas: 2 clips de *El Transportador 3* y 2 de *Neurociencia* (ítem 1); clips de *Hoteles* (ítem 2); los 7 clips con choque de subtítulos (ítem 3); los 6 clips con saltos de seguimiento (ítem 4).
- Solo herramientas gratuitas o locales.
- Comportamiento nuevo detrás de flags opt-in (campo opcional en `ClipRenderOptions` + zod en la ruta de render). Modos establecidos intactos, ruta por defecto idéntica byte a byte, con prueba (comparar viejo vs nuevo sobre scans guardados). NO tocar `defaultImprovements(...)` en `render-defaults.ts` (lo fija `render-defaults.test.ts`).
- No crear archivos sueltos en la raíz del proyecto (reinicia el worker). Usar el scratchpad.
- No imprimir ni repetir la contraseña de la BD del `.env`. Usar variable de shell: `URL=$(grep -E '^DATABASE_URL=' .env | head -1 | cut -d= -f2- | tr -d '"'"'"'\r')`, nunca hacer echo, y `PGCLIENTENCODING=UTF8` con psql. psql en `$LOCALAPPDATA/clip-ia/pgsql/bin/psql.exe`. Postgres corre en 127.0.0.1:5432; app y worker NO están corriendo.
- AGENTS.md: este Next.js tiene cambios incompatibles; leer `node_modules/next/dist/docs/` antes de escribir código específico de Next.
- Co-autoría en commits: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` (no se planean commits).

## Cómo ejecutar cosas en este equipo (Windows)
- `npx` falla en PowerShell (modo de lenguaje restringido). Usar Bash con node directo desde el espejo:
  - Tests: `node node_modules/vitest/vitest.mjs run <archivo>`
  - Typecheck: `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`
  - Lint (sin probar): `node node_modules/eslint/bin/eslint.js`
- robocopy solo funciona desde PowerShell (códigos 0-7 = éxito). rsync no existe.
- La herramienta Edit exige haber hecho Read del archivo antes, en una llamada aparte.
- IMPORTANTE para no repetir el problema de contexto: leer archivos grandes por partes (`offset`/`limit`) o con Grep. `render.ts` es enorme: solo los rangos ~490-600 y ~995-1070 y ~1400-1490.

## Diseño decidido para la etapa 3 (aún sin implementar)

### Ítem 4: suavizar saltos de seguimiento
- Flag opt-in nuevo (ej. `smoothJumps?: boolean`) en `ClipRenderOptions` y en el zod de la ruta.
- Función pura nueva (en `src/lib/video/framing/` o `tracking/`, no en la raíz) que, para saltos con |delta| ≥ cropWidth/3 en ≤ 0,3 s que NO coinciden con un corte de escena (tolerancia 0,08 s), retrase la tecla de llegada para que el movimiento dure ≥ ~0,7 s (sin pasar de la siguiente tecla). Devuelve `{ ...plan, keys, keyframes: keys.length, expression: cropExpression(keys) }` (`cropExpression` en `framing/crop-path.ts:207`, reexportada desde `@/lib/video/reframe`). Los planes `wide` usan `wide: { ...plan.wide, keys, expression: cropExpression(keys) }`.
- Referencia de detección: `cameraJitter(keys, cutTimes, cropWidth, duration)` en `src/lib/video/framing/plan-check.ts` (ignora cambios a ≤ 0,08 s de un corte y deltas < cropWidth*0.015; salto = movimiento fusionado ≥ cropWidth/3 en ≤ 0,3 s; `jittery` si reversiones > 8/min o saltos > 3/min). `CropKey = { t, x, linear? }`.
- Enganche en render.ts: justo después de los reintentos por jitter (~520-580) y antes de `tracking = speakerTrack;` (~584), solo con el flag activo.
- Tests: sin flag no cambia nada; saltos coincidentes con corte no se tocan; un salto brusco se suaviza; `jumpsPerMinute` de `cameraJitter` baja.

### Ítem 3: ubicación de subtítulos
- Archivo: `src/lib/clips/caption-placement.ts` (152 líneas), `planCaptionPlacement(scan, camera, { layout, duration, captions?, splitSpans? })`. Carriles: `TOP_LANE {x1:.08,x2:.92,y1:.14,y2:.32}`, `BOTTOM_LANE {x1:.08,x2:.92,y1:.64,y2:.84}`. Costo = Σ intersección × peso (follow/exterior/kick_streamer `{face:4, action:1, scoreboard:4}`; motion `{face:1.5, action:4, scoreboard:4}`; resto `{face:3, action:2, scoreboard:4}`). `crowdedSamples` suma cuando ambos costos ≥ 0,55. Hoy solo hay carriles top/bottom.
- Idea: opción extra opt-in; cuando ambos carriles están saturados, añadir un carril intermedio candidato o una elección más sensible. Sin la opción, el resultado debe ser idéntico al actual.
- Se llama en render.ts ~1001-1048 (se omite con `manualEdit || hookModeRequested || gtaviFixedPanels`; layouts streamer pasan `tracking` null); `topSpans` va a `buildAssSubtitles(...)` en `src/lib/clips/captions.ts`.
- Añadir `caption-placement.test.ts`.

## Etapa 4 (pendiente)
Ítem 7: recorte opt-in de pantalla negra al inicio/final. En `plan-check.ts` ya existen `parsePictureProblems` y `parsePictureMetadata` (tramos negros/congelados).

## Cierre
Typecheck + suite completa + lint en el espejo tras las etapas 3 y 4; prueba de equivalencia viejo vs nuevo en ruta por defecto; informe final en español con lista de "qué probar y cómo" por etapa; pedir permiso antes de copiar al proyecto real o reiniciar el worker.

## Primer mensaje sugerido para la sesión nueva
"Lee RESUMEN-CLIP-IA.md y continúa con la etapa 3 (ítem 4 primero, luego ítem 3) en la copia espejo, sin tocar el proyecto real. Lee los archivos grandes por partes."
