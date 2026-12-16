# Contrato del proyecto

## Proyecto

- **{{projectName}}**: {{projectDescription}}
- Stack: {{stackDescription}}
- Estructura: {{sourceDirs}}
- Specs: `openspec/`. Estado: `MEMORY.md`. Operación: `docs/`.
- Documentación: empieza por `docs/index.md` (mapa con tipo, secciones, estado y caducidad).
- El porqué de una regla está en `docs/harness.md`; aquí solo la regla.
- Documenta solo lo propio del proyecto: nada de semántica genérica del framework.

## Comandos

- Build: `{{buildCommand}}`
- Test: `{{testCommand}}`
- Formato: `{{formatCommand}}`
- Validar spec tocada: `openspec validate <cambio> --strict`
- Sincronizar índices: `node scripts/docs-sync.mjs` solo escribe `docs/index.md` y `MEMORY.md` en `{{mainBranch}}` y corre automáticamente al cerrar/archivar (`/curar` y `/opsx-archive`). En carriles y en CI (`--check`), su desfase es solo aviso y nunca rompe el CI.
- Plan ejecutable: `node scripts/docs-sync.mjs --plan <cambio>` devuelve el orden y dependencias de tareas y falla con ciclos, bloques inválidos o dependencias rotas.
- Estado actual: `/estado` usa el motor del árbol principal con `--canonical-status`, conservando `cwd`, flags y stdout literal (carril en worktrees, global en `{{mainBranch}}`); la ejecución directa `node scripts/docs-sync.mjs --estado` es local y `--plan`/`--siguiente`/`--decide`/`--cierre` no se redirigen.
  Una sesión ya abierta retiene las instrucciones viejas hasta recargar o entrar al contexto actualizado; no se parchean worktrees. Es solo lectura.
- Cierre de comando: `openspec-review`, `coordinar`, `revisar` y `curar` cierran en una llamada con `node scripts/docs-sync.mjs --cierre` (registra en `comandos.md`, ejecuta `--siguiente`, anota la propuesta y muestra su salida; `--check` exige `<!-- cierre:siguiente -->`). Para `opsx-*` aplica `--registra` + `--siguiente` sin editar su copia.
- Archivo y memoria: el archivo de un cambio no se cierra hasta que `npm run check` pase; actualiza el índice general y la memoria si el proyecto los tiene, y recorta la memoria si supera su límite.
- Puertas de revisión: `/openspec-review` es la puerta de entrada (`artefactos = APROBADO` en `## Revisiones` sin `Ahora` pendientes); no se repite al cerrar si los artefactos no cambiaron. `/opsx-verify` es opcional y advisory.
- Carril automático: `/coordinar` abre con `worktree-deps.mjs open <cambio> <bloque>` (valida la puerta de artefactos antes de efectos, sincroniza `{{mainBranch}}`, la revalida tras actualizarla, auto-empuja si solo lleva `openspec/changes/<cambio>/`, valida `Dominios`, retira mergeados y hace rollback) y `/curar`/`/opsx-archive` cierran con `close <cambio>`. Mantenimiento manual: `node scripts/worktree-deps.mjs open|close`.
- Implementar y revisar (**obligatorio**): `/coordinar <cambio> <tarea|bloque>` delega en `implementer` y `/revisar <cambio> <alcance>` en `reviewer`; la sesión principal solo coordina, redacta el brief (incluyendo tests/fixtures si toca un contrato) y ejecuta gates.
- Automatización (`harness.config.json` → `automation`): `openPr`, `merge`, `pauseAfterHard`, `ambiguity` y `domainCollision`. Prohibido preguntar fuera de puertas `"ask"`, triaje de alcance/contrato, bloqueos reales o edición de contratos.
- Continuidad: `/coordinar <cambio> <bloque>` encadena las tareas listas sin preguntar; `/coordinar <cambio> <tarea>` ejecuta solo esa y para. Paradas: `[HARD]` revisada (si `pauseAfterHard: true`), 3.ª ronda o 2 con la misma `Review-Causa`, permiso, hallazgo fuera de plan, colisión de dominios, CI rojo, fin de bloque/tarea o contexto.
- Curar el harness: `/curar <cambio>` al cerrar el cambio (no por tarea ni por bloque), **antes de `/opsx-archive`**; si el cambio ya está archivado, resuelve su `tasks.md` en `openspec/changes/archive/*-<cambio>/`.
- `/curar --semana` es opcional; sin argumentos retoma la tanda pendiente en `MEMORY.md` § Pendiente. Propone filas para `docs/harness.md` §2 y **no cambia reglas sin aprobación humana**; el commit de archivo registra filas aprobadas o «no hay nada que curar».
- Gates y CI: build, tests filtrados, formato y `git status` en una sola llamada encadenada (Bash con `&&`; PowerShell no está soportado). Espera los runs con el comando bloqueante de tu CI (`gh run watch <id> --exit-status`); prohibido `sleep` o sondeos en bucle.
- Exploración opcional: si activas `codegraph` (`docs/codegraph.md`), indexa cada worktree con `codegraph init . --yes` y consulta siempre con `projectPath` del worktree; si no, `grep -n` y `read`.

