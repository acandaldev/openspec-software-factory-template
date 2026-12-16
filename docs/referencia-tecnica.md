---
type: Referencia
hint: referencia técnica completa de scripts, harness.config.json, automation y reglas de auditoría
---

# Referencia técnica del template

Detalle operativo de los scripts, la configuración y las reglas de auditoría del harness. La guía rápida de adopción vive en [README.md](../README.md) y en [acandaldev.github.io/openspec-software-factory](https://acandaldev.github.io/openspec-software-factory/).

## Configuración (`harness.config.json`)

Generado por `node bootstrap.mjs` a partir de `harness.config.example.json`.

### `automation`

Controla qué acciones requieren confirmación humana y cómo responde el coordinador ante incidencias:

| Clave | Valores | Por defecto | Efecto |
|---|---|---|---|
| `openPr` | `"ask"` \| `"auto"` | `"ask"` | Pregunta antes de abrir la PR del bloque o la abre automáticamente tras cerrar y pasar revisión. |
| `merge` | `"ask"` \| `"auto"` | `"ask"` | Pregunta antes de mergear la PR o la mergea al estar verde. |
| `pauseAfterHard` | `true` \| `false` | `true` | Pausa tras revisar una tarea `[HARD]` para inspección humana, o encadena directamente la siguiente tarea lista. |
| `ambiguity` | `"fail"` \| `"ask"` | `"fail"` | Falla si una orden es ambigua o pide aclaración antes de continuar. |
| `domainCollision` | `"stop"` \| `"warn"` | `"stop"` | Bloquea `worktree-deps open` cuando otro carril abierto (local o en `origin`) declara un dominio en común en `> Dominios:`, o solo avisa. |

`automation.openPr: "auto"` y `automation.merge: "auto"` no saltan los permisos de shell de `opencode.jsonc`: `gh pr create*` y `gh pr merge*` siguen configurados como `ask`, así que en una sesión interactiva pedirán confirmación aunque `openPr` o `merge` estén en `"auto"`. Es una defensa deliberada; si quieres automatización sin confirmación, cambia esa puerta de permisos de forma explícita y consciente.

### `docs` y límites duros

`scripts/docs-sync.mjs --check` valida el tamaño de los contratos para evitar que crezcan sin control:

- `limits.maxResultChars` (`240`): máximo por celda `Resultado` en `tasks.md`; el detalle anterior se compacta a `openspec/changes/<cambio>/tasks-history.md`.
- `limits.memoryMaxLines` (`85`) y `limits.memoryMaxChars` (`6500`): límites de `MEMORY.md`.
- `limits.agentsMaxLines` (`125`), `limits.agentsMaxChars` (`14000`) y `limits.agentsMaxLineChars` (`450`): límites de `AGENTS.md`.
- `mutationMarkerPattern`: patrón prohibido en ficheros versionados (`Mutación temporal` / `TODO: revertir`).
- `docs.commandLog` (`false` por defecto): si es `false`, `comandos.md` es opcional y `--cierre` no crea ficheros nuevos; si el fichero ya existe en el cambio, se sigue validando y actualizando. Con `true`, `--check` exige `comandos.md` en todo cambio activo y `--cierre` lo crea/actualiza. `--registra` explícito escribe siempre.

### `worktree.sharedDirs`

Lista de directorios pesados compartibles entre `main` y worktrees (p. ej. `front/node_modules`) con su lockfile asociado para verificar integridad por SHA-256.

---

## `scripts/docs-sync.mjs`

Motor determinista de lectura, índices y decisión (cero tokens, Node.js 22+ sin dependencias externas).

| Modo / Flag | Efecto |
|---|---|
| *(sin flags)* | Sincroniza `docs/index.md` y el bloque de avance de `MEMORY.md` **solo en `docs.mainBranch`**. En carriles de bloque no escribe índices compartidos. |
| `--check` | Valida límites de `AGENTS.md`/`MEMORY.md`, marcadores de mutación, coherencia de índices (aviso en carriles y CI) y `comandos.md` cuando existe o `docs.commandLog: true` (cabecera, IDs y ≤1 pendiente). |
| `--plan <cambio>` | Calcula orden de bloques y tareas respetando `dep: ...`, valida el vocabulario `(test: unit\|integration\|e2e\|none)` y detecta ciclos o dependencias rotas. |
| `--estado` | Imprime la tabla determinista de carriles, historial reciente y siguiente comando. **Dentro de un worktree se acota automáticamente al carril actual** y muestra el resto como `OTROS CARRILES` sin consultar `gh` para ellos. |
| `--estado --self` | Igual que `--estado` pero falla con código `2` si se ejecuta fuera de un carril de bloque. |
| `--estado --all` | Muestra la vista global completa aunque estés dentro de un worktree. |
| `--estado --lane <cambio> [bloque]` | Enfoca la vista en un carril concreto. |
| `--estado --json` | Devuelve la vista estructurada en JSON, incluyendo la sección `automation` y `engine` (`{ mode: "local" \| "canonical", root }`). |
| `--estado --fetch` | Ejecuta `git fetch` antes de leer ramas remotas (`origin/*`). |
| `--estado --historial` | Añade los cambios archivados de `openspec/changes/archive/` al final de la tabla. |
| `--estado --canonical-status` | Marcador técnico del adaptador `/estado`: solo es válido junto con `--estado`; con `--plan`, `--siguiente`, `--decide`, `--cierre` o `--registra` falla con código `2` sin ejecutar la acción ni escribir. Conserva `cwd`, flags y la selección de datos del worktree consultado, y el JSON identifica `engine.mode: "canonical"`. El preflight valida motor, módulos `docs-sync-*.mjs`, configuración y lector (versionado, limpio y sin enlaces fuera de la raíz) antes de importar o evaluar ningún módulo. |
| `--decide` | Modo de solo lectura sobre `--estado` (acepta `--self`, `--all`, `--lane`, `--fetch`). Devuelve JSON con `{ scope, change, block, state, action, tasks, reviewScope, level, model, prompt, candidates, reason, command, automation, artifacts, testLayers }`. Prioriza `review-pending` sobre `task-ready`, agrupa lotes por nivel (`1` en `[HARD]`, `1–3` en NORMAL, `3–5` en `[FAST]`), aplica la regla de revisar el primer lote del carril y resuelve el modelo exacto desde `harness.config.json`. `testLayers` expone la capa `(test: ...)` del lote o tarea. El esquema está cerrado en `DECISION_STATES`, `DECISION_ACTIONS` y `DECISION_PROMPTS`; `validateDecision` rechaza `state`, `action` o `prompt` fuera del enum y acciones con carga útil incoherente (`implement` sin `tasks`, `review` sin `reviewScope`). `action` es la rama cerrada que consume el coordinador: `noop`, `stop`, `ask`, `curate`, `cleanup-lane`, `wait-ci`, `review-artifacts`, `review`, `implement`, `open-lane`, `close-block`, `merge`, `curate-and-archive` o `verify-external` (solo queda una tarea `(externa)`). |
| `--decide --task <id>` | Acota la decisión a una tarea suelta (`1.2`, `1.2a`). Añade `{ task: "<id>" }` al JSON; devuelve `task-ready` con `tasks: ["<id>"]`, su nivel/modelo y `testLayers`, `task-blocked` si faltan dependencias o hay un bloque anterior sin cerrar/mergear, `task-done`/`noop` si ya está hecha (incluida una `(externa)` ya verificada), `verify-external` si es `(externa)` pendiente, `wrong-lane` si el carril actual es de otro bloque, `lane-missing` si falta el carril de su bloque o `review-pending` si hay revisión pendiente en su bloque. Exige un único cambio activo y falla con código `2` si la tarea no existe o `--task` no acompaña a `--decide`. |
| `--decide --fix` | Decide la marcha rápida dentro de una rama `fix/<tema>`; fuera de ella falla con código `2`. Árbol sucio o CI rojo → `blocked`/`stop`; rama ya integrada con commits propios → `lane-merged`/`cleanup-lane` con `close --fix <tema>`; sin commits propios o con `CAMBIOS NECESARIOS` por debajo del tope → `fix-ready`/`implement` (`tasks: ["fix"]`, nivel NORMAL); falta revisión tras código → `review-pending`/`review` (`reviewScope: "fix/<tema>"`, nivel NORMAL); APROBADO sin PR → `block-complete`/`close-block`; PR abierta con CI en curso → `ci-pending`/`wait-ci`; CI verde o sin checks → `ready-to-merge`/`merge`. El tope de 3 rondas o 2 `Review-Causa` iguales en `CAMBIOS NECESARIOS` bloquea con `blocked`/`stop`. |
| `--siguiente` | Imprime solo el siguiente comando recomendado. |
| `--registra <cambio> --comando "<texto>"` | Registra siempre una entrada con autor y marca temporal en `comandos.md`. |
| `--cierre [<cambio>] --comando "<texto>"` | Combina `--registra`, `--siguiente` y anota la propuesta de siguiente paso en una sola llamada (usado al cerrar `/openspec-review`, `/coordinar`, `/revisar` y `/curar`). Siempre imprime `SIGUIENTE` y `MOTIVO`; solo escribe en `comandos.md` cuando `docs.commandLog: true` o el fichero ya existe en el cambio, para no ensuciar el worktree por defecto. |

### Invocación canónica y modo local

La ejecución directa `node scripts/docs-sync.mjs --estado` usa explícitamente la copia del motor del propio árbol o worktree (`engine.mode: "local"`) y no redirige a otra ubicación. El adaptador `/estado`, cuando se active en el comando, invoca el motor del árbol principal del mismo repositorio desde el directorio de trabajo original: `node "<árbol-principal>/scripts/docs-sync.mjs" --estado --canonical-status <flags>`. Esa selección conserva `cwd`, flags y foco/avance del worktree consultado, y el resultado identifica `engine.mode: "canonical"` con `engine.root` apuntando al motor ejecutado.

El adaptador canónico se limita a `/estado`: `--plan`, `--siguiente`, `--decide` y `--cierre` mantienen su motor y sus acciones. La consulta es de solo lectura; solo `--fetch` puede actualizar referencias remotas y un fallo de refresco se declara en stderr y en la ficha sin simular información actualizada ni hacer un fetch implícito. La rama principal se toma de `docs.mainBranch` (por defecto `main`), por lo que un valor distinto como `trunk` también resuelve el árbol principal y la selección de datos.

Si la principal local del árbol principal va por detrás de `origin/<docs.mainBranch>`, la consulta canónica no evalúa el estado con datos viejos: muestra `COMANDO: —` y el motivo `principal local desfasada: N commit(s) por detrás de origin/<rama>; ejecuta git pull --ff-only en el árbol principal`. En `--json`, añade de forma aditiva `freshness: { state: "stale-main", behind, remote }`. Sin `--fetch` la comprobación refleja el último fetch; no hay fetch implícito.

### Detección de bloqueos en `--estado` / `--decide`

- **2 rondas seguidas con la misma `Review-Causa`** o **3 rondas totales** en `CAMBIOS NECESARIOS` → estado `bloqueado` (requiere intervención humana).
- **Rama de bloque ya mergeada** con todas sus tareas `[x]` → estado `mergeado` (indica cerrar el carril o volver a `main`).
- **Bloques duplicados sin mergear**, **árbol sucio** (excluyendo `comandos.md`), **CI rojo** o **HEAD desacoplado** → parada explícita.
- **Fallback sin `gh` / PAT limitado:** si `gh pr view` o `gh run list` no están disponibles o fallan por permisos de GraphQL, intenta fallback REST cuando hay token y, si no, muestra `?` o `—` sin bloquear la tabla determinista.

---

### Módulos internos de `docs-sync`

`scripts/docs-sync.mjs` es el entrypoint con efectos de CLI; la lógica vive en módulos sin efectos de proceso:

| Módulo | Responsabilidad |
|---|---|
| `docs-sync-runtime.mjs` | Configuración (`harness.config.json`), constantes de rutas y estado de rama. La configuración y la rama se inicializan con `initRuntime()`; importar el módulo no lee disco ni lanza git. |
| `docs-sync-plan.mjs` | Parseo y validación del plan de `tasks.md` (`--plan`). |
| `docs-sync-git.mjs` | Git, `gh`, contexto de worktree/carril, PR/CI y frescura. |
| `docs-sync-state.mjs` | `buildEstado`, puerta de artefactos, revisiones y formato humano/JSON. |
| `docs-sync-log.mjs` | Parseo, render y registro de `comandos.md`. |
| `docs-sync-decision.mjs` | `buildDecision`, `DECISION_STATES`/`DECISION_ACTIONS`/`DECISION_PROMPTS` y `validateDecision`: lote, nivel, modelo, prompt, `testLayers` y `action`; incluye `--decide --fix` y acepta `config` opcional para pruebas en memoria. |

El preflight de `--canonical-status` vive en `docs-sync.mjs` y usa solo builtins; los módulos se importan dinámicamente después de superarlo. Los tests copian el conjunto completo de módulos (`docs-sync*.mjs`) cuando montan un proyecto temporal.

### Hooks opcionales (`install-hooks.mjs` / `run-hook.mjs`)

- `node scripts/install-hooks.mjs` (o `npm run hooks`) instala `pre-commit` y `commit-msg` en el directorio de hooks de Git. Si existe un hook ajeno, aborta sin sobrescribir salvo `--force`; `--remove` retira solo los gestionados (marcados con `# openspec-software-factory managed hook`).
- Los hooks son shims POSIX mínimos que ejecutan `node scripts/run-hook.mjs` (con fallback a la ruta de Node usada al instalar) y se omiten limpiamente en worktrees que no tienen `scripts/run-hook.mjs`.
- `pre-commit`: ejecuta `scripts/check-secrets.mjs --staged` (solo lo preparado) y `scripts/docs-sync.mjs --check`.
- `commit-msg`: solo lee trailers del último párrafo separado por línea en blanco (como Git). Si contiene trailers `Brief-*` exige `Brief-Cambio`, `Brief-Tareas`, `Brief-Nivel`, `Brief-Modelo` y `Brief-Aceptacion`; si contiene `Review-*` o el asunto es `chore: registra revisión` exige `Review-Veredicto`, `Review-Modelo`, `Review-Ronda` y `Review-Hallazgos` (y `Review-Causa` si el veredicto es `CAMBIOS NECESARIOS`). Los trailers fuera del último párrafo se rechazan; los commits normales y los merge/revert/fixup/squash no se bloquean.
- `node scripts/run-hook.mjs check-range <rango> [--branch <nombre>]`: valida los commits no-merge del rango (por defecto el rango de la PR con `--branch` o `GITHUB_HEAD_REF` o la rama actual). En ramas `feat/*` o `fix/*`, todo commit que toque ficheros fuera de `openspec/` —salvo `chore: registra revisión*` y `docs(openspec):*`— debe llevar el bloque `Brief-*` completo, y los commits de revisión deben llevar `Review-*` válido. El workflow dedicado `.github/workflows/trailers.yml` lo ejecuta en PRs `feat/*` y `fix/*` con `fetch-depth: 0` y sin filtro `paths:`, para cubrir también cambios de código puro; `docs.yml` no duplica el paso.

## `scripts/worktree-deps.mjs`

Gestiona el ciclo de vida físico de los carriles de bloque (`paralelo/<cambio>-<bloque>` en rama `feat/<cambio>-<bloque>`).

| Subcomando | Qué hace |
|---|---|
| `open <cambio> <bloque>` | 1) Preflight de la puerta de artefactos antes de cualquier efecto (ver más abajo). 2) Sincroniza `main` con `origin/main` (si `main` está adelantado exclusivamente con `openspec/changes/<cambio>/`, hace auto-push seguro) y revalida la puerta si actualizó la base. 3) Valida el plan del cambio y que el bloque tenga tareas pendientes y listas. 4) Detecta colisiones de `> Dominios:` contra otros carriles abiertos (locales o en `origin/*`) según `automation.domainCollision`. 5) Retira worktrees ya mergeados del mismo cambio. 6) Crea el worktree y enlaza `worktree.sharedDirs` en modo `--strict` con rollback automático si falla. |
| `close <cambio> [bloque]` | Desenlaza directorios compartidos, limpia `.codegraph/` si existe (parando daemons para evitar bloqueos en Windows) y retira el worktree/rama si ya está mergeado. |
| `open --fix <tema>` | Marcha rápida sin artefactos OpenSpec: valida `<tema>` (`/^[a-z0-9][a-z0-9-]*$/i`), exige árbol principal limpio, sincroniza `docs.mainBranch` con `--ff-only` si hay `origin`, crea `fix/<tema>` y `paralelo/fix-<tema>`, enlaza `worktree.sharedDirs` en `--strict` con rollback e inicializa CodeGraph si existe. |
| `close --fix <tema>` | Verifica que `fix/<tema>` está integrada en `docs.mainBranch` o `origin/<mainBranch>` (rechaza sin mergear), detiene el daemon de CodeGraph, desenlaza comprobando cero symlinks residuales, retira el worktree y borra la rama local. |
| `link <ruta>` / `unlink <ruta>` | Enlaza (junction/symlink) o desenlaza `worktree.sharedDirs` comprobando el hash SHA-256 del lockfile respecto a `main` para no compartir dependencias divergentes. |

