# HANDOFF — mejoras de "Seguir hablante" (layout `follow`)

El usuario aprobó "todo el paquete" (a–e). Implementado y probado con tests; **no se lanzó ningún render** (lo prueba el usuario).

## Hecho
- **(a) Encuadre fijo estable** (`src/lib/video/tracking/follow.ts`): si el rostro aparece en <50 % de los fotogramas muestreados (solo "seguir hablante" normal, sin `manualTargets`), en vez de adivinar usa una sola clave de recorte (mediana del rostro más grande; centro si hay <3 muestras), sin layouts split/wide/full. `FollowCrop.stableFallback = true`. Función exportada: `stableFallbackKeys`.
- **(b) Margen mínimo cabeza/borde**: `guardFaceEdgeMargin` (`framing/crop-path.ts`, re-exportada en `reframe.ts`) empuja la cámara para dejar ≥8 % del recorte entre la cara y el borde; se aplica por punto en `stableGroupCameraPath`.
- **(c) Cámara más calmada**: en `render.ts`, `autoSmoothJumps` aplica `smoothPlanJumps` (con los cortes reales del origen) a layout `follow` sin música/exterior/hook/busyScene.
- **(d) Tope de cortes**: sin código nuevo. `busyScene` ya usa `SCENE_LAYOUT` (segmentos ≥6 s, ≤3 cambios/min); los cortes del origen son cambios de plano reales y no se limitan; el modo humor solo añade texto meme, no corta.
- **(e) Puerta de calidad** (`quality-score.ts`, `render.ts`): `stableFallback` resta 12 puntos de "framing" (check pasa a "review"). Si la puntuación es <80 (`QUALITY_GATE_MIN_SCORE`) se añade el aviso "Calidad técnica baja (N/100): revisa este clip antes de publicarlo." El clip sigue `completed`, solo marcado. Aviso propio para el encuadre fijo; se omite el aviso genérico de cobertura de rostro en ese caso.
- `correctFollowCropFromRenderedFaces` (`tracking/review.ts`) conserva `stableFallback` (`...plan`) y, con una sola clave, solo la desplaza de forma estática si hay evidencia clara en el render: no reintroduce vaivenes.

## Desactivar si algo empeora (variables de entorno)
- `CLIPS_STABLE_FALLBACK=false` — (a)
- `CLIPS_FACE_EDGE_GUARD=false` — (b)
- `CLIPS_AUTO_SMOOTH_JUMPS=false` — (c)

## Tests añadidos (todos en verde; suite completa 139 archivos / 1133 tests, eslint y tsc limpios)
- `src/lib/video/quality-score.test.ts` — descuento de 12 puntos por encuadre fijo.
- `src/lib/video/framing/crop-path.test.ts` — 5 tests de `guardFaceEdgeMargin`.
- `src/lib/video/tracking/follow-stable-fallback.test.ts` (nuevo) — 3 tests de `stableFallbackKeys`.

## Cómo probar (lo hace el usuario)
Re-renderizar clips con "Seguir al hablante" simple:
1. Clips con pocos rostros visibles → debe verse un encuadre fijo y estable + aviso "encuadre fijo".
2. Hablante descentrado → la cabeza conserva margen respecto al borde.
3. Cambios de hablante fuera de cortes → cámara más calmada.
4. Revisar avisos "Calidad técnica baja (N/100)" en el clip.

## Revisión de renders (2026-11-10, solo lectura)
- Últimos 12 clips `follow` en la BD: ninguno lleva los avisos nuevos ("encuadre fijo" / "Calidad técnica baja"). Los 3 más recientes (09:32–09:40 hora local) se renderizaron DESPUÉS de editar el código (09:17–09:19); si el worker no se reinició, usaron el código viejo.
- Revisión visual (baja resolución) de esos 3: bandas desenfocadas con plano ancho y personas diminutas, cara pegada/cortada en el borde derecho, saltos de plano. Subtítulos bien.
- Siguiente paso: reiniciar el worker (Detener/Iniciar Clip IA), re-renderizar 1–2 de esos clips y comparar. Cualquier arreglo nuevo (p. ej. no caer al plano ancho en follow simple) se propone antes de tocar.

## Revisión tras reiniciar el worker (2026-11-10, solo lectura)
- El usuario reinició el worker y los clips nuevos siguen mal. Los 2 más recientes puntúan 89 y 94 (no se marcan: la puerta es <80) y no llevan avisos nuevos. Descartado "worker sin reiniciar".
- Defectos vistos: plano ancho con bandas desenfocadas (~35 % cada una) y personas diminutas; caras cortadas/pegadas al borde (0, 22, 28, 36 s); encuadre vacío (silla, estantería) cuando el hablante sale de cuadro; saltos bruscos medio → primer plano.
- Causa en código (nada de esto lo cubren los cambios a–e):
  - `layout-plan.ts` `layoutCosts`: con dos personas y un tramo de rostros, `wide` cuesta 0,3 y `camera` >1 si el tramo supera `cropFraction` → casi siempre gana `wide`. `wideCropWidth` = 1,75× el recorte vertical, así que la gente se ve pequeña.
  - `FOLLOW_LAYOUT_STABILITY` solo exige 3 s / 4 cambios por minuto; en cortes el coste de cambiar es casi nulo.
  - `guardFaceEdgeMargin` solo se aplica en `stableGroupCameraPath`; el camino `wide` (follow.ts ~715) y la cámara normal no lo usan.
  - La puerta de calidad no penaliza plano ancho con gente diminuta ni `faceEdgeRiskRatio`.
- Propuesta pendiente del visto bueno del usuario: (1) en follow simple no caer a `wide` salvo que la gente sea grande, preferir `camera`/`split`; (2) aplicar `guardFaceEdgeMargin` también al camino `wide` y a la cámara normal; (3) mantener el último encuadre válido si no hay rostro/hablante; (4) segmentos mínimos de ~6 s en follow simple; (5) que la puntuación penalice wide diminuto y caras al borde. Con opt-outs por variable de entorno.

## Estado real (2026-11-10, ~13:50) — la propuesta de arriba YA está implementada
En el código (no estaba anotado antes), solo "Seguir hablante" simple (`normalSpeakerFollow`), cada uno con opt-out:
- `CLIPS_FOLLOW_AVOID_WIDE=false` — no cae a plano ancho (`avoidWide` en `layout-plan.ts`).
- `CLIPS_FOLLOW_LONG_SEGMENTS=false` — segmentos ≥6 s, ≤3 cambios/min (`FOLLOW_LONG_LAYOUT_STABILITY`).
- `CLIPS_FOLLOW_HOLD_FRAMING=false` — sin rostro se mantiene el último encuadre (`fillGaps carryAcrossShots`).
- `CLIPS_FACE_EDGE_GUARD=false` — margen cabeza/borde también en plano ancho y cámara normal.
- Puntuación: penaliza plano ancho con gente diminuta (`wideTinyFaceRatio`/`wideShotRatio`).

Nuevo hoy: **tramo sin rostro** (`longestFacelessSeconds` en `tracking/review.ts`, `facelessSeconds` en `quality-score.ts`, aviso en `render.ts`). Un tramo ≥4 s sin ninguna cara en el render resta 6–16 puntos y añade aviso (solo follow simple). Sin cambio en el render: solo puntuación y avisos. Tests: `review-faceless.test.ts`, `quality-score.test.ts`. Typecheck, eslint y 172 tests de video OK.

### Revisión del clip 60e4aa34 (render 13:32, único follow simple posterior a los cambios)
- Sin plano ancho, sin gente diminuta, subtítulos bien.
- **Fallo grave sin resolver: ~6,5–15 s** (misma toma, entre cortes en 3 s y 15,5 s) el encuadre queda 5 s fijo en x≈0,535 sobre el hueco entre dos personas (torso sin cabeza a la izquierda, mujer cortada a la derecha). El detector no vio ninguna cara ≥0,6 en ese tramo, así que no hay a quién enfocar; antes puntuaba 100. Ahora se marcaría. Arreglo real pendiente: seguir a la persona (`people-tracking.ts`) cuando no hay rostro, o usar movimiento/voz. No se hizo porque no se puede reproducir sin el escaneo de `var/analysis`.
- Menor, sin verificar: cara a 3–6 % del borde en ~1 s (cold open) y ~19 s; la métrica de borde solo avisa por debajo de 2,5 %.
- Nota: si el worker se inició antes de las 13:22 (última edición de `follow.ts`), ese render pudo usar código anterior.

