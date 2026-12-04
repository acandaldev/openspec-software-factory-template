---
description: "Revisa la coherencia de un cambio OpenSpec con el subagente openspec-reviewer. NO revisa código (eso es /revisar)."
---

Usa el subagente `openspec-reviewer` para revisar el cambio OpenSpec indicado.

Cambio: `$ARGUMENTS`

Si no se indica ningún cambio, usa el único cambio activo o pregunta cuál de los disponibles.

Es la **puerta de entrada** del cambio. No la repitas al cerrar si los artefactos no cambiaron: `--estado` ya exige `APROBADO` para recomendar el archivo. `/opsx-verify` es opcional y advisory; no forma parte de la secuencia estándar.

Pásale al subagente:
- La ruta del repositorio y el nombre exacto del cambio.
- La instrucción de leer `proposal.md`, `specs/**/spec.md`, `design.md` y `tasks.md`, y ejecutar `node scripts/docs-sync.mjs --plan <cambio>` para auditar también la coherencia, tamaño, dependencias de los bloques (`> Entrega: … · Dominios: …`, rama principal desplegable por bloque, sin dependencias invertidas ni exceso de tareas sin justificar) y que la capa `(test: unit|integration|e2e|none)` de cada tarea encaje con el riesgo del escenario.
- Que construya la **matriz escenario → tarea** de todos los escenarios del cambio. Un escenario sin tarea ni cobertura delegada citada (cambio, tarea y dueño) es `CRITICAL` salvo `Fuera del MVP` con motivo y dueño; una cobertura delegada citada es `CUBIERTO (delegado)` y una tarea que solo cubre una parte del escenario es `WARNING`. El `SHALL`/`MUST` manda: si exige entregar, enviar o notificar y ningún escenario lo refleja, es `CRITICAL`, y una tarea que solo encola no lo cubre aunque el escenario solo diga «se encola».
- Que devuelva el informe con la línea `Agente: <Entorno>/<Modelo> | Coste: <$X.XXX o ~Nk tok> | Fecha: <YYYY-MM-DD HH:mm>`, veredicto, matriz escenario → tarea, hallazgos por severidad (CRITICAL/WARNING/SUGGESTION) con fichero y línea, y recomendación por hallazgo.

El subagente no edita artefactos ni código. Como coordinador, solo escribes las filas de traza del cierre (`## Revisiones` y `## Hallazgos`); no cambias `proposal.md`, `specs/`, `design.md` ni `tasks.md` fuera de ellas. Aplicar los hallazgos `Ahora`/`corregido` es un pase de artefactos aparte, con la aprobación del usuario si cambia alcance.

## Cierre

1. Escribe el veredicto en `openspec/changes/<cambio>/tasks.md`, en la sección `## Revisiones` (créala al final si no existe):
   `| artefactos | <APROBADO o CAMBIOS NECESARIOS · causa: ...> · <n> C · <n> W · <n> S | <Agente> | <Coste> | <Fecha> |`
   Copia la línea `Agente: ...` y la línea `Contadores: ...` del informe. Usa `APROBADO` si no hay hallazgos `CRITICAL`; si hay alguno, `CAMBIOS NECESARIOS · causa: <brief|regla|test|alcance>`.
2. Copia la tabla de hallazgos del informe a `## Hallazgos` de `tasks.md` (créala antes de `## Revisiones` si no existe) con las columnas `| ID | Alcance | Severidad | Dónde | Disposición | Dueño | Ronda |`, en una fila por hallazgo. La `Disposición` la decides tú con § Triaje de `AGENTS.md`: `corregido (ronda N)`, `Ahora`, `Bloque N`, `Después` (con destino) o `Fuera` (con motivo). Una fila sin disposición deja el veredicto en `CAMBIOS NECESARIOS`: no se aprueba con hallazgos en el aire.
3. Pregunta al usuario **en bloque y una sola vez por ronda**, con la tabla entera y la disposición propuesta, solo si el hallazgo cambia alcance (partir o crear tarea, o dividir/fusionar bloques), toca contrato (`AGENTS.md`, agente, comando, permisos, migración, API pública o significado de un requisito), la prioridad es ambigua o el arreglo obliga a rehacer trabajo ya escrito. El resto lo clasificas y firmas tú; no inventes prioridad ni convoques por una errata.
4. Registra el cierre en `openspec/changes/<cambio>/comandos.md`:
   `node scripts/docs-sync.mjs --registra <cambio> --comando "openspec-review <cambio>" --estado-registro ejecutado --origen <usuario|propuesto> [--autor "<nombre>"] --nota "<veredicto>"`
   Usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin veredicto.
5. Ejecuta `node scripts/docs-sync.mjs --siguiente`, registra su `SIGUIENTE` como `pendiente` con `--origen propuesto --nota "<MOTIVO>"` (si es `—`, no registres nada) y muestra la salida tal cual. No ejecutes el comando recomendado.

<!-- cierre:siguiente -->