### Puerta de artefactos en `open`

Comparte con `/estado` el lector de las tablas `## Hallazgos` y `## Revisiones` y falla cerrada ante tabla ilegible, hallazgos «Ahora» pendientes, correcciones pendientes de re-revisión o revisión de artefactos que no está en `APROBADO`:

- **Preflight antes de efectos:** evalúa `openspec/changes/<cambio>/tasks.md` en la copia local antes de empujar, actualizar la principal, cerrar el carril anterior o crear rama y worktree (el `fetch` previo solo actualiza referencias remotas). El rechazo sale con diagnóstico (`error: La puerta de artefactos de "<cambio>" …`) sin `PUSH`, `PULL` ni `OPEN`, y conserva el trabajo existente.
- **Traza ausente:** si el cambio aún no existe en la copia local (publicado solo en `origin`), no hay traza que validar antes de efectos. Con `main` adelantada respecto a `origin/main` se rechaza el push; si procede actualizar, se ejecuta el `PULL main (ff-only)` y decide la revalidación posterior.
- **Revalidación tras actualizar la base:** después de un `PULL main (ff-only)` se vuelve a evaluar la traza resultante y el diagnóstico añade ` (tras actualizar la base)`. El rechazo ocurre antes de retirar carriles anteriores o crear el nuevo: la base queda actualizada, pero no se crea rama ni worktree.