### Seguimiento del cuerpo cuando no hay rostro (añadido ~13:55)
- No existe un detector de personas general (solo caras y el seguidor manual de `people-tracking.ts`), así que se usa el movimiento más fuerte del escaneo (`scan.motion[].actions`), sin modelos nuevos.
- `framing/body-fallback.ts` (`bodyFallbackPath`): tramos de ≥2 s sin cara dentro de una toma, con movimiento en ≥40 % de las muestras, toman la mediana (ventana ±1,5 s) del movimiento más fuerte. Las muestras con cara no se tocan. Se aplica en `follow.ts` justo antes de `fillGaps`, solo en follow simple, sin marcas manuales y fuera del encuadre fijo de respaldo.
- Opt-out: `CLIPS_FOLLOW_BODY_FALLBACK=false`. Se registra "Follow: no face for a while…" en el log del worker cuando actúa.
- Tests: `body-fallback.test.ts` (7). Suite completa 141 archivos / 1153 tests en verde antes del último ajuste de tipos del test; tsc y eslint limpios.
- NO verificado con un render real: reiniciar el worker y re-renderizar el clip 60e4aa34 (6,5–15 s). Riesgo: el movimiento puede ser de otra persona o de un objeto; si el resultado empeora, desactivar con la variable.

### Arreglos con renders reales (14:00–15:00) — el usuario pidió probar con varios videos
Causas halladas con la traza de depuración (`tracking/follow-trace.ts`, solo escribe si existe `%LOCALAPPDATA%\clip-ia\follow-trace.on`, cuyo contenido es la carpeta destino; BORRAR ese archivo al terminar):
1. **Caras estáticas** (muñeco/objeto detectado como cara de ~38 px, score ~0,7, boca quieta) tomadas por el hablante: `framing/static-faces.ts` (`withoutStaticFaces`) las descarta en follow simple. Opt-out `CLIPS_STATIC_FACES=false`. Clip 604adf38: 87 → 100, sin avisos.
2. **Ancla vacía**: tras un corte, `holdUnconfirmedSpeakerChanges` mantenía el encuadre de la toma anterior sobre un centro vacío entre dos personas lejanas durante ~10 s. Ahora un ancla solo se mantiene si el recorte muestra una cara en ±0,6 s (`anchorShowsFace` en `follow.ts`, parámetro opcional en `calm-camera.ts`). Opt-out `CLIPS_FOLLOW_ANCHOR_FACE=false`. Clip 60e4aa34: de 52 muestras con hablante fuera a 0.
3. Seguimiento del cuerpo sin rostro (`body-fallback.ts`) y puntuación de tramos sin rostro (ver arriba).
Tests: `static-faces.test.ts`, `calm-camera.test.ts` (3 nuevos), `body-fallback.test.ts`, `review-faceless.test.ts`. Typecheck, eslint y 532 tests de video OK.
Renders reales: se hicieron por la API local (`POST /api/clips/<id>/render`, cabecera `Origin: http://127.0.0.1:3100`, LOCAL_MODE) y el worker en vigilancia se reinicia solo al editar. Lote de 10 clips de 10 videos fuente distintos en curso (resultados en el scratchpad de la sesión).
Revisión visual del 604adf38 tras el arreglo: ~90 % bien; pendiente cambio de hablante a ~33 s (cara oculta/persona cortada) y salto de zoom (punch-in) a ~23 s.

### Estado final de la sesión de pruebas reales (2026-11-10 ~16:30)
Renders reales de 10 clips de 10 videos distintos en follow simple (opciones por defecto del usuario), más re-renders tras cada arreglo. Puntuaciones finales: 100 ×6 (f0721009, 29c87255, 333d0636, 3ef22489, 604adf38, 60e4aa34), 94 ×3 (solo aviso de "cambios bruscos", que viene del cambio rápido entre dos hablantes lejanos), 90 (5a407874), 85 (5eaac81a), 81 (80c36b8d).
Arreglos añadidos esta tarde (todos con opt-out por variable):
- `CLIPS_STATIC_FACES` (static-faces.ts) · `CLIPS_FOLLOW_ANCHOR_FACE` (calm-camera.ts + follow.ts) · `CLIPS_FOLLOW_BODY_FALLBACK` (body-fallback.ts) · tramo sin rostro en puntuación (no cuenta pantalla completa deliberada) · primer plano extremo → plano ancho (`faceWidth` en layout-plan.ts, sin opt-out propio: se anula con `CLIPS_FOLLOW_AVOID_WIDE=false`) · guarda de margen sobre las claves finales (`guardKeysFaceMargin`, `CLIPS_FACE_EDGE_GUARD=false`).
Revisión visual (subagentes, 18 fotogramas): 604adf38 ~90 % bien; los clips con 100 no tienen fallos graves de geometría (la nota es algo optimista); 80c36b8d ~56 %; 5a407874 ~50 % (metraje de archivo en B/N, poco hablante).
**Límites conocidos (no resueltos):**
- Primerísimos planos de la fuente (cara > ancho del recorte 9:16): el plano ancho solo se usa si la cabeza estimada (caja × 1,3) cabe en él (`HEAD_OVER_FACE_BOX` en layout-plan.ts); si no, recorte vertical sin bandas. En 80c36b8d (6 y 8,5 s) la cara sigue desbordando por el lado y la frente sale por arriba porque la fuente ya viene así. Revisión visual final: 5 bien / 4 regulares / 3 mal de 12 puntos críticos, sin bandas desenfocadas.
- Metraje de archivo / escenas de acción con rostros tapados o de espaldas: no hay hablante que seguir.
- Planos abiertos de la fuente con la cara pequeña (≈15 % del ancho): habría que hacer zoom de entrada (recorte más estrecho que la altura completa); no implementado.
- Cambio rápido entre hablantes lejanos se marca como "cambios bruscos" (−6 puntos); es decisión de diseño (0,18 s).
- La puntuación mide encuadre, no si el hablante es el correcto (un clip con 100 mostraba al oyente).
Depuración: `tracking/follow-trace.ts` queda inerte (solo escribe si existe `%LOCALAPPDATA%\clip-ia\follow-trace.on`, ya borrado).
Pruebas: tsc y eslint limpios; suite completa 1170/1171 (el único fallo, `frame-check` con video real, pasa aislado: es el timeout por carga ya conocido).

### Política de protagonista (2026-11-10 tarde-noche) — `CLIPS_FOLLOW_PROTAGONIST=false` la desactiva
Petición del usuario: se encuadra siempre al que más habla; los demás solo salen si dicen algo relevante; pantalla dividida solo si ambos hablan mucho y no caben en una toma.
- `framing/protagonist.ts` (`planProtagonistTargets`): por toma (entre cortes) ≥6 s. Las personas se identifican por posición (`relabelByPosition`, alcance `max(0.06, 1.5×ancho de cara)`) porque los ids de pista se fragmentan. Hablante por muestra = mayor actividad ≥3 (score ≥0.67, ambiguo si el segundo llega al 70 %). Protagonista = más tiempo hablando (≥2 s). Turno secundario = habla agrupada (huecos ≤2 s) con duración ≥2,5 s y ≥0,6 s de habla real, con margen −0,3/+0,5 s. Si la persona buscada no se ve, se mantiene su último lugar hasta 2,5 s (`hold`).
- `follow.ts`: el objetivo de protagonista manda sobre la evidencia de voz (retorno temprano en `speakerEvidencePath`) y sus cambios cuentan como traspasos confirmados.
- Pizza (604adf38): hablante en cuadro 63–71 % → 88 %. Con los umbrales finales (2,5 s / 0,6 s) pendiente de re-medir.
- La regla de pantalla dividida NO se tocó: la lógica de split existente sigue igual (en la pizza el segundo hablante ronda el 24 % y no divide).
- Trazas de depuración: `tracking/follow-trace.ts`, solo si existe `%LOCALAPPDATA%\clip-ia\follow-trace.on` (contenido = carpeta destino). Borrar al terminar.
### Lote de verificación con otros videos (en curso)
- 04ac1feb: 100 (hablante en cuadro 99 %). 7935eede: 95 (70 %). 178c6461: 57 — vídeo de motion graphics a pantalla completa con el presentador solo al inicio y al final; `lowFaceCoverage` (<50 % de muestras con cara) deja un recorte central fijo y los gráficos con texto salen cortados por los lados. Mejora pendiente: en esos tramos sin cara, plano completo con bandas.

