# Ingeniería y funcionamiento actual de CLIP IA

Este documento describe el flujo que existe en el código de esta copia y distingue las capacidades comprobadas de las que todavía dependen de servicios, datos o validación audiovisual reales. No implica que las funciones enumeradas como parciales estén terminadas.

## Arquitectura observada

- **Interfaz y API:** Next.js 16.4.2, React y TypeScript en `src/app`. Las rutas API validan las operaciones y consultan la base de datos; las páginas muestran proyectos, activos, clips, edición y exportación.
- **Persistencia:** PostgreSQL con Drizzle (`src/lib/db/schema.ts`). Proyectos, archivos, trabajos, transcripciones, clips, revisiones y publicaciones guardan el estado del flujo. `render_options` es JSONB y permite añadir metadatos de render sin cambiar columnas.
- **Cola y procesos:** `pg-boss` desacopla análisis, importación, render, miniaturas y tareas sociales. Los handlers viven en `src/worker/tasks`; hay checkpoints de transcripción, reintentos, cancelación/pausa y recuperación de trabajos.
- **Archivos:** los originales y salidas se almacenan en rutas privadas administradas por `src/lib/storage`. Las descargas pasan por rutas protegidas. El directorio privado de medios se conserva como datos del usuario.
- **Audio y video:** FFmpeg/FFprobe se invocan desde `src/lib/video`. Hay filtros de formato, subtítulos ASS, tratamiento de audio, escaneos visuales y composición. Los modelos locales opcionales y proveedores externos se configuran fuera del código.

## Flujo real de extremo a extremo

1. **Crear/importar:** el usuario crea un proyecto y sube un archivo por fragmentos reanudables o importa una fuente mediante `yt-dlp`. Se validan tamaño, tipo declarado y firma real; se calcula una huella y se registra el activo.
2. **Encolar y transcribir:** la API persiste el trabajo y lo envía a la cola. El trabajador inspecciona streams, extrae audio por segmentos y solicita transcripción a un proveedor configurado. Los segmentos y sus resultados se guardan para poder reanudar; la diarización depende del proveedor y de que este la devuelva.
3. **Analizar y proponer:** el flujo de clips construye contexto a partir de la transcripción y el brief/perfil elegido. Según el modo puede añadir señales de volumen, eventos de audio, cambios de escena, rostros, movimiento, música, deportes o puntuaciones editoriales existentes. Un modelo propone un conjunto de candidatos y, si está configurado, otro paso los juzga. Las reglas posteriores ajustan límites a palabras/oraciones, comparan solapamientos, eliminan repeticiones y guardan puntuación y razones.
4. **Editar y preparar:** cada candidato conserva texto, tiempos, configuración de encuadre y formato. El editor permite cambiar cortes, subtítulos, seguimiento y formato; la selección de encuadre y varias mejoras opcionales se aplican al volver a renderizar.
5. **Renderizar:** el trabajador prepara composición/seguimiento, formato, subtítulos y filtros FFmpeg; mide progreso y puede corregir o reemplazar un encuadre automático. Las salidas se guardan como versiones privadas.
6. **Verificar y entregar:** FFprobe valida video, resolución, duración y presencia del audio que existía en la fuente. Se revisan señales disponibles de pantalla negra/congelada, encuadre, continuidad y ubicación de subtítulos; las advertencias quedan en la tarjeta. La salida se carga al almacenamiento y se puede reproducir, editar o descargar.
7. **Fallar o recuperar:** errores de proveedores, FFmpeg, importación o cola quedan asociados al trabajo/clip; hay reintentos y recuperación de estados. Los fallos de dimensiones, duración, salida vacía o pérdida de audio de origen impiden marcar el render como completado.

## Detección de momentos y límites actuales

La selección actual combina comprensión basada en transcripción con reglas y señales adicionales. Su resultado depende de la calidad de la transcripción, del brief, del proveedor/modelo disponible y de las señales que se pudieron medir. `clip.score` es una puntuación editorial estimada del contenido; no mide una probabilidad real de viralización. La interfaz ahora la llama **Potencial del contenido** y aclara esa limitación.

