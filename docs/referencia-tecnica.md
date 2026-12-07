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
| `merge` | `"ask"` \| `"auto"` | `"ask"` | Pregunta antes de mergear la PR o la mergea al estar verde. En `opencode.jsonc`, `gh pr merge*` exige confirmación de shell (`ask`) por seguridad. |
| `pauseAfterHard` | `true` \| `false` | `true` | Pausa tras revisar una tarea `[HARD]` para inspección humana, o encadena directamente la siguiente tarea lista. |
| `ambiguity` | `"fail"` \| `"ask"` | `"fail"` | Falla si una orden es ambigua o pide aclaración antes de continuar. |
| `domainCollision` | `"stop"` \| `"warn"` | `"stop"` | Bloquea `worktree-deps open` cuando otro carril abierto (local o en `origin`) declara un dominio en común en `> Dominios:`, o solo avisa. |

### `docs` y límites duros

`scripts/docs-sync.mjs --check` valida el tamaño de los contratos para evitar que crezcan sin control:

- `limits.maxResultChars` (`240`): máximo por celda `Resultado` en `tasks.md`; el detalle anterior se compacta a `openspec/changes/<cambio>/tasks-history.md`.
- `limits.memoryMaxLines` (`85`) y `limits.memoryMaxChars` (`6500`): límites de `MEMORY.md`.
- `limits.agentsMaxLines` (`125`), `limits.agentsMaxChars` (`14000`) y `limits.agentsMaxLineChars` (`450`): límites de `AGENTS.md`.
- `mutationMarkerPattern`: patrón prohibido en ficheros versionados (`Mutación temporal` / `TODO: revertir`).

### `worktree.sharedDirs`

Lista de directorios pesados compartibles entre `main` y worktrees (p. ej. `front/node_modules`) con su lockfile asociado para verificar integridad por SHA-256.

---

## `scripts/docs-sync.mjs`

Motor determinista de lectura, índices y decisión (cero tokens, Node.js 22+ sin dependencias externas).

| Modo / Flag | Efecto |
|---|---|
| *(sin flags)* | Sincroniza `docs/index.md` y el bloque de avance de `MEMORY.md` **solo en `docs.mainBranch`**. En carriles de bloque no escribe índices compartidos. |
| `--check` | Valida límites de `AGENTS.md`/`MEMORY.md`, marcadores de mutación, trazas `comandos.md` y coherencia de índices (en carriles y CI, el desfase de índices compartidos es aviso y no rompe CI). |
| `--plan <cambio>` | Calcula orden de bloques y tareas respetando `dep: ...`, valida el vocabulario `(test: unit\|integration\|e2e\|none)` y detecta ciclos o dependencias rotas. |
| `--estado` | Imprime la tabla determinista de carriles, historial reciente y siguiente comando. **Dentro de un worktree se acota automáticamente al carril actual** y muestra el resto como `OTROS CARRILES` sin consultar `gh` para ellos. |
| `--estado --self` | Igual que `--estado` pero falla con código `2` si se ejecuta fuera de un carril de bloque. |
| `--estado --all` | Muestra la vista global completa aunque estés dentro de un worktree. |
| `--estado --lane <cambio> [bloque]` | Enfoca la vista en un carril concreto. |
| `--estado --json` | Devuelve la vista estructurada en JSON, incluyendo la sección `automation`. |
| `--estado --fetch` | Ejecuta `git fetch` antes de leer ramas remotas (`origin/*`). |
| `--estado --historial` | Incluye el historial completo de `comandos.md`. |
| `--decide` | Modo de solo lectura sobre `--estado` (acepta `--self`, `--all`, `--lane`, `--fetch`). Devuelve JSON con `{ scope, change, block, state, action, tasks, reviewScope, level, model, prompt, candidates, reason, command, automation }`. Prioriza `review-pending` sobre `task-ready`, agrupa lotes por nivel (`1` en `[HARD]`, `1–3` en NORMAL, `3–5` en `[FAST]`), aplica la regla de revisar el primer lote del carril y resuelve el modelo exacto desde `harness.config.json`. |
| `--siguiente` | Imprime solo el siguiente comando recomendado. |
| `--registra <comando>` | Registra una entrada con autor y marca temporal en `comandos.md`. |
| `--cierre <comando>` | Combina `--registra`, `--siguiente` y anota la propuesta de siguiente paso en una sola llamada (usado al cerrar `/openspec-review`, `/coordinar`, `/revisar` y `/curar`). |

### Detección de bloqueos en `--estado` / `--decide`

- **2 rondas seguidas con la misma `Review-Causa`** o **3 rondas totales** en `CAMBIOS NECESARIOS` → estado `bloqueado` (requiere intervención humana).
- **Rama de bloque ya mergeada** con todas sus tareas `[x]` → estado `mergeado` (indica cerrar el carril o volver a `main`).
- **Bloques duplicados sin mergear**, **árbol sucio** (excluyendo `comandos.md`), **CI rojo** o **HEAD desacoplado** → parada explícita.
- **Fallback sin `gh` / PAT limitado:** si `gh pr view` o `gh run list` no están disponibles o fallan por permisos de GraphQL, intenta fallback REST cuando hay token y, si no, muestra `?` o `—` sin bloquear la tabla determinista.

---

## `scripts/worktree-deps.mjs`

Gestiona el ciclo de vida físico de los carriles de bloque (`paralelo/<cambio>-<bloque>` en rama `feat/<cambio>-<bloque>`).

| Subcomando | Qué hace |
|---|---|
| `open <cambio> <bloque>` | 1) Comprueba `artefactos = APROBADO` en `tasks.md`. 2) Sincroniza `main` con `origin/main` (si `main` está adelantado exclusivamente con `openspec/changes/<cambio>/`, hace auto-push seguro). 3) Detecta colisiones de `> Dominios:` contra otros carriles abiertos (locales o en `origin/*`) según `automation.domainCollision`. 4) Retira worktrees ya mergeados del mismo cambio. 5) Crea el worktree y enlaza `worktree.sharedDirs` en modo `--strict` con rollback automático si falla. |
| `close <cambio> [bloque]` | Desenlaza directorios compartidos, limpia `.codegraph/` si existe (parando daemons para evitar bloqueos en Windows) y retira el worktree/rama si ya está mergeado. |
| `link <ruta>` / `unlink <ruta>` | Enlaza (junction/symlink) o desenlaza `worktree.sharedDirs` comprobando el hash SHA-256 del lockfile respecto a `main` para no compartir dependencias divergentes. |

---

## `scripts/check-secrets.mjs`

Escanea ficheros versionados en busca de credenciales, rutas locales de usuario y términos prohibidos.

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