### Arreglos tras revisar el lote (2026-11-10 ~21:15; pendientes de verificar con render real)
- 7935eede (pareja en plano abierto, caras ≈10 % del ancho): puntuaba 95 pero el render era el cuadro completo con caras diminutas y bandas enormes. Causa: el "segundo vistazo" de `render.ts` (~l.1395) cambia a `blur` si las caras salen en <30 % de la salida. Ahora solo lo hace si la cara seguida mide ≥14 % del ancho de la fuente (`WHOLE_PICTURE_MIN_FACE_WIDTH`; `follow.ts` devuelve `faceWidth`; opt-out `CLIPS_WHOLE_PICTURE_FACE_GUARD=false`).
- 178c6461 (gráficos a pantalla completa): con `lowFaceCoverage`, los tramos ≥3 s sin cara pasan a `fullShots` (cuadro completo con bandas) vía `framing/faceless-stretches.ts` (6 tests); opt-out `CLIPS_FACELESS_FULL=false`.
- Revisión visual: 04ac1feb bueno; 5883c23f/71ac0cf5 buenos con saltos de zoom raros (plano ancho suelto a ~2 s y 12–14 s en 71ac0cf5; posible oyente enfocado a 2–4 s). La nota no los detecta.

### Regla de pantalla dividida y acercamiento por toma (2026-11-10 ~21:20)
- Pantalla dividida (seguir hablante normal con plan de protagonista): solo en tomas donde el segundo hablante habla ≥3 s y ≥40 % de lo que habla el protagonista (`splitWorthy` en `protagonist.ts`); ya no basta con que uno hable en una esquina. `splitMode: "always"` no cambia. Opt-out `CLIPS_SPLIT_BOTH_TALK=false`.
- Acercamiento por toma (`framing/shot-zoom.ts`, 6 tests): en una toma de la fuente donde la cara seguida ocupa <20 % del recorte (plano abierto), zoom fijo de hasta 1,4× toda la toma (cambia en el corte de cámara, sin movimiento extra), anclado en la cara; nunca en tramos wide/split/full. Se aplica en `finishFramed` (render.ts) y sustituye al punch-in durante esa toma. Opt-out `CLIPS_SHOT_ZOOM=false`.
- Revisión visual tras esos cambios (8 clips): pizza bueno (segundo hablante solo en su intervención, sin pantalla dividida); 7935eede bueno (ya sin cuadro completo con caras diminutas; pantalla dividida justificada porque los dos hablan mucho); 6af3cea4 bueno; 178c6461 parcial (gráfico con retrato a 16–21 s sigue recortado: el retrato cuenta como cara); 5eaac81a regular (metraje de acción); 71ac0cf5: el acercamiento no se aplicó porque usaba la cara del hablante y no la que estaba en cuadro → corregido.
- Tomas con caras sueltas (`framing/sparse-shots.ts`, 3 tests): si en una toma la cara aparece en <50 % de las muestras, la cámara se queda quieta toda la toma (mediana de las caras) en vez de perseguir cada detección suelta (5eaac81a recorría 4,3 anchos). Opt-out `CLIPS_SPARSE_SHOTS=false`.
- La puntuación ya no cuenta como "tramo sin rostro" los tramos a cuadro completo elegidos sin plan de layout (`plannedFullSpans` incluye `fullShots`).
- Grupos y cámara en mano (6536d0ea): los turnos secundarios exigen ≥0,5 s de habla clara (actividad ≥7, `STRONG_ACTIVITY`) y dos turnos de personas distintas a menos de 4 s se reducen al mayor (`TURN_SPACING_SECONDS`). Si la transcripción no marca habla en una toma larga, la toma se decide por las bocas que hablan claro (≥7) en vez de quedar al seguidor antiguo. Tests en `protagonist.test.ts`.
- Grupo sin quien lleve la voz (toma ≥6 s, sin protagonista, ≥2 personas visibles ≥30 % de la toma): la cámara se queda con la más presente (`planPresence`, opt-out `CLIPS_FOLLOW_PRESENCE=false`). 6536d0ea: recorrido 3,3 → 1,7 anchos, inversiones 36 → 18.
- Estado final verificado con renders reales (2026-11-11 ~00:45): pizza 100 (protagonista 88 % en cuadro, amigo solo en su intervención); 7935eede bueno (pantalla dividida justificada); 71ac0cf5 100 (plano abierto acercado ×1,4, nítido, cambia en el corte); 05a74c1e 100 bueno; 6536d0ea regular (cámara en mano de la fuente); 2ac9b85e regular (montaje con cortes cada 0,6 s y primeros planos de perfil); 5eaac81a regular (acción); 178c6461 73 (retrato dentro de un gráfico cuenta como cara).
- Límites que quedan: primeros planos de la fuente que ya cortan la frente/gorra; montajes muy rápidos; cámara en mano en grupos; la nota técnica no mide si se encuadra a quien habla.
- Pruebas: suite completa 1200/1201 (el fallo es `frame-check` con vídeo real, pasa aislado), tsc y eslint limpios. Marcador de trazas borrado.
- Diagnóstico: el render registra "Closer camera shots" y la traza incluye `shotZooms`/`fullShots`.
- Ojo: cada edición de `src/` reinicia el worker (tsx watch) y el render en curso vuelve a la cola.

## Pendiente / sin tocar
- Podcast con plano ancho y bandas desenfocadas (hallazgo 4) y texto quemado del origen apilado con subtítulos (hallazgo 6): no abordados.
- Ajustar umbrales (50 % de cobertura, 8 % de margen, nota 80) según resultados reales.
- `planFixedCrop` / modo "fixed" y demás modos: intactos.

### Hablante confundido en «Cómo el paladar aprende…» (e836c67b, 2026-11-11)
Diagnóstico (traza + subagente sobre el origen): en la toma 0–17 s habla sobre todo el de gorra (cara grande, a la derecha) y la cámara se quedaba con el chico sin camiseta (cara pequeña, bebiendo: su boca se mueve con la voz del otro).
Arreglos en `framing/protagonist.ts` (tests en `protagonist.test.ts`, 19):
- Identidad por histograma de posiciones de la toma (`relabelByPosition` → `positionPeaks`): quien se inclina mucho ya no cuenta como 3 personas. Si una "colina" contiene a menudo dos caras parecidas y separadas (cámara en mano), se vuelve al seguimiento muestra a muestra (`followPositions`).
- El tiempo de habla de quien tiene la cara <70 % de la del participante más cercano pesa menos al elegir protagonista (`SAME_DEPTH_RATIO`, `MIN_CLOSENESS_WEIGHT`); referencia = participantes presentes ≥30 % y que hablan ≥30 % del máximo.
- Un turno secundario se corta si el protagonista habla ≥0,5 s en medio (`MAIN_INTERRUPT_SECONDS`).
- `entries`: el primer encuadre de cada toma cuenta como traspaso confirmado.
`tracking/follow.ts`: donde el plan de protagonista fija a la persona, `holdUnconfirmedSpeakerChanges` ya no frena la cámara (opt-out `CLIPS_PROTAGONIST_FOLLOWS=false`).
Resultado real: e836c67b cámara centrada en el de gorra desde 2 s (antes pegado al borde), caras en el borde 14 → 6; pizza 100 sin cambios; 7935eede hablante en cuadro 58 → 74 %; 6536d0ea estable (1,77 anchos). Marcador de trazas borrado. Pruebas: 574 tests de vídeo, tsc y eslint limpios.

