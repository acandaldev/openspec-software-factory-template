---
description: "Convierte la traza de un cambio (o de los últimos 7 días con --semana) en propuestas de refinamiento para docs/harness.md, con aprobación humana. NO revisa código ni cambia reglas por su cuenta."
---

Convierte la traza de un cambio, o de los últimos 7 días con `--semana`, en **propuestas** de refinamiento. No implementa, no revisa código y no cambia reglas sin aprobación.

Argumentos: `$ARGUMENTS`

- `<cambio>`: traza del cambio completo. Es la cadencia normal, al cerrar el cambio.
- `--semana`: barrido opcional de mantenimiento de los últimos 7 días; no sustituye el cierre del cambio.
- Sin argumentos: retoma la tanda pendiente anotada en `MEMORY.md` § Pendiente.

## 1. Alcance

- La cadencia la fija `AGENTS.md` § Comandos; este comando no la redefine.
- Si es `--semana`, usa `git log --since="7 days ago"` y revisa `MEMORY.md` § Pendiente; si no hay traza, para.
- Sin argumentos, lee la línea `**Curación**` de `MEMORY.md` § Pendiente y trabaja con la evidencia de la tanda anterior; no rebarre la semana.
- Si es `<cambio>`, lee solo su `tasks.md` (líneas de tarea y `## Revisiones`), no el cambio entero: primero `openspec/changes/<cambio>/tasks.md`; si no existe, `openspec/changes/archive/*-<cambio>/tasks.md`. Si hay más de una coincidencia, para y lista las candidatas; el `tasks.md` archivado es de solo lectura. Usa el rango de commits del cambio; si está en un worktree, usa su ruta. Si el cambio ya tiene todas las tareas hechas y sus bloques están mergeados, antes de dejarlo listo para archivar retira cualquier carril mergeado abierto ejecutando desde la raíz `node scripts/worktree-deps.mjs close "<cambio>"` (idempotente; no toca ramas sin mergear).
- No leas código de producción salvo que la traza lo exija. El curador trabaja con evidencia, no con el diff completo.

## 2. Evidencia

Recoge, como máximo, lo que exista:

- filas de `## Revisiones` y sus `Review-Causa` (`brief`, `regla`, `test`, `alcance`);
- trailers `Brief-*` y `Review-*` del rango;
- paradas: permisos denegados, hallazgos fuera del plan, colisiones, CI rojo, umbral de contexto;
- tareas divididas, reabiertas o con más de una ronda;
- fallos de `docs-sync --check` o del gate de secretos;
- las últimas filas de `docs/harness.md` §2 para no duplicar.

## 3. Pregunta

Para cada señal, pregunta: **¿qué regla permitió que esto pasara?**

- **Incidente**: algo falló y se corrigió.
- **Propio**: una decisión de diseño que se quiere dejar registrada.
- **Ruido**: un ajuste de presupuesto, versión o preferencia. No entra.

## 4. Propuesta

Devuelve **hasta 3 filas por tanda**. Cada una con:

| Fecha | Origen | Hueco | Decisión | Dónde | Commit |
|---|---|---|---|---|---|
| `YYYY-MM-DD` | Incidente / Propio | Qué falló o qué faltó | La regla o el cambio mínimo | `AGENTS.md`, comando, script, config o `docs/` | `pendiente` |

Si no hay evidencia suficiente, di «no hay nada que curar», sincroniza los índices en la rama principal ejecutando `node scripts/docs-sync.mjs` (si hay cambio listo para archivar) y para. Si queda evidencia de §2 que no sea ruido y no entra en la tanda, no la descartes: propón otra tanda (§5).

## 5. Aprobación y aplicación

- Muestra las filas y pide aprobación explícita. No edites `AGENTS.md`, comandos, scripts ni permisos en este paso.
- Si el usuario aprueba una fila que cambia una regla, aplica el cambio mínimo en el fichero correspondiente y actualiza `Commit` con el hash real.
- Si la fila toca `AGENTS.md`, un agente o un comando, actualiza en la misma tanda cualquier espejo, índice o manifiesto que el proyecto mantenga (en este repo plantilla, `template.json` y el sitio publicado).
- Añade las filas aprobadas al final de `docs/harness.md` §2, sin reordenar las existentes.
- Ejecuta `node scripts/docs-sync.mjs` (en la rama principal regenera `docs/index.md` y `MEMORY.md` automáticamente) seguido de `node scripts/docs-sync.mjs --check`; si falla, corrige solo lo que haya introducido el curador.
- Haz commit de `docs(harness): registra <resumen>` con las filas; queda local salvo que el usuario pida empujar (o que el cambio se propague a un repo derivado/sitio).
- No edites `MEMORY.md` salvo la línea `**Curación**` de § Pendiente: escríbela al dejar filas pendientes y retírala al aplicarlas o rechazarlas.
- Al terminar una tanda con filas pendientes, anota en `MEMORY.md` § Pendiente la línea `- **Curación**: N filas pendientes (<resumen>); ejecuta /curar.`
- **Tandas**: cada tanda se aprueba, se aplica, se valida y se commitea antes de empezar la siguiente; nunca dos tandas sin aprobación entre medias. Si el usuario para a mitad, no apliques las filas restantes: lístalas en la salida como pendientes, con su evidencia y el motivo por el que no entraron.
- El commit de archivo solo registra filas ya aprobadas o el «no hay nada que curar»; el coordinador no sustituye a `/curar`.

## 6. Paradas

- No hay traza suficiente: para y dilo.
- La decisión propuesta debilita un test o un gate: recházala.
- La causa es un bug de producto, no del harness: deriva a triaje (`Ahora`, `Bloque`, `Después`, `Fuera`).
- La decisión cambia el alcance o el contrato: pide al usuario antes de tocar nada.
- El usuario no aprueba la tanda o para a mitad: no insistas; deja las filas restantes como pendientes con su evidencia.
- No existe `openspec/changes/<cambio>/tasks.md` ni `openspec/changes/archive/*-<cambio>/tasks.md`: para y dilo; usa `--semana` si lo que toca es el barrido.
- Sin argumentos y sin línea `**Curación**`: no hay nada pendiente; para.

## Salida

Un párrafo con: señales leídas, filas propuestas por tanda, filas rechazadas y por qué, filas pendientes si el usuario paró, y el fichero tocado. Sin rellenar con cambios que no tengan evidencia.

## Cierre

Ejecuta en una sola llamada `node scripts/docs-sync.mjs --cierre [<cambio>] --comando "curar <argumentos>" --estado-registro ejecutado [--autor "<nombre>"] [--nota "<filas aprobadas>"]` (omite `<cambio>` con `--semana` o sin argumento; usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin aplicar la tanda) y muestra `SIGUIENTE` y `MOTIVO` tal cual, sin ejecutar la recomendación.

<!-- cierre:siguiente -->