### Modelo por nivel

La etiqueta de `tasks.md` decide el modelo de la sesión hija; el coordinador lo pasa explícito y anota cualquier desviación en la traza.

| Nivel | Implementar | Revisar | Ejecución |
|---|---|---|---|
| `[HARD]` | `{{modelImplementHard}}` | `{{modelReviewHard}}` | 1 a 1 |
| NORMAL | `{{modelImplementNormal}}` | `{{modelReviewNormal}}` | Lotes de 1–3, una invocación por lote |
| `[FAST]` | `{{modelImplementFast}}` | `{{modelReviewFast}}` | Lotes de 3–5 |

El coordinador verifica la línea `Agente:` del informe contra esta tabla; si no coincide, la revisión no es válida y se relanza con el modelo correcto.

### Tamaño de tarea y de bloque

- **Tarea:** pártela **antes de empezar** si cumple ≥2 de: >3 ficheros de producción, mezcla 2 flujos independientes, cruza >1 sistema externo o >5 escenarios verificables por separado. Cada subtarea deja un flujo observable (≤3 ficheros de producción, ≤1 de test, su commit) con dependencias en `tasks.md`. `[HARD]` cambia modelo y revisión, no el tamaño.
- **Verificación externa:** una tarea con un paso manual en un entorno desplegado (pre o producción) se marca `(externa)` en `tasks.md`, además de `(test: none)` y dueño, y se parte en gates locales (los cierra el `implementer` cuando pasan) y verificación externa (queda `[ ]` hasta desplegar y comprobar); `docs-sync` la excluye de `siguientes` y no la propone a `/coordinar`; el `implementer` no marca la parte externa.
- **Capa de prueba:** cada tarea declara `(test: unit|integration|e2e|none)` (combinables con `+`, sin mezclar `none`); `--plan` valida el vocabulario y avisa si falta, `openspec-reviewer` audita que encaje con el riesgo del escenario y `reviewer` rechaza pruebas más blandas que la acordada.
- **Bloque (`## N.`):** agrupa un mismo resultado entregable que deja `{{mainBranch}}` verde y desplegable; declara `> Entrega: <resultado> · Dominios: <áreas>`. Orientación: **2–6 tareas** (aviso en `--plan` si supera 8 totales o 6 `NORMAL`/`[FAST]`) y ≤1 migración. Reordenar o partir bloques con carril abierto exige cerrar/mergear antes y actualizar `tasks.md` en `{{mainBranch}}`.

## Ramas y PR

