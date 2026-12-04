---
description: "Coordina un bloque o una tarea de un cambio OpenSpec delegando en implementer y reviewer, abriendo el carril automáticamente (y cerrando el anterior si ya está mergeado). NO revisa artefactos."
---

Coordina el bloque o la tarea indicada de un cambio OpenSpec. Con un bloque, encadena sus tareas listas sin pedir confirmación entre ellas; con una tarea, ejecuta solo esa y para.

Argumentos: `$ARGUMENTS` (`<cambio> <bloque|tarea>`; ejemplos: `notas 1`, `notas 1.1`).

## Reglas de esta sesión (coordinador)

1. **No implementes ni revises aquí.** Delega siempre en `implementer` (con el brief de § Brief a implementer) y en `reviewer` (con el brief y gates de `/revisar`); esta sesión escribe el brief, verifica y encadena. No cargues `proposal.md`, `design.md`, `specs/**` ni `tasks.md` completo en la sesión principal ni uses `/opsx-apply` para implementar tareas: el cauce es este comando.
2. **El orden lo da el plan, no la memoria**: `node scripts/docs-sync.mjs --plan <cambio>`.
   - Si el argumento es un bloque, toma en orden las tareas con `bloque == <bloque>`, `estado: pendiente` y todas sus `deps` en `hecha`.
   - Si es una tarea (por ejemplo `1.1`), toma solo esa; no encadenes el resto del bloque.
   - Si el plan falla (ciclo, dependencia rota), PARA y muestra el error.
3. **Carril del bloque (automático y determinista)**:
   - Si el carril `paralelo/<cambio>-<bloque>` **no existe todavía**: mueve la sesión a la raíz del repositorio (si estaba en otro worktree), ejecuta `node scripts/worktree-deps.mjs open "<cambio>" "<bloque>"` (sincroniza `docs.mainBranch` con `--ff-only`, cierra automáticamente cualquier carril anterior ya mergeado, valida `APROBADO` y `--plan`, crea worktree/rama, enlaza `worktree.sharedDirs` con `--strict`, indexa con CodeGraph si está instalado y hace rollback si falla) y mueve la sesión al worktree (`session_move` a `paralelo/<cambio>-<bloque>`). Si el script falla, **PARA y muestra el error**; no crees ramas ni worktrees a mano.
   - Si el carril **ya existe**: comprueba que el worktree está limpio y al día con la rama principal (si no lo está, PARA y dilo) y trabaja ahí.
4. **Nivel de cada tarea**: aplica la columna «Ejecución» de `AGENTS.md` § Comandos («Modelo por nivel»). No mezcles niveles en un lote: el modelo lo fija el nivel más alto.
5. **Ejecución**:
   - **Bloque**: agrupa las tareas listas del mismo nivel hasta el tope de la columna «Ejecución» de `AGENTS.md`, pasa el rango en un solo brief con las claves `Brief-*` a `implementer` y deja que commitee una tarea = un commit. **No empujes por tarea ni por lote**: el push es del bloque y el CI de código se espera al abrir la PR (paso 7). Revisión: `[HARD]` tras cada tarea; NORMAL y `[FAST]` al cerrar el bloque, antes de la PR (excepción: el primer lote del carril se revisa antes de seguir); si el veredicto es `CAMBIOS NECESARIOS`, delta al implementer vivo (máx. 3 rondas, tope obligatorio).
   - **Tarea suelta**: una sola invocación, sin lote y sin encadenar el resto del bloque; al terminar, para y deja la revisión a `/revisar`. Si esa tarea completa la última pendiente del bloque, tras su revisión aplican las reglas de cierre de bloque del paso 7 (suite completa, `docs-sync --check`, push y PR).
   - El brief no endurece el protocolo: las mutaciones y pasadas verdes las fija `implementer.md` según el nivel; si hace falta más evidencia, sube el nivel de la tarea, no la cifra.
   - Si la tarea cumple dos o más criterios de `AGENTS.md` § Tamaño de una tarea, pártela antes de lanzarla.
   - **Control tras la ejecución**: si `implementer` devuelve bloqueo, fallo sin resolver, nueva dependencia o incoherencia del plan, detén la secuencia y muéstralo. Si agota pasos sin marcar `tasks.md`, **no marques a ciegas**: ejecuta los gates y, solo si pasan en verde, marca la tarea indicando que el cierre lo hizo el coordinador. Si tu entorno expone el coste exacto y difiere del anotado en `tasks.md`, actualiza `Coste:`. Si la tarea crea o edita `docs/`, recuerda que lleva frontmatter `type:` (y `stale_after` si envejece).

