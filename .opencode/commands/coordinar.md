---
description: "Coordina un bloque o tarea OpenSpec o una marcha rápida --fix delegando en implementer y reviewer. NO revisa artefactos."
---

Coordina el trabajo delegando siempre en `implementer` y `reviewer`. Tiene dos entradas:

- **Cambio OpenSpec:** `<cambio> <bloque|tarea>` (ejemplos: `notas 1`, `notas 1.1`). Con un bloque encadena sus tareas listas; con una tarea ejecuta solo esa y para.
- **Marcha rápida:** `--fix <tema> "<descripción>"`, solo para arreglos o bugs de ≤2 ficheros de producción sin cambio de esquema, migración ni contrato público. Usa la rama `fix/<tema>` y el worktree `paralelo/fix-<tema>`.

Argumentos: `$ARGUMENTS`.

## Reglas de esta sesión (coordinador)

1. **No implementes ni revises aquí.** Delega siempre en `implementer` (con el brief de § Brief a implementer) y en `reviewer` (con el brief y gates de `/revisar`). No cargues `proposal.md`, `design.md`, `specs/**` ni `tasks.md` completo en la sesión principal ni uses `/opsx-apply` para implementar tareas.
2. **La decisión es determinista; no la recalcules en prosa.** Usa `node scripts/docs-sync.mjs --decide` en el carril, `--decide --task <id>` para una tarea suelta y `--decide --fix` en `fix/<tema>`. El JSON devuelve `state`, `action`, `tasks`, `reviewScope`, `level`, `model`, `prompt` y `command`; ejecuta la `action` según esta tabla y no filtres lotes, dependencias ni niveles por tu cuenta:

| `action` de `--decide` | Qué ejecuta el coordinador |
|---|---|
| `open-lane` | Abre el carril del bloque con `node scripts/worktree-deps.mjs open "<cambio>" "<bloque>"` y mueve la sesión al worktree; en marcha rápida, `node scripts/worktree-deps.mjs open --fix <tema>`. |
| `implement` | Lanza `implementer` con el brief y el `model`/`tasks`/`testLayers` devueltos. Nunca implementes aquí. |
| `review` | Lanza `reviewer` mediante `/revisar` con el `reviewScope` y el `model` devueltos. |
| `verify-external` | Para y muestra «verificación externa pendiente (<id>): se verifica tras desplegar; no la ejecuta el implementer». |
| `close-block` | Prepara la PR tras push y CI verde; si `prompt` es `confirm-open-pr`, pregunta antes según `automation.openPr`. |
| `merge` | Mergea la PR con merge commit; si `prompt` es `confirm-merge`, pregunta antes según `automation.merge`. |
| `cleanup-lane` | Cierra el carril con `node scripts/worktree-deps.mjs close ...`; en marcha rápida, `close --fix <tema>`. |
| `wait-ci` | Espera el run de CI con el comando bloqueante del proyecto (prohibido `sleep` o sondeos). |
| `review-artifacts` | Para y muestra el motivo; recomienda `/openspec-review <cambio>` y no abras carril ni implementes. |
| `curate` | Recomienda o ejecuta la tanda de curación pendiente según `/curar`. |
| `curate-and-archive` | Propone `/curar <cambio>` y `/opsx-archive <cambio>` cuando el cambio está completo. |
| `ask` | Pregunta una sola vez con las opciones/candidatos devueltos y para hasta la respuesta. |
| `stop` | Para sin lanzar subagentes ni tocar el árbol; muestra `reason` y el `state`. |
| `noop` | No hay acción: muestra el estado o motivo y termina el turno. |

   - Si el plan falla (ciclo, dependencia rota), PARA y muestra el error.
   - En la puerta de artefactos, con `state: "blocked"` o `state: "artifacts-changes"` no abras carril ni implementes.