---

## `scripts/check-secrets.mjs`

Escanea en busca de credenciales, rutas locales de usuario y términos prohibidos.

- En un repositorio Git usa `git ls-files -z --cached --others --exclude-standard` (o `git diff --cached --name-only -z --diff-filter=ACMR` con `--staged`): excluye `paralelo/`, la carpeta de revisión configurada (`reviewCopyDir`) y lo que marque `.gitignore`. Fuera de Git (o con `OPENSPEC_CHECK_SECRETS_WALK=1`) recorre el árbol con las mismas exclusiones, ignora symlinks y no falla con enlaces rotos. El orden de hallazgos es estable.
- Escanea cualquier fichero de texto (detecta binarios por byte NUL en los primeros 8 KB), no solo una lista de extensiones: incluye código (`.ts`, `.cs`, `.py`, `.go`, `.sh`, etc.), `.env*` y asignaciones de entorno sin comillas (`API_SECRET=...`).
- `data/forbidden.json` contiene únicamente ejemplos genéricos.
- Los términos propios de tu organización se colocan fuera del repositorio en `~/.config/openspec-software-factory/forbidden.json` o en la ruta indicada por `OPENSPEC_FORBIDDEN_FILE`.

---

## Reglas finas de auditoría (`openspec-reviewer` y `reviewer`)