## Brief a implementer

Pasa siempre estas claves exactas (el implementer las copia literales como trailers en el commit):

- `Brief-Cambio`: `<cambio>` · **Worktree**: `paralelo/<cambio>-<bloque>` (ruta absoluta); trabaja y commitea ahí, nunca en el árbol principal.
- `Brief-Tareas`: `<id>` o la lista del lote · `Brief-Nivel`: `[FAST]` | `NORMAL` | `[HARD]` (si es `[HARD]`, exige verificar atomicidad transaccional, concurrencia, idempotencia y casos borde).
- `Brief-Test`: capa de verificación fijada en `tasks.md` (`unit`, `integration`, `e2e`, `none` o combinación con `+`), si la tarea la declara.
- `Brief-Modelo`: el modelo explícito de la tabla de `AGENTS.md` · **Entorno y Modelo (traza)**: `<Entorno> / <Modelo (variante)>`, con la variante obligatoria.
- `Brief-Aceptacion`: criterio de aceptación en una línea, observable y verificable.
- `Brief-Ficheros`: las rutas que el alcance debe tocar, y solo esas. Si toca un contrato, incluye también los tests y fixtures que construyen el tipo afectado.
- `Brief-Ronda`: solo en un delta de revisión.

## Paradas y cierre de bloque
6. **Paradas**: informa con una línea de motivo y termina el bucle.
   - Tarea `[HARD]` recién revisada (no encadenes la siguiente sin que el usuario la vea).
   - Tercera ronda de `CAMBIOS NECESARIOS` en la misma tarea (tope obligatorio de `revisar`: no se lanza una cuarta sin autorización del usuario).
   - `permission.rejected` o permiso que necesita al usuario.
   - Hallazgo que no está en el plan (triaje: `Ahora`, `Bloque`, `Después`, `Fuera`).
   - Fichero de un dominio en colisión con otro carril.
   - CI en rojo que el reintento no arregla.
   - Fin del bloque o de la tarea suelta.
   - Umbral de contexto: checkpoint en `MEMORY.md` al 75–80 %, parar al 85–87 %.
7. **Al cerrar el bloque**: revisión pendiente del bloque para NORMAL/`[FAST]`, suite completa, `node scripts/docs-sync.mjs --check` en el carril (valida sin escribir `docs/index.md` ni `MEMORY.md`), push, pregunta si abrir el PR y, si se abre, espera su CI. No hace falta sincronizar índices tras cada bloque: `docs/index.md` y `MEMORY.md` se sincronizan automáticamente en `{{mainBranch}}` al cerrar/archivar el cambio (`/curar` y `/opsx-archive`). **No lances deploy por bloque**: los merges no despliegan. Al cerrar el carril, si el proyecto tiene deploy, lánzalo y espera. No edites `MEMORY.md` a mano; las cifras las ajusta `docs-sync` en `{{mainBranch}}`.
8. **Curación**: `/curar <cambio>` se ejecuta al cerrar el cambio, no al cerrar cada bloque.
9. **Salida**: una línea por tarea (id, nivel, modelo, resultado, coste) y, al final, qué tareas quedan pendientes del bloque o de la tarea y por qué se paró.

## Cierre

1. Registra el cierre en `openspec/changes/<cambio>/comandos.md` (si el comando tiene cambio):
   `node scripts/docs-sync.mjs --registra <cambio> --comando "<comando y argumentos, sin la barra inicial>" --estado-registro ejecutado --origen <usuario|propuesto> [--autor "<nombre>"] [--nota "<resultado en una línea>"]`
   Usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin completar. Si el comando llegó desde una recomendación de `--siguiente`, la fila `pendiente` ya existe y esta llamada la actualiza; no la dupliques. El autor se toma de `git config user.name` si no se pasa.
2. Ejecuta `node scripts/docs-sync.mjs --siguiente`, registra su `SIGUIENTE` como `pendiente` con `--origen propuesto --nota "<MOTIVO>"` (si es `—`, no registres nada) y muestra la salida tal cual. No ejecutes el comando recomendado.

<!-- cierre:siguiente -->
