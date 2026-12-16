---
description: "Revisa la coherencia de un cambio OpenSpec con el subagente openspec-reviewer. NO revisa código (eso es /revisar)."
---

Usa el subagente `openspec-reviewer` para revisar el cambio OpenSpec indicado.

Cambio: `$ARGUMENTS`

Si no se indica ningún cambio, usa el único cambio activo; si hay varios, sigue `automation.ambiguity` (`"fail"` por defecto: lista y para sin preguntar; `"ask"`: pregunta una vez). No preguntes al usuario fuera de la lista cerrada (solo triaje de alcance/contrato en el paso 3 del cierre).

Es la **puerta de entrada** del cambio. No la repitas al cerrar si los artefactos no cambiaron: `--estado` ya exige `APROBADO` para recomendar el archivo. `/opsx-verify` es opcional y advisory; no forma parte de la secuencia estándar.

Pásale al subagente (los criterios detallados de auditoría viven en `.opencode/agents/openspec-reviewer.md`):
- La ruta del repositorio, el nombre exacto del cambio y la instrucción de ejecutar `--plan` y construir la **matriz escenario → tarea** completa con los contadores por severidad y la línea de trazabilidad `Agente: ... | Coste: ... | Fecha: ...`.

El subagente no edita artefactos ni código. Como coordinador, solo escribes las filas de traza del cierre (`## Revisiones` y `## Hallazgos`); no cambias `proposal.md`, `specs/`, `design.md` ni `tasks.md` fuera de ellas. Aplicar los hallazgos `Ahora`/`corregido` es un pase de artefactos aparte, con la aprobación del usuario si cambia alcance.

## Cierre

1. Escribe el veredicto en `openspec/changes/<cambio>/tasks.md`, en la sección `## Revisiones` (créala al final si no existe):
   `| artefactos | <APROBADO o CAMBIOS NECESARIOS · causa: ...> · <n> C · <n> W · <n> S | <Agente> | <Coste> | <Fecha> |`
   Copia la línea `Agente: ...` y la línea `Contadores: ...` del informe. Usa `APROBADO` solo si no hay hallazgos `CRITICAL` ni hallazgos `Ahora` pendientes; si hay alguno, `CAMBIOS NECESARIOS · causa: <brief|regla|test|alcance>`, y la causa describe el defecto, no la severidad. Las filas nuevas usan el alcance exacto `artefactos`; las filas `artefactos (delta)` existentes no cambian. No se recomienda implementar ni archivar con `Ahora` o correcciones pendientes de revisión: con `Ahora` (o tabla ilegible) `--estado` y `--decide` muestran `COMANDO: —`; con solo correcciones pendientes recomiendan `/openspec-review`.
   El contador automático de rondas no cambia: excluye `artefactos` exacto, así que el coordinador vigila a mano las paradas de revisión (tercera ronda o dos rondas seguidas con la misma causa) y continúa solo con decisión humana explícita. Con una re-revisión pendiente y el límite alcanzado en otro alcance (el contador automático), el motor muestra `—` en todas las vistas hasta esa decisión.
2. Copia la tabla de hallazgos del informe a `## Hallazgos` de `tasks.md` (créala antes de `## Revisiones` si no existe) con las columnas `| ID | Alcance | Severidad | Dónde | Disposición | Dueño | Ronda |`, en una fila por hallazgo. La `Disposición` la decides tú con § Triaje de `AGENTS.md`: `corregido (ronda N)`, `Ahora`, `Bloque N`, `Después` (con destino) o `Fuera` (con motivo). Una fila sin disposición deja el veredicto en `CAMBIOS NECESARIOS`: no se aprueba con hallazgos en el aire. Tras corregir un hallazgo `Ahora`, márcalo `corregido (pendiente de revisión)`; no se revisa antes de corregir los `Ahora`. En la re-revisión, añade una fila nueva a `## Revisiones` sin modificar las anteriores y pasa a `corregido (revisión aprobada)` solo las marcas que el informe acredite como resueltas, conservando la fila de cada hallazgo; los hallazgos nuevos o parciales mantienen su bloqueo.
3. Pregunta al usuario **en bloque y una sola vez por ronda**, con la tabla entera y la disposición propuesta, solo si el hallazgo cambia alcance (partir o crear tarea, o dividir/fusionar bloques), toca contrato (`AGENTS.md`, agente, comando, permisos, migración, API pública o significado de un requisito), la prioridad es ambigua o el arreglo obliga a rehacer trabajo ya escrito. El resto lo clasificas y firmas tú; no inventes prioridad ni convoques por una errata.
4. Cierra en una sola llamada con `node scripts/docs-sync.mjs --cierre <cambio> --comando "openspec-review <cambio>" --estado-registro ejecutado [--autor "<nombre>"] --nota "<veredicto>"` (usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin veredicto). Si el veredicto es `APROBADO` en la rama principal y `openspec/changes/<cambio>/` tiene cambios pendientes (sin tocar nada fuera de esa carpeta), commitea automáticamente solo `openspec/changes/<cambio>/` (`docs(openspec): aprueba <cambio>`) sin empujar ni preguntar; el push ocurre al abrir el carril con `/coordinar`. Muestra `SIGUIENTE` y `MOTIVO` tal cual, sin ejecutar la recomendación.

<!-- cierre:siguiente -->
