---
description: "Revisa la coherencia de un cambio OpenSpec con el subagente openspec-reviewer. NO revisa código (eso es /revisar)."
---

Usa el subagente `openspec-reviewer` para revisar el cambio OpenSpec indicado.

Cambio: `$ARGUMENTS`

Si no se indica ningún cambio, usa el único cambio activo o pregunta cuál de los disponibles.

Pásale al subagente:
- La ruta del repositorio y el nombre exacto del cambio.
- La instrucción de leer `proposal.md`, `specs/**/spec.md`, `design.md` y `tasks.md`.
- Que construya la **matriz escenario → tarea** de todos los escenarios del cambio. Un escenario sin tarea ni cobertura delegada citada (cambio, tarea y dueño) es `CRITICAL` salvo `Fuera del MVP` con motivo y dueño; una cobertura delegada citada es `CUBIERTO (delegado)` y una tarea que solo cubre una parte del escenario es `WARNING`. El `SHALL`/`MUST` manda: si exige entregar, enviar o notificar y ningún escenario lo refleja, es `CRITICAL`, y una tarea que solo encola no lo cubre aunque el escenario solo diga «se encola».
- Que devuelva el informe con la línea `Agente: <Entorno>/<Modelo> | Coste: <$X.XXX o ~Nk tok> | Fecha: <YYYY-MM-DD HH:mm>`, veredicto, matriz escenario → tarea, hallazgos por severidad (CRITICAL/WARNING/SUGGESTION) con fichero y línea, y recomendación por hallazgo.

El subagente no edita artefactos ni código. Como coordinador, solo escribes la fila de traza del cierre; no cambias `proposal.md`, `specs/`, `design.md` ni `tasks.md` fuera de esa fila.

## Cierre

1. Escribe el veredicto en `openspec/changes/<cambio>/tasks.md`, en la sección `## Revisiones` (créala al final si no existe):
   `| artefactos | <APROBADO o CAMBIOS NECESARIOS · causa: ...> | <Agente> | <Coste> | <Fecha> |`
   Copia la línea `Agente: ...` del informe. Usa `APROBADO` si no hay hallazgos `CRITICAL`; si hay alguno, `CAMBIOS NECESARIOS · causa: <brief|regla|test|alcance>`. No edites nada más.
2. Registra el cierre en `openspec/changes/<cambio>/comandos.md`:
   `node scripts/docs-sync.mjs --registra <cambio> --comando "openspec-review <cambio>" --estado-registro ejecutado --origen <usuario|propuesto> --nota "<veredicto>"`
   Usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin veredicto.
3. Ejecuta `node scripts/docs-sync.mjs --siguiente`, registra su `SIGUIENTE` como `pendiente` con `--origen propuesto --nota "<MOTIVO>"` (si es `—`, no registres nada) y muestra la salida tal cual. No ejecutes el comando recomendado.

<!-- cierre:siguiente -->
