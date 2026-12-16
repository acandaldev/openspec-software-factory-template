---
description: "Coordina un bloque o una tarea de un cambio OpenSpec delegando en implementer y reviewer, abriendo el carril automáticamente (y cerrando el anterior si ya está mergeado). NO revisa artefactos."
---

Coordina el bloque o la tarea indicada de un cambio OpenSpec. Con un bloque, encadena sus tareas listas sin pedir confirmación entre ellas; con una tarea, ejecuta solo esa y para.

Argumentos: `$ARGUMENTS` (`<cambio> <bloque|tarea>`; ejemplos: `notas 1`, `notas 1.1`).

## Reglas de esta sesión (coordinador)

1. **No implementes ni revises aquí.** Delega siempre en `implementer` (con el brief de § Brief a implementer) y en `reviewer` (con el brief y gates de `/revisar`); esta sesión escribe el brief, verifica y encadena. No cargues `proposal.md`, `design.md`, `specs/**` ni `tasks.md` completo en la sesión principal ni uses `/opsx-apply` para implementar tareas: el cauce es este comando.
2. **El orden lo da el plan, no la memoria**: `node scripts/docs-sync.mjs --plan <cambio>` y, dentro del carril, `node scripts/docs-sync.mjs --decide` (devuelve en JSON el `state`, `action`, lote `tasks`, `reviewScope`, `level`, `model` y `prompt` exactos sin escribir nada). Si el argumento es una tarea suelta, usa `node scripts/docs-sync.mjs --decide --task <id>`: acota el lote a esa tarea o devuelve `task-blocked`, `task-done` o `verify-external` sin que el coordinador filtre la lista en prosa.
   - Si `--decide` devuelve `action: "verify-external"` (o la tarea pedida aparece con `externa: true` en `--plan`), PARA sin lanzar subagente y muestra «verificación externa pendiente (<id>): se verifica tras desplegar; no la ejecuta el implementer».
   - Si `--decide` devuelve `action: "stop"` por la puerta de artefactos (`state: "blocked"` con hallazgos «Ahora» pendientes o tabla ilegible, o parada por límite de rondas con re-revisión pendiente), PARA sin lanzar subagente y muestra el motivo; con `state: "artifacts-pending"` o `"artifacts-changes"` solo recomienda `/openspec-review`. No abras carril ni implementes hasta resolver y revisar los artefactos.
   - Si el argumento es un bloque, toma en orden las tareas con `bloque == <bloque>`, `estado: pendiente` y todas sus `deps` en `hecha`.
   - Si es una tarea (por ejemplo `1.1`), `--task 1.1` devuelve solo esa; no encadenes el resto del bloque.
   - Si el plan falla (ciclo, dependencia rota), PARA y muestra el error.
3. **Carril del bloque (automático y determinista)**:
   - Si el carril `paralelo/<cambio>-<bloque>` **no existe todavía**: mueve la sesión a la raíz del repositorio (si estaba en otro worktree), ejecuta `node scripts/worktree-deps.mjs open "<cambio>" "<bloque>"` (si la traza del cambio existe en local, valida antes de cualquier efecto la puerta de artefactos —sin hallazgos «Ahora», tabla legible, sin re-revisión pendiente y con revisión aprobada—; si no existe, decide la revalidación tras el pull; en ambos casos revalida tras actualizar la base; sincroniza `docs.mainBranch` con `--ff-only`, cierra automáticamente cualquier carril anterior ya mergeado, valida `--plan`, crea worktree/rama, enlaza `worktree.sharedDirs` con `--strict`, indexa con CodeGraph si está instalado y hace rollback si falla) y mueve la sesión al worktree (`session_move` a `paralelo/<cambio>-<bloque>`). Si el script falla, **PARA y muestra el error**; no crees ramas ni worktrees a mano.
   - Si el carril **ya existe**: comprueba que el worktree está limpio y al día con la rama principal (si no lo está, PARA y dilo) y trabaja ahí.