- `{{mainBranch}}` recibe merges de PR sin desplegar (el deploy se decide al cerrar el carril); la excepción directa es documentación y harness (`docs/`, `openspec/`, `.opencode/`, `AGENTS.md`, `MEMORY.md`).
- Commits deterministas: en el flujo OpenSpec son automáticos sin preguntar —en `{{mainBranch}}` al aprobar `/openspec-review` (solo `openspec/changes/<cambio>/`, sin empujar hasta `/coordinar`) o al archivar, y en carril por cada tarea y revisión—; fuera del flujo (fixes ad-hoc o cambios de harness) y antes de PR, merge o deploy, pregunta.
- Una rama por bloque: `feat/<cambio>-<bloque>` en worktree `paralelo/<cambio>-<bloque>`, con sus tareas como commits dentro de la rama (una ejecución = un commit). El `implementer` commitea en el worktree con gates verdes y **no empuja**; el coordinador empuja al cerrar el bloque y espera el CI.
- Trailers obligatorios: cada commit de tarea lleva `Brief-Cambio`, `Brief-Tareas`, `Brief-Nivel`, `Brief-Modelo`, `Brief-Aceptacion` (y `Brief-Ficheros`/`Brief-Ronda` si aplican).
- Revisión registrada: cada revisión deja `chore: registra revisión` con `Review-Veredicto`, `Review-Modelo`, `Review-Ronda`, `Review-Hallazgos` (y `Review-Causa` en `CAMBIOS NECESARIOS`), incluso en `fix/<tema>`. Mergea siempre con **merge commit, nunca squash**, o los trailers se pierden.
- Revisión: `[HARD]` por tarea; NORMAL y `[FAST]` por bloque antes de la PR (excepción: el primer lote del carril se revisa antes de seguir). El `reviewer` revisa `{{mainBranch}}..<rama>` en copia congelada, nunca un árbol sin commitear.
- Cobertura de escenarios: `openspec-reviewer` devuelve matriz escenario → tarea (`SHALL`/`MUST` de entrega sin escenario o escenario sin tarea/delegación es `CRITICAL`); `reviewer` devuelve matriz escenario → test/mutación. Un test que solo comprueba el encolado o registro no cubre entrega.
- Mutaciones y pruebas: todo punto de integración nuevo lleva mutación de omisión; todo registro nuevo en el contenedor DI/IoC exige un test que resuelva el consumidor desde el contenedor real; todo escenario multi-idioma se verifica en todos los locales soportados con el valor formateado real.
- Traza veraz: el `Resultado` de una tarea registra la salida literal del gate; si falla por deuda preexistente, se anota como preexistente, no se omite ni se declara en verde.
- Hallazgos y re-revisión: todos los hallazgos del informe se copian a `## Hallazgos` con disposición de § Triaje antes de cerrar la ronda (el detalle del protocolo está en `.opencode/commands/revisar.md` y `openspec-review.md`). Un `CAMBIOS NECESARIOS` reabre la tarea (no crea tarea nueva); tope obligatorio de 3 rondas y parada automática tras 2 rondas con la misma `Review-Causa`.
- PR y urgencias: la PR del bloque se abre según `automation.openPr` (`"ask"` o `"auto"`); un run de CI en rojo se espera y se corrige antes de seguir. Urgencias fuera de bloque: `fix/<tema>` con PR.
  Marcha rápida (`/coordinar --fix <tema>`): solo para ajustes o bugs de ≤2 ficheros de producción sin cambio de esquema, migración ni contrato público; usa `fix/<tema>` y `paralelo/fix-<tema>`. Frente a ella, un cambio OpenSpec completo pasa por propuesta, `/openspec-review`, bloques y `/curar`.
  Cierre tras merge: conserva el trabajo y lo no versionado, avanza la principal solo con `--ff-only` si está en la rama configurada, limpia y sin commits locales que lo impidan, traslada la sesión al árbol principal con la herramienta del harness y consulta `/estado`; no borres worktrees ni ramas automáticamente ni despliegues.

### Multiusuario