- **Matriz de cobertura:** `openspec-reviewer` exige cobertura 100 % de requisitos `SHALL`/`MUST` → escenario → tarea (`CRITICAL` si falta). `reviewer` verifica escenario → test y mutación.
- **Capa de prueba (`test:`):** cada tarea declara `(test: unit|integration|e2e|none)` (combinables con `+`). Un test más blando que el acordado (p. ej. un unitario donde se pactó `e2e` contra API/BD real) es motivo de rechazo.
- **Entregas asíncronas:** comprobar solo que un mensaje se encola no cubre su entrega; debe probarse el consumidor o efecto final.
- **Mutación de omisión:** todo punto de integración nuevo (registro DI/IoC, middleware, suscripción, ruta) requiere comprobar que omitirlo rompe un test, revirtiendo siempre la mutación con edición inversa antes de commitear.
- **Copia congelada de revisión:** `reviewer` trabaja sobre `main..<rama>` en `reviewCopyDir` (`<cambio>-rev<bloque>`), nunca sobre un árbol con cambios sin commitear.
- **Trailers obligatorios:** los commits de tarea llevan `Brief-Cambio`, `Brief-Tareas`, `Brief-Nivel`, `Brief-Modelo`, `Brief-Aceptacion`; las revisiones llevan `Review-Veredicto`, `Review-Modelo`, `Review-Ronda`, `Review-Hallazgos` (y `Review-Causa` en `CAMBIOS NECESARIOS`). Mergear siempre con **merge commit**, nunca squash.
- **Revisión sin cambios durante el veredicto:** `/revisar` captura `git rev-parse HEAD` y `git status --porcelain` antes de lanzar `reviewer` y exige que coincidan al terminar; si cambian, invalida la revisión y para.