4. **Nivel de cada tarea**: aplica la columna «Ejecución» de `AGENTS.md` § Comandos («Modelo por nivel»). No mezcles niveles en un lote: el modelo lo fija el nivel más alto.
5. **Ejecución**:
   - **Bloque**: agrupa las tareas listas del mismo nivel hasta el tope de la columna «Ejecución» de `AGENTS.md`, pasa el rango en un solo brief con las claves `Brief-*` a `implementer` y deja que commitee una tarea = un commit. **No empujes por tarea ni por lote**: el push es del bloque y el CI de código se espera al abrir la PR (paso 7). Revisión: `[HARD]` tras cada tarea; NORMAL y `[FAST]` al cerrar el bloque, antes de la PR (excepción: el primer lote del carril se revisa antes de seguir); si el veredicto es `CAMBIOS NECESARIOS`, delta al implementer vivo (máx. 3 rondas, tope obligatorio).
   - **Tarea suelta**: una sola invocación, sin lote y sin encadenar el resto del bloque; al terminar, para y deja la revisión a `/revisar`. Si esa tarea completa la última pendiente del bloque, tras su revisión aplican las reglas de cierre de bloque del paso 7 (suite completa, `docs-sync --check`, push y PR).
   - El brief no endurece el protocolo: las mutaciones y pasadas verdes las fija `implementer.md` según el nivel; si hace falta más evidencia, sube el nivel de la tarea, no la cifra.
   - Si la tarea cumple dos o más criterios de `AGENTS.md` § Tamaño de una tarea, pártela antes de lanzarla.
   - Si la tarea incluye una verificación manual en un entorno desplegado (pre o producción), el brief pide solo los gates locales y deja la verificación externa como tarea aparte (`[ ]`, `(externa)`, `test: none`, dueño coordinador/usuario); el `implementer` no la marca.
   - **Control tras la ejecución**: si `implementer` devuelve bloqueo, fallo sin resolver, nueva dependencia o incoherencia del plan, detén la secuencia y muéstralo. Si agota pasos sin marcar `tasks.md`, **no marques a ciegas**: ejecuta los gates y, solo si pasan en verde, marca la tarea indicando que el cierre lo hizo el coordinador. Si tu entorno expone el coste exacto y difiere del anotado en `tasks.md`, actualiza `Coste:`. Si la tarea crea o edita `docs/`, recuerda que lleva frontmatter `type:` (y `stale_after` si envejece).

## Brief a implementer

Pasa siempre estas claves exactas (el implementer las copia literales como trailers en el commit):

- `Brief-Cambio`: `<cambio>` · **Worktree**: `paralelo/<cambio>-<bloque>` (ruta absoluta); trabaja y commitea ahí, nunca en el árbol principal.
- `Brief-Tareas`: `<id>` o la lista del lote · `Brief-Nivel`: `[FAST]` | `NORMAL` | `[HARD]` (si es `[HARD]`, exige verificar atomicidad transaccional, concurrencia, idempotencia y casos borde).
- `Brief-Test`: capa de verificación fijada en `tasks.md` (`unit`, `integration`, `e2e`, `none` o combinación con `+`), si la tarea la declara.
- `Brief-Modelo`: el modelo explícito de la tabla de `AGENTS.md` · **Entorno y Modelo (traza)**: `<Entorno> / <Modelo (variante)>`, con la variante obligatoria.
- `Brief-Aceptacion`: criterio de aceptación en una línea, observable y verificable.
- `Brief-Ficheros`: las rutas que el alcance debe tocar, y solo esas. Si toca un contrato, incluye también los tests y fixtures que construyen el tipo afectado.
- **Salidas del motor**: si la tarea documenta `/estado`, `--decide`, `--cierre` u otra salida del motor, incluye en el brief el stdout literal de una ejecución real (y el JSON si aplica); el documento es/en se contrasta con ese literal, no se describe de memoria.
- `Brief-Ronda`: solo en un delta de revisión.

## Paradas y cierre de bloque
6. **Paradas**: informa con una línea de motivo y termina el bucle. **No preguntes al usuario fuera de la lista cerrada**: solo en puertas en `"ask"` de `automation` (`openPr`, `merge`), triaje de hallazgos que cambien alcance/contrato, bloqueos reales de esta lista o edición de contratos (`AGENTS.md`, `.opencode/**`, `harness.config.json`).
   - Tarea `[HARD]` recién revisada **solo si `automation.pauseAfterHard` es `true`** (por defecto); con `false`, continúa automáticamente con la siguiente tarea del bloque tras `APROBADO`.
   - Tercera ronda de `CAMBIOS NECESARIOS` o **dos rondas seguidas con la misma `Review-Causa`** en el mismo alcance (tope obligatorio de `revisar`: no se lanza otra sin autorización del usuario).
   - `permission.rejected` o permiso que necesita al usuario. Si el brief toca contratos protegidos y la autorización ya consta en los artefactos o en el brief, no pares por eso: habilita en el carril una excepción temporal limitada a los recursos del brief (en `opencode.jsonc` y, si aplica, en el agente), sin commitearla; restáurala al cerrar la tarea y comprueba `git status`. Si falta la autorización, pregunta una vez. El `implementer` no sortea permisos por shell.
   - Hallazgo que no está en el plan (triaje: `Ahora`, `Bloque`, `Después`, `Fuera`).
   - Fichero o `> Dominios:` en colisión con otro carril (detectado por `worktree-deps open` según `automation.domainCollision`).
   - CI en rojo que el reintento no arregla.
   - Fin del bloque o de la tarea suelta.
   - Umbral de contexto: checkpoint en `MEMORY.md` al 75–80 %, parar al 85–87 %.