- **Un dueño por bloque, sin claims ni merge queue.** Los cambios independientes pueden correr en paralelo; los bloques del mismo cambio van en serie desde `{{mainBranch}}`. La rama remota y la PR son la única señal compartida (`worktree-deps open` falla si la rama existe en `origin` o si `> Dominios:` colisiona con otro carril abierto según `automation.domainCollision`).
- **Ficheros compartidos.** `docs/index.md` y `MEMORY.md` solo se escriben en `{{mainBranch}}` (automáticamente al cerrar/archivar); `openspec/specs/` se sincroniza al archivar el cambio.
- **Visibilidad.** `comandos.md` registra el autor y `--estado` lee también `origin/*` del último `fetch` (usa `--fetch` para refrescar); un carril solo en `origin` aparece en `esperando` (`COMANDO: —`) para no pisarlo. Un carril sin empujar sigue siendo invisible.

## Triaje

Cuando aparece algo fuera del plan (hallazgo, alerta, bug o petición), clasifícalo antes de tocarlo:

| Categoría | Cuándo | Dónde queda |
|---|---|---|
| **Ahora** | Rompe contrato, spec o seguridad, o bloquea el bloque en curso | Se arregla antes de seguir; tarea en `tasks.md` |
| **Bloque** | Deuda del bloque actual que no impide desplegar | Se cierra antes de la PR; fila en `## Revisiones` |
| **Después** | Deuda real con destino conocido | `MEMORY.md` § Pendiente o tarea del cambio, con dueño |
| **Fuera** | No entra en el alcance | Motivo escrito en `docs/` o `tasks.md`; no se borra la pista |

- Si la categoría no está clara, decide el usuario; el agente no inventa prioridad.

## Límites

- Siempre: abrir specs y docs por la sección que toque, empezar `git diff` por `--stat` o ruta y pasar los gates del lado tocado antes de cerrar.
- Pregunta antes: cambios de esquema, DNS, archivos nuevos o cualquier edición en `AGENTS.md`, `**/AGENTS.md`, `.opencode/**`, `.agents/**` o `harness.config.json`. En `/opsx-propose`, si `design.md` exige una decisión estructural no fijada por el repo (concurrencia, persistencia, colas, dependencias nuevas o fronteras entre módulos), presenta 2–3 opciones con trade-offs y espera elección.
- Clarificación funcional en `/opsx-propose`: antes de escribir `specs/` y `tasks.md`, barre 5 ejes (exclusiones, bordes/permisos, idempotencia/concurrencia, fallos externos y ciclo de vida/borrado); si hay ambigüedad con impacto real, haz como máximo 5 preguntas cerradas (2–4 opciones) y cierra las respuestas en `specs/`.
- Nunca: tocar producción sin rollback, editar migraciones ya aplicadas, guardar secretos, ni implementar/revisar una tarea en la sesión principal (`/coordinar` y `/revisar` son obligatorios; cualquier otro subagente exige petición explícita en ese turno). Un «para» detiene toda ejecución.
- Subagentes: nunca dos sesiones simultáneas sobre la misma tarea o rama; sin brief cerrado no se lanza; si el `implementer` de la tarea sigue vivo, el delta va por continuación para reutilizar caché; un subagente no aprueba permisos.

## Memoria y contexto

- Lee `MEMORY.md` al iniciar sesión, al cambiar de bloque o tras compactar (no en cada tarea). Es **memoria operativa** (≤85 líneas: estado, decisiones y pendientes vigentes; el detalle técnico vive en `docs/`).
- Actualízalo en `{{mainBranch}}` al cerrar el cambio (o si cambia entorno/decisión operativa), nunca en carriles de bloque ni en cada tarea. Si algo se vuelve regla permanente, propón moverlo a `AGENTS.md`.
- Antes de compactar: checkpoint en `MEMORY.md`; después, lee `MEMORY.md` y solo la sección en curso. Umbrales: checkpoint 75–80 %, parar 85–87 %.