## Selección de clips: perfiles por modo y momentos virales (2026-11-11, en curso)
Regla fija: el número de clips NO cambia. Qué candidatos pasan lo sigue decidiendo la nota de siempre (`final` en `rankPool`); lo nuevo solo cambia el orden entre los que pasan (campo `priority` de `SelectedClip`, que respetan todos los pasos posteriores vía `byPriority`/`penalized` en `select.ts`).
Hecho (fases 1–4):
- `lib/clips/mode-profiles.ts` (+ test): perfil por modo (seguir hablante, exterior, acción, recorte fijo, cuadro completo, Kick normal/charla/GTA VI, música, hook, humor, King League, película escenas, película resumen): catálogo de patrones virales, regla de arranque, tipo de corte (`speech|music|action|scene`), necesidad de encuadre, prueba sin contexto, pesos.
- Búsqueda (`buildClipInstructions` → `viralInstructions`): recibe el catálogo y la regla de arranque del modo y devuelve `viral_pattern` (añadido a `clipCandidatesSchema` y `CLIP_JSON_SCHEMA`).
- Revisor (`judge.ts`): notas nuevas `viral` y `opening` (0–10), `pattern`, y prueba del espectador sin contexto en `standalone`. `modeMove` suma hasta ±6 (viral) y ±4,5 (arranque) al orden. El patrón viral se anota en `reason` ("patrón viral: …").
- Afinado de cortes (`refineClips` → `modeCutRule`): regla de arranque y de corte del modo.
- `lib/clips/reaction-tail.ts` (+ test): si hay risa/aplauso/grito pegado al final, el clip se alarga hasta 3,5 s (solo modos de corte por habla; `CLIPS_REACTION_TAIL=false`).
- `lib/clips/pairwise.ts` (+ test) y `comparePairwise` en `lib/ai/clip-judge.ts`: comparación por parejas de hasta 10 finalistas (una llamada a la IA) que fija su orden (`CLIPS_PAIRWISE=false`).
- Opt-out general del catálogo/orden viral: `CLIPS_VIRAL_PROFILE=false`. Tests: `viral-ranking.test.ts`. Suite completa 1226/1226, tsc y eslint limpios.
Pendiente:
- Fase 5: encuadrabilidad (necesita escanear caras de los finalistas: cuesta minutos; idea: solo candidatos frontera y solo modos de habla) y señales virales medidas (interrupciones, pausa antes del remate; comentarios de YouTube con minuto: el usuario aún no decidió si descargarlos).
- Fase 6: comparación A/B a ciegas, un vídeo por tipo de contenido (búsqueda vieja vs nueva, sin renderizar).
- No probado aún con una búsqueda real (llamadas a la IA reales).
- Cambio tras la primera prueba real (pódcast 557c7f9e, Claude Haiku): con el catálogo viral en el revisor, su nota global bajó (52–71 → 42–60) y pasarían menos clips. Por eso el revisor vuelve a puntuar como antes por defecto (`viralJudging`, opt-in `CLIPS_VIRAL_JUDGE=true`); lo viral, el arranque y la prueba sin contexto actúan en la comparación por parejas, que solo ordena a los que ya pasaron. Script A/B sin escribir en la base: `ab-select.mts` (scratchpad de la sesión), ejecutar con `node --env-file=.env --conditions=react-server --import tsx`.
- Medición de cantidad (3 vídeos × 3 repeticiones, modo calidad, Claude Haiku): propuestos 63 (viejo) vs 62 (nuevo); pasan la nota 6 vs 6. La cantidad no cambia. Tras la primera prueba se añadió a la búsqueda la instrucción de no proponer menos por culpa del catálogo.
- A/B en modo cantidad: Kick GTA RP → la versión nueva prefiere acción y reacciones (motor del Supra explota, tiroteo, delfín volador) frente a diálogos con la policía; pódcast → más variedad de patrones (dinero, revelación, consejo, discusión); vlog Westcol → muy parecido, prioriza discusiones y remate cómico.
- Observación previa (no es de este cambio): en modo calidad con Haiku casi nada pasa la nota 70 en la primera ronda (0–3 de 5); el flujo real completa con búsquedas de relleno.
- Falta: una búsqueda completa de punta a punta en el worker (crea clips en la biblioteca del usuario: pedir permiso), fase 5 y la A/B de más modos (música, humor, deporte, película).
### Fase 5 (2026-11-11)
- `lib/clips/viral-signals.ts` (+ test): señales para la comparación por parejas: discusión rápida (cambios de hablante), pausa antes del remate y encuadre vertical (`framabilityEvidence`: cara usable ≥3,5 % del ancho en ≥80 % → "se ve bien"; ≤35 % → "se verá mal"; solo modos que necesitan cara).
- En `analysis.ts`, a cada finalista se le pasan: la evidencia que ya veía el revisor (`signalScore(...).evidence`), esas señales, y un escaneo de caras de 6 s de su centro (`scanClip`, ~1–2 s por finalista; `CLIPS_FRAMING_PROBE=false` lo apaga).
- `lib/clips/comment-moments.ts` (+ test): al importar de YouTube, yt-dlp baja los 300 comentarios principales (`--write-comments`, `CLIPS_YT_COMMENTS=false` lo apaga); los minutos citados ("3:45 jajaja") se agrupan y se guardan en `var/cache/comment-moments/<asset>.json`; la búsqueda los recibe (`formatCommentMoments`) y la comparación por parejas los usa como evidencia.
- Probado: sonda de encuadre real (vídeo de Westcol: 94–98 % con cara, "se ve bien"; vídeo de gráficos: 42 %, sin veredicto). Suite completa 1233/1233, tsc y eslint limpios.
- Sin probar con datos reales: la descarga de comentarios (requiere importar un vídeo de YouTube nuevo) y la búsqueda completa en el worker.
- Arreglo (2026-11-11): `comment-moments.ts` importaba `node:fs` y lo usa `select.ts`, que también carga la web → Turbopack fallaba ("chunking context does not support external modules") en `/dashboard/projects/[id]`. El guardado/lectura está ahora en `comment-moments-store.ts` (solo servidor). Regla: nada de `node:*` en módulos que importe `select.ts`.

## Descargar todos los clips con portada en un ZIP (2026-11-12, sin commit)
- Botón "Descargar todos con portada (N)" en la barra de filtros de clips (`clips-panel.tsx`, CSS `.clip-review-download`): baja en un solo ZIP los clips renderizados que se ven con los filtros actuales, cada uno con su portada al final si tiene miniatura (si no, va sin portada; el tooltip dice cuántos).
- Ruta `GET /api/assets/[assetId]/clips/zip?cover=1&ids=…` (máx. 200, mismo orden que la lista). ZIP en streaming sin compresión y sin dependencias: `src/lib/zip-stream.ts` (cabecera de cada archivo antes de prepararlo → el navegador empieza a bajar en ~1 s; ZIP64 si pasa de 4 GB; limpia temporales si se cancela). Nombre de archivo compartido en `src/lib/clips/download-name.ts`. Si falla la portada de un clip, ese va sin portada.
- Causa real de la espera al descargar con portada (también la descarga de uno en uno): `makeCoverAppendedExport` nunca lograba la unión rápida y re-codificaba el clip entero (minutos por clip). El segmento de portada no tenía las mismas cabeceras H.264 que el clip: rango/matriz de color del JPG (pc/bt470 vs tv/bt709) y `pic_init_qp` (el clip 16, la portada 18). Arreglo en `append-cover.ts`: lee el color y el QP inicial del clip (`coverEncodingHints`, `avcPicInitQp`), codifica la portada con esos valores (`-qp`, `out_range`, `out_color_matrix`, etiquetas de color) y prueba primero `veryfast` (el preset de los renders). Medido: 3 clips reales en 1,7–2,5 s cada uno (antes: el ZIP de 3 clips tardó 5,4 min). Salida verificada: +0,1 s de vídeo, audio intacto, sin errores al decodificar, el último fotograma es la portada con color correcto.
- Tests: `zip-stream.test.ts` (4), `append-cover.test.ts` (3). Suite 1239/1240: el único fallo fue un timeout de `frame-check.test.ts` por carga del equipo; solo pasa 10/10. tsc y eslint limpios.
- Pendiente / observado: la casilla dice "0,3 s" pero `COVER_HOLD_SECONDS` es 0,1 s (no se tocó). Cancelar la descarga no detiene un ffmpeg que ya esté preparando un clip (termina y se borra).