3. **Carril automático.** Si falta el carril del bloque, usa `node scripts/worktree-deps.mjs open "<cambio>" "<bloque>"` y mueve la sesión a `paralelo/<cambio>-<bloque>`; si falla, PARA y muestra el error sin crear ramas ni worktrees a mano. Si el carril ya existe, comprueba que está limpio y al día con la rama principal antes de trabajar. En marcha rápida abre con `node scripts/worktree-deps.mjs open --fix <tema>` y trabaja en `paralelo/fix-<tema>`.
4. **Nivel y modelo.** Aplica la tabla «Modelo por nivel» de `AGENTS.md`; el `level` y `model` exactos vienen en `--decide`. No mezcles niveles en un lote. En marcha rápida el nivel es `NORMAL`.
5. **Ejecución.**
   - **Bloque:** `implementer` commitea una tarea = un commit con sus trailers. **No empujes por tarea ni por lote**: el push es del bloque; espera el CI al abrir la PR. `[HARD]` se revisa tras cada tarea; NORMAL y `[FAST]` al cerrar el bloque, salvo el primer lote del carril, que se revisa antes de seguir. Si el veredicto es `CAMBIOS NECESARIOS`, pasa el delta al `implementer` vivo (máx. 3 rondas o 2 causas iguales).
   - **Tarea suelta:** una sola invocación, sin lote y sin encadenar el resto del bloque; al terminar, para y deja la revisión a `/revisar`.
   - **Marcha rápida:** implementa con `implementer`, revisa con `/revisar fix/<tema>`, registra la revisión en el commit `chore: registra revisión <tema>` con trailers `Review-*` y sigue el `--decide --fix` hasta PR/merge y `close --fix`. Si el arreglo crece (>2 ficheros o toca contrato/esquema/migración), para y propón un cambio OpenSpec.
   - Si la tarea incluye una verificación manual en un entorno desplegado, el brief pide solo los gates locales y deja la verificación externa como tarea `[ ]` `(externa)` `(test: none)`; el `implementer` no la marca.
   - **Control tras la ejecución:** si `implementer` devuelve bloqueo, fallo sin resolver, nueva dependencia o incoherencia del plan, detén la secuencia y muéstralo. Si agota pasos sin marcar `tasks.md`, no marques a ciegas: ejecuta los gates y, solo si pasan, marca la tarea indicando que el cierre lo hizo el coordinador. Si la tarea crea o edita `docs/`, recuerda el frontmatter `type:`.

## Brief a implementer

Pasa siempre estas claves exactas (el implementer las copia literales como trailers en el commit):

- `Brief-Cambio`: `<cambio>` (o `fix/<tema>`) · **Worktree**: ruta absoluta del worktree; trabaja y commitea ahí, nunca en el árbol principal.
- `Brief-Tareas`: `<id>` o la lista del lote (o `fix`) · `Brief-Nivel`: `[FAST]` | `NORMAL` | `[HARD]` (si es `[HARD]`, exige verificar atomicidad transaccional, concurrencia, idempotencia y casos borde).
- `Brief-Test`: capa de verificación fijada en `tasks.md` (`unit`, `integration`, `e2e`, `none` o combinación con `+`), si la tarea la declara.
- `Brief-Modelo`: el modelo explícito de `--decide` · **Entorno y Modelo (traza)**: `<Entorno> / <Modelo (variante)>`, con la variante obligatoria.
- `Brief-Aceptacion`: criterio de aceptación en una línea, observable y verificable.
- `Brief-Ficheros`: las rutas que el alcance debe tocar, y solo esas. Si toca un contrato, incluye también los tests y fixtures que construyen el tipo afectado.
- **Salidas del motor**: si la tarea documenta `/estado`, `--decide`, `--cierre` u otra salida del motor, incluye en el brief el stdout literal de una ejecución real (y el JSON si aplica); el documento se contrasta con ese literal, no se describe de memoria.
- `Brief-Ronda`: solo en un delta de revisión.

