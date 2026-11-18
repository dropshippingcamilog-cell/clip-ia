# Mejoras

## Hechas (octubre 2026)

### Clips más virales
1. **La IA "escucha" el audio.** Al buscar clips se mide el volumen del video cada medio segundo y los picos (risas, gritos, aplausos, discusiones) se le pasan a la IA con sus tiempos. Se ignoran los primeros y últimos 15 s (música de entrada y salida). `src/lib/video/audio-energy.ts`
2. **Adelanto del mejor momento.** La IA propone la frase más fuerte de cada clip (1,5–4 s) y el clip empieza con ella antes de arrancar desde el principio. Se puede desactivar en el editor ("Inicio"). `teaserWithin` en `src/lib/clips/select.ts`
3. **Pausas y muletillas recortadas.** Las pausas de más de 0,8 s se dejan en 0,35 s y se quitan "eh", "em", "mmm", "uh", "um". El final del clip no se toca. Solo con tiempos de palabra precisos. Editor: "Pausas". `src/lib/clips/tighten.ts`
4. **Palabras clave en los subtítulos.** Números, cifras, palabras en mayúsculas y las palabras del título y el gancho salen en otro color y un 15 % más grandes, como mucho una por frase. `src/lib/clips/caption-emphasis.ts`
5. **Aprender de los resultados.** En cada clip renderizado: "¿Cómo le fue al publicarlo?" (Funcionó / Normal / No funcionó, y vistas). Las búsquedas siguientes reciben hasta 6 clips que funcionaron y 4 que no.
6. **Variantes.** La IA propone dos títulos alternativos por clip; en el editor se eligen con un clic. Las miniaturas ya tenían "Otra miniatura".
7. **Duración según la plataforma.** Nuevas opciones de duración: TikTok (20–45 s), Instagram Reels (15–40 s) y YouTube Shorts (20–58 s), cada una con indicaciones de ritmo para la IA.

### Modos de encuadre
1. **Formato de streamer en Kick.** Si el directo tiene la cámara del streamer en un recuadro sobre el juego, el clip pone la cámara arriba (40 %), ajustada a los bordes del recuadro, y el juego abajo, con los subtítulos en la unión. Sin recuadro (directos sin juego) sigue al streamer como antes. `src/lib/video/tracking/streamer-layout.ts`
2. **Paneos sin tirones.** La cámara se mueve con un resorte suave: con alguien caminando a velocidad constante pasó de oscilar entre 44 y 380 px/s a ir entre 248 y 256 px/s.
3. **Cámara tranquila.** No se mueve mientras la cara se desplace menos del 10 % del encuadre.
4. **Recorte fijo por toma.** Una posición fija por cada toma de cámara, con salto justo en el corte.
5. **60 fps en acción y juegos** cuando el original los tiene (modos "Seguir movimiento" y Kick).
6. **Acercamientos automáticos.** Corte de zoom (1,15×) al empezar algunas frases, alternando plano normal y cerrado. Editor: "Acercamientos". `src/lib/video/zoom.ts`
7. **Caras pequeñas en planos abiertos.** Además de la imagen completa se analizan dos mitades de una copia más nítida. En los videos locales encontró un 10 % más de caras. `src/lib/video/tracking/wide-shot-faces.ts`

## Pendientes / ideas
- Emojis en los subtítulos: el motor de subtítulos de FFmpeg (libass) no dibuja emojis en color; haría falta superponerlos como imágenes.
- Comando para revisar y limpiar videos guardados que ya no pertenecen a ningún proyecto (hay unos 7,8 GB entre las copias de Documents y Pictures).