## Edición viral con efectos (2026-11-13, sin commit)
Capa de edición estilo plantillas virales que se aplica **después** del render normal (funciona con cualquier encuadre). Opción "Edición viral con efectos" en la búsqueda de clips (panel del proyecto, subir video, importar enlace, inicio rápido) y pestaña "Edición viral" en el editor del clip.
- `src/lib/viral-edit/`:
  - `plan.ts`: catálogo cerrado (punch, slowzoom, shake, flash, glitch, vignette, bw, freeze, slowmo, replay, text, sfx), 6 plantillas (`hook_punch`, `reaction`, `beat`, `storytime`, `before_after`, `epic_replay`), intensidades Suave/Normal/Máximo (separación mínima entre efectos fuertes 5/3,5/2,5 s), tonos, esquemas zod, `nextTemplate`.
  - `planner.ts`: plantilla + momentos medidos + textos del director → plan. `pickTemplate` (sin IA) y `templateScores` (aprende de "¿Cómo le fue?").
  - `timeline.ts`: congelados, cámara lenta y repeticiones alargan el clip; mapea tiempos del render normal al editado (`mapReplay` para efectos en la repetición).
  - `render-args.ts`: grafo FFmpeg (split/concat por piezas, zoom con `scale eval=frame`+`crop`, sacudida, `eq`, `hue`, `vignette`, `rgbashift`+`noise`, `drawbox` para flash, `ass` para textos, `amix` de sonidos). `ass.ts`: estilos de texto (gancho arriba, palabras clave, remate, reacción, rótulo). Sin emojis (libass los dibuja sin color).
  - `sfx.ts`: 7 sonidos sintetizados con FFmpeg (whoosh, impacto, boom, ding, subida, pop, disco rayado) en `%TEMP%/clip-ia-sfx/v1`; sin descargas ni derechos.
  - `signals*.ts`: picos de volumen, eventos YAMNet (si está), golpes/drop de la música y caras en los momentos clave.
  - `apply.ts` / `for-clip.ts`: orquestación; el director de IA (`src/lib/ai/viral-director.ts`) elige plantilla y escribe gancho/remate/palabras clave/reacción ligados al clip; si no hay IA, reglas.
- Worker: `src/worker/tasks/render.ts` aplica la edición justo antes de subir el archivo (si falla, entrega el clip sin efectos con aviso). `renderOptions.viralEdit` guarda opciones, plan, plantillas probadas y `custom` (si el usuario editó la lista, se respeta tal cual). Con edición viral, el clip nuevo lleva `autoZoom: false` y `plainHook: true` para no duplicar zooms ni el rótulo ADELANTO. `CLIPS_VIRAL_EDIT=false` lo apaga.
- API render: acepta `viralEdit` (no enviado = se mantiene; null = se quita).
- Tests: `src/lib/viral-edit/viral-edit.test.ts` (22). Renders reales de las 6 plantillas sobre el clip 7fec8113 (64 s, 60 fps): 55–85 s de render cada uno.
- Pendiente: música de fondo propia (no incluida), emojis a color, probar más videos y calibrar con ejemplos virales del usuario.
- Arreglos tras revisar renders (mismo día): los subtítulos del clip se queman **después** de los efectos (así el zoom no los saca del cuadro, no se repiten en la repetición y conservan el color en el blanco y negro): el render normal sale sin subtítulos y `apply.ts` los pasa a `viral-captions.ass` remapeado con `remapAssTimes`; si la edición falla, `burnCaptionsOnly` los quema solos. Textos colocados según dónde está la cara (`textPositions`: debajo si la cara está arriba, encima de la cabeza si está en el centro), gancho en ≤2 líneas con caja oscura, "1º" sin símbolo de grado, palabras clave omitidas si el subtítulo ya las muestra (`withoutRepeatedKeywords`), zoom Normal 1.22, flashes de 0,2 s. Con edición viral el render fuerza `autoZoom:false` y `plainHook:true` (sin ADELANTO). 28 tests en `viral-edit.test.ts`.
- Visto en la revisión y sin resolver: el zoom escala todo el cuadro (en Streamer de Kick la unión webcam/juego se mueve un poco); idea: zoom solo sobre el panel de la cara.

## «Seguir al hablante» · Escena movida más estable (2026-11-13, sin commit)
Petición: varias personas y mucho movimiento; reconocer bien quién habla, no encuadrar como loco, pocos cambios de encuadre.
- Diagnóstico (traza + banco de pruebas): el modo aceptaba cambios de hablante de 0,9 s (`isFastSceneTurn`), sin la verificación de "evidencia clara"; dentro de una toma la cámara iba y venía a quien decía una palabra; sin hablante volvía al centro de la imagen (0,5) entre dos personas; no usaba los filtros de manos/objetos tomados por caras.
- Cambios (solo con `busyScene`, interruptor único `CLIPS_SCENE_STEADY=false`):
  - `framing/busy-scene.ts` `holdBriefFramings`: dentro de una toma, cada encuadre dura ≥3,5 s (`MIN_FRAMING_SECONDS`); los más breves toman el encuadre anterior (o el siguiente al inicio de la toma). Una toma más corta que eso se queda con un solo encuadre: el de quien más habla en ella (`framedTalk`, actividad de boca de la cara encuadrada) o, sin habla, el más largo. Seguir a alguien que camina no cuenta como cambio.
  - `tracking/follow.ts`: filtros `withoutGhostFaces`/`withoutStaticFaces` también en este modo; `protectDistantSpeaker` (mantener el último encuadre si el hablante se tapa); el relleno al centro (0,5 sin cara) pasa a ser hueco → la toma toma el encuadre de su primera persona; `fillGaps carryAcrossShots`.
  - Probado y descartado: el plan de protagonista en este modo (calma más pero pierde hablante y una "cara" fugaz de una mano movía el encuadre todo el clip) y una excepción para turnos confirmados por voz+labios ≥2 s (no mejoraba).
