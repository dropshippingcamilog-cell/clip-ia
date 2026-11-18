# Reglas de contexto (obligatorias)

Este proyecto tiene carpetas enormes que llenan el contexto de Claude y rompen la compactación. Respeta esto siempre:

- NUNCA listar, buscar ni leer dentro de: `var/` (26 GB de videos y medios), `.next*/`, `test-results/`, `drizzle/meta/`.
- `node_modules/` tampoco: la única excepción es `node_modules/next/dist/docs/` (lo pide `AGENTS.md`), y solo los archivos concretos que hagan falta.
- Archivos de más de ~300 líneas: leer por partes con `offset`/`limit`, o usar Grep con contexto acotado. No leer `package-lock.json` ni `tsconfig.tsbuildinfo`.
- Imágenes: máximo 1-2 por turno, reducidas a ~1000 px de ancho. No leer hojas de fotogramas (sheets) grandes.
- Análisis de video o imágenes: hacerlo en un subagente y devolver solo el resumen.
- Salidas largas de comandos: redirigir a un archivo (en el scratchpad) y leer solo el final (`tail`).
- Una sesión por tarea. Al terminar, escribir `HANDOFF.md` con lo hecho y lo pendiente.
- Compactar manualmente con `/compact` hacia el 50 % de contexto, sin esperar al límite.