Además de los modos de render especializados ya existentes (música, humor, streamer de Kick, fútbol/King's League y película), ahora la búsqueda ofrece perfiles editoriales **Podcast**, **Streamer**, **Deportivo**, **Entretenimiento** y **Educativo**, con **Automático** como opción neutral. El perfil se guarda en la solicitud del trabajo, ajusta las instrucciones de propuesta/revisión/refinamiento, modifica la recomendación de duración automática y desempata candidatos cercanos según el criterio del perfil. Son criterios de selección y desempate; la composición y los efectos de render siguen en los modos de encuadre/edición existentes.

También se añadió **Selección estricta**: el umbral pasa a 82/100, se aplica en la búsqueda, revisión y corte final, y el máximo solicitado queda como límite superior. Puede devolver menos clips. El umbral no es configurable por el usuario todavía. La selección contextual tampoco reemplaza la revisión editorial: algunas señales visuales y de audio son heurísticas y no entienden por sí mismas toda la conversación.

La solicitud ahora también expone **Prioridad de selección**. **Calidad primero** es el valor predeterminado: conserva el umbral editorial normal de 70/100 (o 82/100 en selección estricta) y puede devolver menos. **Completar cantidad** pide y clasifica alternativas hasta el número solicitado cuando existen suficientes tramos válidos y distintos; no aplica un umbral de puntuación, pero sigue respetando los límites, la duración y la deduplicación temporal. La puntuación baja queda visible para que el usuario valore esas alternativas. La opción viaja con la solicitud guardada y se mantiene al abrir de nuevo el proyecto.

La prueba de escenarios reales (podcast de dos/cuatro participantes, reacciones, polémica, entrevista, educativo, deporte, música, audio deficiente, cámaras múltiples y video de más de una hora) requiere material audiovisual autorizado y recorrido completo con trabajadores y servicios activos.

## Calibración de puntuación editorial

El historial guardado de esta copia mostraba 72 clips sin ninguno por encima de 89; el máximo general era 77 y el máximo de Streamer de Kick era 83. El código reforzaba esa concentración al describir 90+ como "raro", mostrar al revisor la nota preliminar, volver a puntuar durante el ajuste de cortes y limitar a 85 los momentos visuales de RUNIT.

La rúbrica ahora permite 90+ cuando la evidencia lo justifica; el revisor ya no ve la nota preliminar, que pesa 20 % frente al 80 % del revisor independiente. El cálculo pondera las dimensiones según el perfil, y el análisis visual apoya la evaluación semántica con peso limitado. El refinador conserva la puntuación editorial cuando ajusta cortes y texto. Se eliminó el tope de 85 para clips RUNIT. Los mínimos de selección normal (70) y estricta (82) no cambiaron.

La puntuación sigue siendo una estimación editorial, no una probabilidad de viralidad. No se hicieron llamadas al proveedor ni se reprocesó material real en esta revisión; la calidad audiovisual de nuevas generaciones depende de verificarlo con material autorizado y el proveedor configurado.

## Cortes preparados antes de la revisión editorial

La selección independiente recibía las marcas de tiempo iniciales antes de que se aplicaran algunas correcciones de inicio y cierre. Ahora, para clips basados en conversación, se prepara el corte antes de esa revisión: se añade contexto local cuando hace falta, se quitan saludos o aire inicial, se elige un comienzo más claro si existe una frase mejor cercana y se lleva un final abierto hasta la resolución natural cuando cabe en la duración. Después de que la IA ajuste el rango, se repite esta corrección local para conservar límites de frase. Se vuelve a generar el extracto y se valida que el adelanto siga dentro del corte.

El modo respeta los ritmos especializados: no aplica el recorte conversacional genérico a humor, música, Hook, película ni a seguimiento de acción. No cambia la nota ni el mínimo de selección. El comienzo ahora se fija en el límite real detectado; antes se adelantaba 50 ms y ese fragmento podía hacer que la revisión leyera una frase que ya no aparecía en el video.

La base PostgreSQL no estaba disponible durante esta revisión, así que no se reprocesaron clips reales ni se ejecutó el flujo completo del trabajador. La lógica de cortes tiene pruebas con transcripciones simuladas; la validación editorial de distintos formatos sigue requiriendo videos autorizados y el servicio de base de datos activo.

## Control técnico independiente del contenido

Se agregó un control cuantitativo en `src/lib/video/quality-score.ts`, conectado al render real en `src/worker/tasks/render.ts` y mostrado en la tarjeta del clip:

- **Calidad técnica (0–100)** descuenta problemas detectados de imagen, subtítulos, encuadre, continuidad o composición de respaldo. No usa la puntuación editorial del contenido.
- **Cobertura** informa cuántos controles aplicables se ejecutaron. Los controles no disponibles no aparecen aprobados y no generan una penalización inventada; se muestran como “No disponible”.
- Archivo no vacío, resolución, duración y conservación del audio de origen son condiciones obligatorias antes de asignar una puntuación. El control de audio indica presencia de pista, no una evaluación perceptual de ruido, clipping o inteligibilidad.
- La puntuación resume evidencia existente, no es un estándar de certificación. Cuando la cobertura es parcial hay que leerla junto a los estados y las advertencias.

La puntuación se guarda dentro del JSONB existente (`render_options.technicalQuality`), por lo que no requiere migración. Los clips ya renderizados no reciben automáticamente una puntuación retroactiva; la tendrán en su siguiente render.

## Capacidades que siguen parciales o dependen del entorno

- La aplicación es una instalación local de propietario único, no una plataforma SaaS multiusuario con aislamiento por organización.
- El flujo real de proyectos necesita PostgreSQL y el worker. La suite de integración sí se ejecutó en la base aislada `_test`; no se aplicaron migraciones ni pruebas a la base de la aplicación.
- Transcripción, diarización y evaluación semántica final dependen de proveedores/modelos y credenciales configurados. No se efectuaron llamadas pagadas ni se mostraron secretos.
- Rostros, personas, hablantes y acción se siguen cuando el detector y la evidencia son adecuados; la identidad de hablantes no equivale a reconocimiento biométrico fiable. Si falta evidencia, se conserva una composición segura y el estado de calidad lo indica.
- Los perfiles de subtítulos presentes incluyen estilos como bold/clean y opciones de énfasis, pero no se verificó una galería completa de estilos por vertical ni el guardado de temas arbitrarios por usuario.
- La comprobación final cubre propiedades técnicas observables y advertencias, pero no sustituye escucha humana, aprobación editorial, revisión de contexto ni una auditoría perceptual de sincronía y legibilidad.
- Los perfiles de render Rápido, Equilibrado y Máxima calidad ya están disponibles por clip y como valor predeterminado de canal. No se estima el tiempo de render por adelantado porque depende del equipo, códec y material.
- Los controles de derechos no pueden demostrar titularidad automáticamente. La instalación debe seguir exigiendo al usuario material autorizado y no ofrece mecanismos para evadir Content ID o eliminar marcas de agua.

## Cambios de esta revisión

- Se añadió el score técnico independiente y su cobertura/estados por control; se valida tamaño real del archivo antes de finalizar.
- Se corrigió el borde inclusivo de duración para adelantos manuales (tolerancia para aritmética de coma flotante) y se alineó una prueba con el mínimo real de 0,1 s.
- Se ajustó la inicialización de preferencias del panel para no escribir varias variables de estado dentro de un efecto de sincronización.
- ESLint ahora ignora `.next-audit`, un directorio de salida generado que inflaba la ejecución con diagnósticos ajenos al código fuente.
- Se cambió la etiqueta “Puntuación viral” y el texto promocional que prometía clips virales por “Potencial del contenido”, aclarando que es una puntuación editorial, no una predicción.
- Se añadieron perfiles editoriales integrados al selector, al generador, al revisor, al refinador y al desempate, con duraciones automáticas recomendadas por perfil.
- Se añadió la selección estricta con corte de 82/100, manteniendo el número solicitado como máximo y dejando que el resultado contenga menos clips.

## Verificación realizada en esta copia

- `npm.cmd run doctor`: FFmpeg, FFprobe, yt-dlp y los modelos locales comprobados estaban disponibles; PostgreSQL no estaba accesible. No se inició el servidor local habitual porque su script puede iniciar PostgreSQL y aplicar migraciones.
- `npm.cmd run typecheck`: correcto.
- `npm.cmd test`: 132 archivos y 1.043 pruebas correctas. La prueba real de `frame-check` también pasó aislada.
- `npm.cmd run lint`: correcto, sin errores ni advertencias.
- `npm.cmd run test:e2e:render`: correcto. FFmpeg produjo salidas verticales de 1080×1920, conservó audio, procesó ajuste de color y confirmó por píxel la escena correcta en la división temporal.
- `npm.cmd run test:e2e`: no se pudo completar. Los cinco casos fallaron al iniciar el navegador porque falta el binario Chromium de Playwright en el entorno. La prueba que escribe/elimina filas en clips existentes no llegó a ejecutarse.
- `npm.cmd run build` (Turbopack predeterminado): no produjo progreso tras varios minutos y se interrumpió.
- Build de producción aislado con Webpack y `NEXT_DIST_DIR=.next-webpack`: correcto; generó todas las rutas. Se puede repetir en PowerShell con `$env:NEXT_DIST_DIR='.next-webpack'; npm.cmd run build -- --webpack`. El build de Webpack sobre el `.next` predeterminado chocó con un `EPERM` al crear tipos de rutas en una salida parcial ya existente, así que se dejó el build convencional intacto.
- La app sí se inició con el servidor de desarrollo aislado; `GET /` y `GET /login` devolvieron HTTP 200. El servidor se cerró al terminar la comprobación.

En esta primera comprobación no se recorrieron los flujos con PostgreSQL, proveedores de IA y los once tipos de material real solicitados. La suite de integración se ejecutó más adelante contra la base `_test`. En `var/private-media` hay datos privados de la copia; se conservaron intactos y no se usaron como material de prueba.

## Cierre de verificación de producción

Tras detectar que algunas copias de `node_modules` no coincidían con el lockfile, se restauraron las dependencias desde una instalación aislada creada con `package-lock.json`. No se modificaron `package.json` ni `package-lock.json`. Windows mantuvo bloqueados algunos binarios nativos durante la copia; los paquetes de ejecución usados en build y pruebas se comprobaron contra las versiones fijadas.

- Build Webpack de producción en `.next-webpack`: correcto; compilación, comprobación TypeScript y generación de todas las rutas completadas.
- La salida estándar `.next` no pudo regenerarse en este Windows: Next devolvió `EPERM` al crear carpetas de salida. La salida completa verificada queda en `.next-webpack`; el script del proyecto se dejó sin cambiar.
- `npm.cmd run typecheck`: correcto.
- `npm.cmd run lint`: correcto.
- `npm.cmd test`: 132 archivos y 1.043 pruebas correctas. La prueba de `frame-check` también pasó aislada (10/10); el primer intento concurrente tuvo un timeout temporal por carga.
- `npm.cmd run test:e2e:render`: correcto; vertical 1080×1920, mezcla de audio, ajuste de color y sincronización de la división temporal.
- `npm ci` informó 12 vulnerabilidades moderadas en el árbol auditado; no se aplicaron actualizaciones automáticas.
- La prueba Playwright de interfaz sigue pendiente porque falta Chromium. La suite de integración sí se ejecutó posteriormente contra `_test`; faltan los once escenarios audiovisuales con muestras reales autorizadas.

## Subtítulos editoriales añadidos

Se integraron ocho estilos de subtítulos: dinámicos, con fondo, podcast, streamer, entretenimiento, deportivo, educativo y minimalista. El generador ASS configura tipografía, escala base, borde, caja, posición, mayúsculas y colores por estilo; se conservan los dos estilos anteriores y sus datos existentes.

Desde el editor y los ajustes de cada canal se pueden elegir perfil, tamaño relativo (70–125 %), color propio de palabra activa y posición automática, superior o inferior. Estos ajustes se validan en la API y quedan guardados dentro de las opciones JSON del clip o del canal. Los perfiles de canal se aplican tanto a clips de análisis como al modo Humor. La posición automática sigue evitando zonas visualmente ocupadas; la posición fijada por el usuario se respeta.

Los perfiles editoriales de detección también seleccionan un estilo inicial coherente para podcasts, streams, deportes, entretenimiento y educación. Un estilo que el canal haya guardado tiene prioridad; el usuario aún puede cambiarlo antes del render.

### Verificación posterior a subtítulos

- `npm.cmd test`: 133 archivos y 1.046 pruebas correctas.
- `npm.cmd run typecheck`: correcto.
- `npm.cmd run lint`: correcto.
- Build de producción Webpack en `.next-webpack`: correcto; compilación, TypeScript y todas las rutas de Next generadas.
- `npm.cmd run test:e2e:render`: correcto; además de las verificaciones audiovisuales anteriores, FFmpeg/libass procesó los ocho perfiles y una combinación personalizada de escala, color y posición.

No se simulan fuentes de publicación, métricas de viralidad ni validación sobre videos reales. El editor de estilos permite guardar el perfil y sus ajustes como predeterminados de un canal, no crear múltiples nombres reutilizables de estilo.

## Perfiles de render y verificación final

El editor y los ajustes del canal permiten elegir **Automático**, **Rápido**, **Equilibrado** o **Máxima calidad**. Rápido usa CRF 20 y `super_fast`; Equilibrado conserva CRF 18 y el perfil de CPU de administración; Máxima calidad usa CRF 16. La interfaz describe el intercambio entre velocidad, detalle y tamaño sin ofrecer estimaciones de tiempo o tamaño que no se pueden conocer antes del render.

En Windows, el build de producción se ejecuta con Webpack, limita la generación estática a un worker y serializa la emisión de assets de producción para evitar errores intermitentes `EPERM` al crear directorios anidados. La salida Next dedicada es `.next-production`; `next start` lee la misma configuración. Las pruebas Playwright continúan aisladas en sus propias carpetas.

La verificación final de esta copia quedó así:

- `npm.cmd run build`: correcto, con compilación de producción, TypeScript, generación de páginas y todas las rutas API.
- `npm.cmd run typecheck` y `npm.cmd run lint`: correctos.
- `npm.cmd test`: **133 archivos y 1.048 pruebas correctas**.
- `npm.cmd run test:e2e:render`: correcto. FFmpeg validó 1080×1920, audio, color, sincronización de corte, ocho estilos de subtítulo, ajustes personalizados y salidas CRF 16/20.
- `npm.cmd start`: servidor listo desde `.next-production`; `/` y `/login` respondieron HTTP 200. Se cerró el proceso de prueba al terminar.
- La interfaz Playwright no se pudo verificar porque falta Chromium. La integración PostgreSQL sí pasó contra `_test`, pero no se recorrió el flujo de la aplicación con el worker y su base habitual. Tampoco había muestras audiovisuales autorizadas preparadas para evaluar los once escenarios reales.

Los intentos de restauración de `pg@8.23.1` se hicieron sin guardar cambios de dependencias; `package.json` y `package-lock.json` mantienen sus versiones fijadas.

### Integración PostgreSQL

- `npm.cmd run test:integration`: **13 archivos y 80 pruebas correctas** contra la base de pruebas aislada con sufijo `_test`.
- La primera ejecución reveló un dato obsoleto en la prueba del adelanto manual: esperaba que 0,5 s se rechazara aunque la regla y la API aceptan intervalos de 0,1 a 5 s. Corregí el caso de prueba a 0,09 s; la validación de producto no necesitaba cambiar.
- Tras esa corrección se repitieron las pruebas de integración, unitarias, TypeScript y ESLint: todas pasaron. La base real de la aplicación y el worker no se usaron para esta prueba.

### Edición automática por modo

Los valores automáticos ahora se resuelven según encuadre y uso en `src/lib/clips/render-defaults.ts`; solo rellenan opciones que el creador no haya definido:

- **Automático** espera el análisis visual antes de aplicar los valores del encuadre que eligió. Así una primera suposición de seguimiento al hablante no arrastra zooms ni aperturas de ese modo a un clip de acción, streamer o cuadro completo.
- **Escena movida** recibe cámara suave y evita los zooms automáticos por frase, manteniendo su revisión de continuidad.
- **Cámara exterior** persiste cámara suave, escena estable y sin división automática.
- **Música** y **Hook** conservan su composición y ritmo, sin zoom o apertura adelantada genéricos.
- **Humor** delega el timing al render dedicado del meme.
- **King League Italy** evita punch-ins de hablante y conserva pantalla dividida automática para jugada y reacción.
- **Película: resumen narrado / mejores escenas** conserva el orden y el ritmo de la modalidad, sin zoom por frase, apertura adelantada ni pantalla dividida.
- **Streamer de Kick: GTAVI** conserva la cámara/juego apilados sin punch-ins genéricos.

Se añadieron pruebas de política por modo y una prueba de integración que verifica que **Automático** espere a clasificar el encuadre antes de asignar efectos. La edición sigue generando un solo clip por candidato y respeta los ajustes ya guardados del creador.

### Build en Windows

El build usa Webpack, un worker de generación estática y `NEXT_WEBPACK_PARALLELISM=1`; conserva el worker de build de Next, sin instalar ni añadir plugins personalizados. En la sesión de trabajo, el sandbox de Windows devolvió `EPERM` durante la salida de Next; el build completo pasó al ejecutar el mismo comando con permisos locales ampliados.

### Verificación tras políticas de edición

- `npm.cmd test`: **133 archivos y 1.055 pruebas correctas**.
- `npm.cmd run test:integration`: **13 archivos y 80 pruebas correctas**.
- `npm.cmd run typecheck` y `npm.cmd run lint`: correctos.
- `npm.cmd run build`: build de producción completado con todas las rutas.
- `npm.cmd run test:e2e:render`: FFmpeg validó 1080×1920, audio, subtítulos, ajustes de color, sincronización y perfiles de calidad.