- Banco de pruebas sin renderizar (escaneo en caché `var/cache/scans`, scripts en el scratchpad de la sesión: `scene-bench.mts`, `bench.sh`, `scene-metrics.mjs`, `windows.mjs`), 11 clips de 5 videos con busyScene: reencuadres dentro de toma 98,5 → 57,9 /min (suma), recorrido de cámara 19,9 → 8,3, caras al borde 224 → 202; hablante sostenido en cuadro (ventanas de 2 s con un hablante claro) 79,8 % → 77,1 % (pierde en cámara en mano ambigua, 2ac9b85e y 401261c3).
- Tests: 6 nuevos en `busy-scene.test.ts`. Suite 1285/1286 (el fallo es `frame-check` por carga; pasa solo). tsc y eslint limpios.
- Trazas de depuración: marcador `%LOCALAPPDATA%\clip-ia\follow-trace.on` → BORRAR al terminar.
- Render real c033c8d3 (carros, 64 s): hablante sostenido 73 → 81 %, reencuadres 11,3 → 7,5 /min, nota 95 igual. Revisión visual (subagente, 1 fotograma/s): saltos dentro de toma ~5 → ~2; 8–17 s ya no salta y se queda con el que habla; 40–48 s deja de ir y venir por la pared vacía. Peor: 23–28 s (inicio de toma con paneo, sin caras) ~5 s de vehículo/llanta sin nadie y pierde a la chica 1 s en «en este carro» (turno breve, por diseño). Planos vacíos de 4–7 s y 18–22 s iguales en ambos (paneos de la fuente).
- Renders reales pendientes al cerrar (en cola, se hacen solos con el código nuevo): 13e5bbb2, a1711d85, 2ac9b85e. Marcador de trazas ya borrado.
- Mejora posible no hecha: al inicio de una toma sin caras (paneo), no anclar el encuadre en la primera persona que aparecerá después.
- Arreglo 23–28 s (2026-11-13 noche): el relleno al centro (0,5) solo se vuelve hueco si hay caras en la muestra; sin nadie en pantalla (paneo) se queda en el centro. Antes la toma 19,9–45 s tomaba prestada una detección suelta en el borde (23 s) y la cámara quedaba pegada a la izquierda 20–24,5 s. Banco: c033c8d3 sostenido 78 → 80 %, reencuadres 8,5 → 7,5; total 77,5 % / 56,9 reencuadres/min; resto igual. Hojas de comparación en el scratchpad (`fix/sheet-final*.png`); Revisión visual del tramo 17–31 s (subagente): recortes vacíos 4 → 2 (22–23 s); en 20, 21 y 24 s ya salen personas (algo cortadas por el paneo de la fuente); llega igual de bien al barbudo a los 26 s. Render real con el arreglo (23:15): nota 95, hablante sostenido 73 → 83 %, reencuadres 11,3 → 6,6 /min, caras al borde 31 → 33. Los renders en cola también terminaron con el código nuevo: 13e5bbb2 nota 100, a1711d85 95, 2ac9b85e 84. Marcador de trazas borrado.
- Subtítulos con congelados/repeticiones: `remapAssTimes(ass, pieces)` parte cada subtítulo en las piezas del clip editado (sigue la cámara lenta, se corta donde se inserta un congelado o una repetición y vuelve a salir sincronizado en la repetición). Limitador de audio a 0,89 (pico ≈ −1 dB). Probado con un clip de GTA (Repetición épica): texto y zoom bien. **Pendiente: volver a renderizar ese clip (7fb2f351) para ver el subtítulo ya sincronizado en la repetición.** Posible exceso: Normal mete ~8 zooms pequeños en 69 s (`secondaryPunches`); revisar si recargan.

## «Escena movida»: el que habla no salía en pantalla (2026-11-14, sin commit)
- **Queja del usuario:** "habla personas y no los muestra". Verdad visual (subagentes, fotograma a fotograma):
  - Conversación de 4 en mesa (13e5bbb2): el que habla en cuadro solo el 18 % del tiempo (antes de la estabilidad, 32 %). El hombre de la derecha habla de perfil unos 14 s y nunca salía.
  - Carros (c033c8d3): el que habla se ve ~33–40 %. La cámara se pega a A, el más grande y cercano, mientras hablan B, C o el vendedor D (48,5–58 s).
- **La métrica «hablante sostenido» del banco engaña** (80 % en c033): usa la misma actividad de boca que falla. Usar verdad visual (scratchpad `gtscore.mjs` + `gt13.json`).
- **Causa de fondo:** la actividad de boca (diferencia entre fotogramas a 320×240, 8 fps) no identifica al hablante en grupos: perfiles, risas, un niño que se mueve. Contra la verdad visual:
  - las mejores lecturas de la señal dan ~40–50 %;
  - a resolución completa (1920 px) no mejora;
  - la sincronía voz-labios (av-sync) da ~30 %;
  - la diarización mezcla voces (speaker_0 = varias personas).
- **Hecho:**
  - `layout-plan.ts`: opción `groupViewsOnly`. Plano ancho, dividida o cuadro completo solo con ≥3 caras principales.
  - `follow.ts`:
    - `sceneGroupLayout` activa esas vistas en «Escena movida» cuando la vista automática estaba apagada (2 voces + labios no fiables). Interruptor `CLIPS_SCENE_GROUP_VIEW=false`.
    - Resultado: 13e5bbb2 pasa de 18 a 76 % (verdad visual); ninguno de los otros 10 clips cambia.
  - `busy-scene.ts` `holdBriefFramings`: un encuadre breve se conserva si la persona encuadrada habla claramente (actividad media ≥2 y ≥1,2× la de los vecinos). Banco 77,7 → 79,8 %, 61 reencuadres/min (el original tenía 98).
  - Tests: video 596 OK, tsc y eslint limpios.
- **Pendiente (lo importante):** detección real de quién habla, es decir, un modelo audio-visual de hablante activo (tipo Light-ASD/TalkNet) o mejor diarización con asignación voz→cara. Sin eso, en c033 el que habla seguirá sin verse la mitad del tiempo. Requiere descargar un modelo: pedir permiso al usuario.
- **Render real 13e5bbb2 (2026-11-14 02:27, nota 92):** revisión visual ~80 % del tiempo de habla con el que habla en pantalla (antes 18 %). 5 cambios de vista en 46 s.
  - Falla todavía el hombre de la derecha en 3–6 s y 40–42 s: la vista ancha se centra en el grupo de la izquierda.
  - En la mesa completa (~23 s) las caras quedan pequeñas (60–80 px de 1080).
  - El salto del vertical cerrado a la mesa completa (24,6 s) es brusco.

## «Escena movida»: modelo de hablante activo LR-ASD (2026-11-14, sin commit)
- **Qué es:** LR-ASD (Liao et al., IJCV 2025, licencia MIT, github.com/Junhua-Liao/LR-ASD, commit 1b6dcd2), pesos `finetuning_TalkSet`. El usuario aprobó descargarlo, junto con el paquete `onnx` de Python (solo para convertirlo).
- **Instalación:** `npm run models:install:active-speaker` (`scripts/install-active-speaker-model.mjs` + `scripts/export-active-speaker-model.py`).
  - Descarga código y pesos fijados con SHA-256 y los convierte a `var/models/lr-asd-talkset-v1.onnx` (3,4 MB). Necesita `torch` y `onnx` en Python.
  - El MaxPool3d del audio se cambia por un MaxPool2d equivalente (mismo resultado; el original no es ONNX válido).
  - Ya está instalado en esta PC. También aparece en `preflight`.
- **Código:**
  - `src/lib/video/framing/mfcc.ts`: MFCC idéntico a python_speech_features, con prueba contra valores de referencia.
  - `src/lib/video/tracking/active-speaker.ts`:
    - pistas de caras del escaneo (cortadas en cortes y huecos de más de 0,6 s);
    - recorte gris de la boca de 112×112 a 25 fps, como en el entrenamiento;
    - audio a MFCC;
    - puntuación por fotograma, media de ventanas de 1 y 2 s.
    - Caché en `var/cache/active-speaker/`. Tarda ~20 s por cada 43 s de clip (4 hilos, `VIDEO_ASD_THREADS`).
  - `follow.ts` (solo con `sceneSteady`):
    - la actividad de cada cara pasa a ser `activityFromScore(puntuación)`, y la sincronía voz-labios se ignora;
    - `modelTurns` cuenta como turnos visuales confiables, lo que permite abrir el plano automático y hacer cambios de turno más rápidos.
    - Sin el modelo, o con `CLIPS_ACTIVE_SPEAKER=false`, todo queda como antes.
- **Medido contra verdad visual** (`gt13.json` y `gtc033src/gt.json` en el scratchpad; la de c033 la hizo un subagente, en coordenadas de la fuente):

  | Clip | Elección por fotograma (modelo) | Elección por fotograma (boca) | Encuadre final, sin modelo | Encuadre final, con modelo |
  |---|---|---|---|---|
  | 13e5bbb2 | 70 % | 32 % | 76 % | 80 % |
  | c033c8d3 | 52 % | — | 39 % | 63 % |

  - Variantes descartadas (13e5 / c033):
    - sin «turnos confiables»: 79 / 47 %;
    - solo vertical: 54 / 47 %.
  - Otros clips del banco:
    - ddfd38f4 hace un movimiento suave a los 15 s para centrar al que habla (el otro queda al borde, dentro del cuadro);
    - 2ac9b85e tiene menos reencuadres pero más inversiones;
    - el resto queda igual o más calmado.