## Paradas y cierre de bloque
6. **Paradas**: informa con una línea de motivo y termina el bucle. **No preguntes fuera de la lista cerrada**: solo en puertas `"ask"` de `automation` (`openPr`, `merge`), triaje de hallazgos que cambien alcance/contrato, bloqueos reales o edición de contratos (`AGENTS.md`, `.opencode/**`, `harness.config.json`).
   - Tarea `[HARD]` recién revisada **solo si `automation.pauseAfterHard` es `true`** (por defecto); con `false`, continúa con la siguiente tarea tras `APROBADO`.
   - Tercera ronda de `CAMBIOS NECESARIOS` o **dos rondas seguidas con la misma `Review-Causa`** en el mismo alcance (tope obligatorio: no se lanza otra sin autorización del usuario).
   - `permission.rejected` o permiso que necesita al usuario. Si el brief toca contratos protegidos y la autorización ya consta, habilita en el carril una excepción temporal limitada a los recursos del brief (en `opencode.jsonc` y, si aplica, en el agente), sin commitearla; restáurala al cerrar la tarea y comprueba `git status`. Si falta autorización, pregunta una vez. El `implementer` no sortea permisos por shell.
   - Hallazgo fuera del plan (triaje: `Ahora`, `Bloque`, `Después`, `Fuera`).
   - Fichero o `> Dominios:` en colisión con otro carril según `automation.domainCollision`.
   - CI en rojo que el reintento no arregla.
   - Fin del bloque, de la tarea suelta o de la marcha rápida.
   - Umbral de contexto: checkpoint en `MEMORY.md` al 75–80 %, parar al 85–87 %.
7. **Cierre del bloque OpenSpec**: revisión pendiente de NORMAL/`[FAST]`, suite completa, `node scripts/docs-sync.mjs --check` en el carril, push y PR según `automation.openPr` (si `"auto"`, ábrela sin preguntar; si `"ask"`, pregunta). No sincronices índices tras cada bloque: `docs/index.md` y `MEMORY.md` se sincronizan en `{{mainBranch}}` al cerrar/archivar (`/curar`, `/opsx-archive`). **No lances deploy por bloque**: los merges no despliegan; antes de mergear revisa qué workflows dispara el push a la rama principal y pide autorización si publican. Si el proyecto tiene `docs.commandLog: true` (o el cambio ya tiene `comandos.md`), commitea esa traza en la rama antes de cerrar la PR; si no, no es obligatoria. No edites `MEMORY.md` a mano. **Verificación externa**: al desplegar y comprobar, marca `[x]` la tarea `(externa)` en `tasks.md` con la evidencia en su `Resultado` antes de proponer el cierre del cambio.
8. **Curación**: `/curar <cambio>` se ejecuta al cerrar el cambio, no al cerrar cada bloque.
9. **Salida**: una línea por tarea (id, nivel, modelo, resultado, coste) o por iteración de fix, y al final qué queda pendiente y por qué se paró.

## Cierre tras merge

Tras un merge autorizado, antes de cerrar la sesión:

1. Comprueba la integración real del trabajo y el estado local completo, incluidos ficheros sin versionar. Si queda trabajo pendiente, dilo por separado y no lo descartes.
2. Refresca las referencias (`git fetch origin`) desde cualquier árbol y avanza la principal **en su propio árbol** con `git -C <raíz principal> merge --ff-only origin/{{mainBranch}}` solo si está en la rama configurada, limpia y sin commits locales que lo impidan. No empujes ni resuelvas divergencias automáticamente; si el avance falla, explica qué está integrado, qué traslado queda pendiente y para.
3. Traslada la sesión al árbol principal con la herramienta del harness (`session_move`) y consulta `/estado` desde la ubicación final. Si el traslado falla, no anuncies que ocurrió.
4. No retires worktrees ni ramas automáticamente ni lances despliegues; para cerrar un carril usa `worktree-deps close` (o `close --fix <tema>`). Conserva cambios, untracked y traza.

## Cierre

Ejecuta en una sola llamada `node scripts/docs-sync.mjs --cierre <cambio> --comando "coordinar <argumentos>" --estado-registro ejecutado [--autor "<nombre>"] [--nota "<resultado en una línea>"]` (omite `<cambio>` en `--fix`; usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin completar) y muestra al final `SIGUIENTE` y `MOTIVO` tal cual, sin ejecutar la recomendación. `--cierre` actualiza la fila `pendiente` si existía y registra el siguiente propuesto cuando el proyecto usa `comandos.md` (`docs.commandLog` o fichero ya existente); respeta `git config user.name` si se omite `--autor`.

<!-- cierre:siguiente -->