7. **Al cerrar el bloque**: revisión pendiente del bloque para NORMAL/`[FAST]`, suite completa, `node scripts/docs-sync.mjs --check` en el carril (valida sin escribir `docs/index.md` ni `MEMORY.md`), push, y según `automation.openPr`: si es `"auto"`, abre la PR y espera su CI sin preguntar; si es `"ask"`, pregunta si abrir la PR y, si se abre, espera su CI. No hace falta sincronizar índices tras cada bloque: `docs/index.md` y `MEMORY.md` se sincronizan automáticamente en `{{mainBranch}}` al cerrar/archivar el cambio (`/curar` y `/opsx-archive`). **No lances deploy por bloque**: los merges no despliegan. Antes de mergear, comprueba los workflows que se disparan en push a la rama principal (deploy, publish o Pages) y pide autorización específica si publican; un merge sin deploy de app puede publicar documentación. Al cerrar el carril, si el proyecto define despliegue y el usuario lo pide, lánzalo y espera; el cierre seguro tras merge (D6) no despliega. No edites `MEMORY.md` a mano; las cifras las ajusta `docs-sync` en `{{mainBranch}}`. **Tras mergear**, refresca las referencias (`git fetch origin`, desde cualquier árbol) y avanza la principal **en su propio árbol**, no en el carril: `git -C <raíz principal> merge --ff-only origin/{{mainBranch}}`, solo si se cumplen las condiciones de D6 §3 (rama configurada, limpia y sin commits locales que impidan el avance). El motor lee el checkout de `{{mainBranch}}`; una principal desfasada produce recomendaciones falsas (`stale-main`). Si el `ff-only` falla, aplica la checklist C01–C02 de D6 §2 (integración confirmada vs traslado pendiente) y no propongas el siguiente paso. **Verificación externa**: en cuanto se despliegue y compruebe, el coordinador marca `[x]` la tarea `(externa)` en el `tasks.md` del cambio y escribe la evidencia en su `Resultado` (commit publicado, run y resultado de la comprobación) antes de proponer el cierre del cambio; no lo dejes para después ni esperes a que lo marque el `implementer`.
8. **Curación**: `/curar <cambio>` se ejecuta al cerrar el cambio, no al cerrar cada bloque.
9. **Salida**: una línea por tarea (id, nivel, modelo, resultado, coste) y, al final, qué tareas quedan pendientes del bloque o de la tarea y por qué se paró.

## Cierre seguro tras merge (D6)

Tras un merge autorizado y antes de cerrar la sesión:

1. Confirma la integración del tip pertinente y el estado local completo, incluidos los archivos no versionados. Si queda trabajo, informa por separado de la integración confirmada y del traslado pendiente; no lo descartes.
2. Checklist C01–C02: worktree limpio, sucio y con untracked; principal divergente o no segura; fallo de `pull --ff-only`; fallo de traslado.
3. Solo sincroniza la principal con avance rápido (`pull --ff-only`) si está en la rama configurada (`{{mainBranch}}`/`docs.mainBranch`), limpia para sincronizar y sin commits locales que impidan una actualización segura. No empujes commits ni resuelvas divergencias automáticamente.
4. Traslada la sesión al árbol principal con la herramienta del harness (`session_move`) y consulta `/estado` desde la ubicación final. Si el traslado falla, no anuncies que ocurrió.
5. No reubiques ni redirijas `--cierre` ni escribas la traza de un carril en el árbol equivocado. Si el registro final deja cambios locales, informa y no des por seguro el traslado; las correcciones ad hoc mantienen su revisión con trailers.
6. No retires worktrees ni ramas automáticamente ni lances despliegues; conserva cambios, untracked y traza.

## Cierre

Ejecuta en una sola llamada `node scripts/docs-sync.mjs --cierre <cambio> --comando "coordinar <argumentos>" --estado-registro ejecutado [--autor "<nombre>"] [--nota "<resultado en una línea>"]` (usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin completar) y muestra al final `SIGUIENTE` y `MOTIVO` tal cual, sin ejecutar la recomendación. `--cierre` actualiza la fila `pendiente` si existía, registra el siguiente propuesto y respeta `git config user.name` si se omite `--autor`. En un carril de bloque (`paralelo/<cambio>-<bloque>`), commitea `openspec/changes/<cambio>/comandos.md` en la rama y empújalo antes de dar por cerrada la PR, para que la traza entre en el merge y el worktree quede limpio para `worktree-deps close`.

<!-- cierre:siguiente -->