- **Render real con el modelo (2026-11-14, nota 100 en ambos), revisión visual cada 0,5 s** (scratchpad `chkasd/<clip>/resultado.md`):
  - 13e5bbb2: el que habla se ve 87 % + 4 % parcial (antes 18 %, y 80 % con las vistas de grupo). La mitad de esos casos son el plano ancho en banda, con caras pequeñas. Hay cortes secos entre el plano ancho y el primer plano.
  - c033c8d3: se ve 76 % + 7 % parcial (antes 33–40 %). Quedan saltos laterales bruscos de la ventana (45,6; 56,6; 57,6 y 62,6 s), unos 15 cambios de encuadre en 63 s, y 53,5–54,75 s centrado en B mientras habla D.
- **Saltos de c033c8d3 (revisado el mismo día):**
  - Los «saltos laterales bruscos» (45,6; 56,6; 57,6 y 62,6 s) caen en lo que FFmpeg marca como cortes. **Corrección posterior:** c033c8d3 no tiene cortes de cámara; un subagente revisó fotograma a fotograma y son barridos rápidos de la misma cámara en mano (igual en 401261c3 y a1711d85). El salto queda en medio del barrido, donde el desenfoque lo disimula.
  - Lo que sí estaba mal eran las vistas breves a mitad de toma. Seguir un turno partía el plan de vistas, por ejemplo una vista ancha de 1,3 s en 46,0–47,3.
  - Arreglo: `steadyLayout` en `busy-scene.ts`, que se aplica en `follow.ts` con `sceneSteady`. Un cambio de vista a ≤1,5 s de un corte se mueve al corte, y una vista de menos de 2,5 s toma la del vecino más largo.
  - Banco: solo cambia c033c8d3, al que se le quita ese tramo (acierto 63 → 62 %, dentro del ruido). Tests: 603 OK.
  - Render real (nota 100): la ventana medida fotograma a fotograma (`chkasd/c033c8d3/trace.txt`) confirma que desapareció la vista ancha de 46,1–47,3. El resto de cambios queda igual y casi todos caen en cortes.
- **Pendiente:**
  - Error de elección todavía visible en c033c8d3: en 16,6–17,8 la ventana se va hacia C mientras habla B, y en 53,5–54,75 se queda en B mientras habla D.
  - En 13e5bbb2 (una sola toma, sin cortes) los cambios entre plano ancho y vertical son cortes secos. Una transición corta (zoom) podría suavizarlos.
  - «Seguir al hablante» normal no usa el modelo todavía; podría beneficiarse, pero hay que medirlo.
  - La primera vez cada clip de «Escena movida» tarda ~20–40 s más.

## Herramientas gratis: YuNet, Silero, GPU, TransNetV2, pyannote, Demucs (2026-11-14, sin commit)
El usuario aprobó descargar e integrar todo («hazlo todo», «todos»). Medido con el banco de 11 clips (scratchpad `run.sh`, `agg.cjs`, `gtscore.mjs`).

| Configuración | Acierto 13e5 | Acierto c033 | Sostenido (11 clips) | Reencuadres/min (suma) |
|---|---|---|---|---|
| Antes (RFB-320 + ASD + steadyLayout) | 80 % | 62 % | 86,8 % | 51 |
| YuNet + TransNetV2 + Silero + GPU | 81 % | 76 % | 83,6 % | 71 |
| **YuNet + cortes de FFmpeg + Silero + GPU (por defecto)** | **81 %** | **73 %** | **89,0 %** | **49** |
| Igual, sin Silero | 81 % | 76 % | 82,3 % | 68 |
| Igual que la por defecto, con hablantes de pyannote en vez de Deepgram | 81 % | 73 % | 88,4 % | 49 |

- **Instalación:**
  - `npm run models:install:vision`: YuNet, SFace, Silero VAD y TransNetV2 en `var/models/`, con SHA-256.
  - `npm run models:install:audio-tools`: venv `%LOCALAPPDATA%\clip-ia\audio-venv` (con `--system-site-packages`) con pyannote.audio 4.0.7, demucs 4.0.1, truststore y opentelemetry-api.
  - `preflight` lista todo.
- **YuNet** (`tracking/face-detector.ts`, por defecto):
  - `detectFaces()` sirve a todos los que buscan caras.
  - Entrada 640×480 (×2, `YUNET_SCALE`); puntuación pasada a la escala de RFB (0,5→0,6) y 5 puntos (`FaceBox.landmarks`).
  - El escaneo lleva `-yunet2` en la clave de caché. `FACE_DETECTOR=rfb` vuelve al anterior.
  - Revisión visual de 70 fotogramas: de las caras que solo encontró YuNet, 11 de 12 eran reales; de las que solo encontró RFB, 1 de 3.
- **GPU (DirectML)** (`models.ts`, `createAcceleratedSession`/`runSession`): para YuNet y el modelo de hablante activo. Medido: ASD 3,2× y YuNet 2× más rápidos. `VIDEO_GPU=false` lo apaga.
- **Silero VAD** (`tracking/voice-activity.ts`): solo en «Escena movida» con el modelo de hablante activo. Donde nadie habla (prob. < 0,3), la actividad de la boca se multiplica por 0,3. `CLIPS_VOICE_ACTIVITY=false` lo apaga.
- **TransNetV2** (`tracking/shot-cuts.ts`): **opcional, `SHOT_DETECTOR=transnet`**.
  - Un subagente revisó fotograma a fotograma 401261c3, a1711d85 y c033c8d3: ninguno tiene cortes reales, solo barridos de cámara en mano. TransNetV2 lo ve bien (0 cortes).
  - Aun así, el encuadre es más estable saltando en esos barridos, porque el desenfoque disimula el salto. Puede servir en Película o King League, que tienen cortes reales, pero no está medido.
- **Demucs** (`ai/vocal-isolation.ts` + `scripts/separate-vocals.py`):
  - En `analysis.ts`, si un tramo sigue sin texto tras el reintento normalizado, se aísla la voz y se transcribe otra vez.
  - Probado: 15 s de audio se separan en 26 s. `VOCAL_ISOLATION=false` lo apaga.
- **pyannote** (`ai/local-diarization.ts` + `scripts/diarize.py`):
  - En `analysis.ts`, solo si el proveedor no trajo hablantes (Whisper, Groq): etiqueta palabras y segmentos con `speaker_N`.
  - Con Deepgram no aporta: mismo acierto.
  - Usa `HF_TOKEN` (lo puso el usuario en `.env`) solo para la primera descarga.
  - Se forzó `PYANNOTE_METRICS_ENABLED=false` para que no envíe telemetría. `truststore` hace falta porque la descarga fallaba con «self-signed certificate in chain».
  - `LOCAL_DIARIZATION=false` lo apaga.
- **SFace:** instalado pero no integrado. Las caras del escaneo a 320×240 son demasiado pequeñas; haría falta una pasada a resolución completa (por ejemplo, durante la decodificación del ASD).
- **Tests nuevos:**
  - `face-detector.test.ts`, `shot-cuts.test.ts`, `local-diarization.test.ts`.
  - `isYuNet` tolera sesiones simuladas sin `outputNames`.
  - Resultado: 712/713 pasan; `frame-check` falla solo por tiempo bajo carga y pasa solo.
- **Propuesto al usuario, pendiente de su respuesta:** activar el hablante activo y Silero según el modo:
  - «Seguir al hablante» con 2 o más caras, Hook y Película·Mejores escenas: sí.
  - Resumen narrado, Música, Humor, Exterior y Kick: no.
  - TransNetV2 en Película y King League; Demucs siempre en Música; Silero para «Quitar silencios».
  - Medir cada uno antes de dejarlo.

## Streamer de Kick · GTA VI: cámara no detectada y escenas mezcladas
- **Causa:** el streamer (Rubius) alterna cámara en la esquina + juego, cámara a pantalla completa y juego sin cámara. El detector pedía la cámara en la mitad del clip y sin moverse; fallaba y caía al plan B (juego apaisado con fondo borroso), que además se guardaba como layout del clip, así que «Renderizar de nuevo» lo repetía. 4 de 7 clips del proyecto da4fe4c4 quedaron así (d0ae3736 por un error de memoria de FFmpeg).
- **Detección (`streamer-panels.ts`, `streamer-layout.ts`):** modo `relaxed` solo para GTA VI (`RELAXED`: radio 0,07, presencia ≥ 30 % y ≥ 3 muestras, deriva ≤ 0,07, cara en el tercio lateral y con score ≥ 0,85). `SeenFace.score` opcional. Los bordes de la cámara se miden solo en los fotogramas donde se ve la cámara (antes con todos: nunca había bordes estables y el panel salía con franja de juego a la derecha). En 5 clips reales: 5/5 detectan cámara (antes 2/5).
- **Plan B ya no se guarda (`render.ts`, al final):** si el clip era `kick_streamer` y hubo `fallback`, se guarda el layout elegido y un aviso en `qualityWarnings`. Reparados por SQL 7 clips GTA VI guardados con `blur`/`crop`.
- **Escenas (`scan-decisions.ts`: `planGtaviSceneTimeline`, `mergeScenePaths`):** `stack` (cámara + juego, dos paneles), `cam` (cámara completa: recorte de la cara) y `game` (juego solo: recorte vertical a pantalla completa siguiendo la acción). Solo con una cámara fija (no con varias posiciones). Se descarta si `stack` < 15 % del clip. Apagar con `CLIPS_GTAVI_SCENES=false`.
- **Probado:** 618 pruebas de video, tsc y eslint OK. Render real de 84e4d798: escenas detectadas stack 0–11, game 11–29, stack 29–51, cam 51–55, game 55–62; la revisión visual dio ~50 % de encuadre correcto antes del arreglo de bordes de cámara (que redujo la cámara de 770 a 402 px de ancho; no re-renderizado).
- **Pendiente:** (1) volver a renderizar los 7 clips restaurados y revisar; (2) en `game` el recorte a veces cae en menús (mapa/iFruit) y el juego sale oscuro; (3) 4,3 s de negro al final de 84e4d798 vienen del video original (recortar el final del clip); (4) clip de 10 s sin cámara con panel superior vacío se arregla con las escenas pero falta medir en más clips; (5) nada commiteado.

## Herramientas por modo y «rebote» de Escena movida (2026-11-14/16, sin commit)
- **Por modo** (el usuario aprobó «si hazlos»):
  - **Hablante activo + Silero** también en «Seguir al hablante» normal (incluye Película → Mejores escenas) y en Hook. Solo cuando dos o más caras comparten la imagen (≥15 % de las muestras) y no en exterior ni con caras marcadas a mano. Interruptor temporal `SX_ASD_FOLLOW=false`.
    - **Sin medir:** la medición se cortó porque la terminal dejó de responder; banco con `BENCH_MODE=normal|hook` en `scene-bench.mts`.
    - El panel de arriba del Hook en Escena movida ya tenía todo lo de Escena movida.
  - **TransNetV2** en Película (Resumen narrado y Mejores escenas), con `withShotDetector` en `processRender` (AsyncLocalStorage, `shot-cuts.ts`). Un subagente revisó a ojo 5 películas: TransNetV2 encontró 4 cortes reales que FFmpeg no veía (3 secos y 1 fundido) y 1 falso (un monitor que se enciende). King League sigue con FFmpeg porque no hay clips para medirlo.
  - **Demucs siempre en Música:** en `analysis.ts` se transcribe la voz aislada; si falla, el audio normal.
  - **Silero en «Quitar silencios/Recortar pausas»:** `speechSpans` (`voice-activity.ts`) → `planTightCut(words, duration, voiced)` no corta una pausa a través de voz que la transcripción no recogió.
- **«Rebote» al mover la cámara** (queja del usuario; su hipótesis era correcta):
  - Causa: cuando la cámara original gira, la cara enfocada se desliza por el cuadro y el recorte la persigue contra el giro, y luego vuelve al que habla. `holdBriefFramings` solo atrapa saltos (>30 % del recorte en 0,5 s), no deslizamientos graduales.
  - Arreglo: `holdExcursions` (`busy-scene.ts`). Una ida de ≥45 % del recorte que vuelve a ≤20 % en ≤4 s, dentro de una toma, se mantiene en el punto de partida, salvo turno real (habla clara allá). `CLIPS_SCENE_EXCURSIONS=false` lo apaga.
  - Además, `followCamera` (`crop-path.ts`) limita la velocidad hacia el objetivo a ω×distancia, para que el muelle no se pase. No cambia los movimientos desde reposo; en las pruebas no hacía falta, pero evita el rebote del muelle.
  - Medido (detector `bounce.mjs` en el scratchpad: ida ≥6 % del ancho que vuelve ≥50 % en ≤3 s, sin corte):
    - 12 clips de Escena movida del 16-11: 13 → 9 idas y vueltas; sostenido 88,5 → 90 %, reencuadres 65 → 59. Las que quedan son una persona que habla mientras se mueve.
    - Banco de 11: 8 → 2; acierto 81 % y 73 % sin cambio; reencuadres 49 → 38; recorrido 8,6 → 5,4. Coste: cb7836db sostenido 100 → 89 %; caras al borde 326 → 356.
- **Arrastre en giros rápidos de la cámara original** («Sí, ajústalo»):
  - Revisión a ojo de 14338731 tras `holdExcursions`: el vaivén grande desapareció. Quedaba un arrastre leve: la cámara gira rápido, el recorte llega 0,25–0,5 s tarde y corrige.
  - Arreglo: `fastPanSpans` (`busy-scene.ts`) marca los tramos con |dx| ≥ 3 px por muestra del mapa de 160 px (≈15 % del ancho por segundo), desde 0,25 s antes hasta 0,5 s después, sin cortes.
  - `follow.ts` los pasa como `CameraTransition` con muelle de 0,3 s y zona muerta del 8 % del recorte. `crop-path.ts` acepta `seconds` y `deadZone` por tramo. `CLIPS_SCENE_PAN_FOLLOW=false` lo apaga.
  - Banco de 11: acierto 13e5 81 %, c033 73 → 74 %; idas y vueltas 2 → 1; caras al borde 356 → 335.
  - 12 clips del 16-11: sostenido 90 → 90,6 %; borde 307 → 274; idas y vueltas 9 → 12, pero las nuevas son de ida larga (3–12 s), no vaivenes.
  - Tests: framing 245/245.

## Streamer de Kick: cara falsa dentro de la cámara (23 nov)

- **Síntoma:** en los clips del proyecto "Probé TODOS los JUEGOS OCULTOS de GTA 6" el panel de cámara salía con la frente cortada y una tira oscura del juego con línea de neón bajo la cara (clips 3, 4, 5); el clip 6 caía al layout de respaldo.
- **Causa:** dentro de la webcam el detector veía dos "caras" a la vez: la real (puntuación 0,93) y un póster (0,77, más quieto). `streamerPanelsFromFaces` desempataba por menor deriva y elegía el póster, 10 % de la altura más abajo.
- **Arreglo:** `src/lib/video/tracking/streamer-panels.ts`: con presencias parecidas (diferencia ≤ 0,15) gana la cara de mayor puntuación mediana (`clusterScore`) y solo después la más estable. Pruebas nuevas al final de `streamer-panels.test.ts`; 627 pruebas de video pasan.
- **Verificado:** clips 3, 4, 5, 6, 7 y 8 re-renderizados y revisados por un subagente: cara completa, sin tira, layout correcto. El 6 ya no cae al respaldo.
- **Pendiente:** el panel de juego puede dejar ver un borde del recuadro de la cámara a la derecha (los bordes del overlay se miden unos 100 px dentro del real); los clips 1 y 2 no se re-renderizaron con el arreglo del 4 al 8 (el 2 sí tras el reinicio del worker); varios momentos elegidos caen en pantallas de carga o negro (selección por audio); `src/lib/owner*.ts` (`owner-access`, `owner-http`) no existen aunque `api/owner/*` y `api/auth` los importan: `tsc` falla por eso, no por este cambio.
