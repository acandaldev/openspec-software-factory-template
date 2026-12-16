# OpenSpec Software Factory Template

Template ejecutable del método **OpenSpec + subagentes + gates + traza + curador**, para proyectos que ya usan [OpenSpec](https://github.com/Fission-AI/OpenSpec) y trabajan con [OpenCode](https://opencode.ai).

La v0.1 es **OpenCode-only**. No incluye datos, dominios, rutas, modelos ni secretos de ningún proyecto concreto: cada proyecto ejecuta `bootstrap.mjs` y escribe su propio contrato.

La guía completa, con el ejemplo y la FAQ de comandos, está en [acandaldev.github.io/openspec-software-factory](https://acandaldev.github.io/openspec-software-factory/).

## Puesta en marcha

Necesitas OpenCode, OpenSpec, Node.js 22+ y Bash; el detalle está en [Requisitos](#requisitos).

1. Crea el repositorio del proyecto desde este template (botón **Use this template** de GitHub) o copia el contenido en un proyecto existente.
2. Inicializa OpenSpec si el proyecto aún no lo tiene (`openspec init`); el comando crea `openspec/config.yaml` con el esquema por defecto. Sin ese fichero, `/opsx-*` y `openspec validate` no funcionan. Si el proyecto ya tenía OpenSpec de una versión anterior, comprueba que `openspec/config.yaml` existe.
3. Conecta tus modelos en OpenCode antes de configurar el proyecto: abre `opencode`, ejecuta `/connect` (p. ej. tu suscripción de **GitHub Copilot** por *device flow* sin API keys, OpenRouter o Anthropic) y comprueba los IDs enganchados con `opencode models`.
4. Ejecuta el bootstrap:

```bash
node bootstrap.mjs
```

El modo interactivo pide nombre, slug, descripción, stack, directorios de código, comandos de build/test/formato, modelos por nivel, directorio de copias de revisión y rama principal. Para los seis modelos consulta `opencode models`, muestra los proveedores conectados, permite elegir por número o filtrar escribiendo parte del nombre (añadiendo opcionalmente `#high` / `#max`) y comprueba que cada ID exista.

También acepta flags para automatizar (usa `--skip-model-check` solo si generas la configuración para otra máquina donde aún no está `opencode`):

```bash
node bootstrap.mjs --yes \
  --name "Acme Notes" \
  --description "Notas internas del equipo" \
  --stack "stack del proyecto" \
  --source-dirs "ruta/al/codigo/" \
  --build "comando-de-build" \
  --test "comando-de-test" \
  --format "comando-de-formato" \
  --implement-hard "github-copilot/claude-sonnet-5.5#high" \
  --implement-normal "github-copilot/gpt-5.3-codex" \
  --implement-fast "github-copilot/claude-haiku-5.5" \
  --review-hard "github-copilot/claude-sonnet-5.5#high" \
  --review-normal "github-copilot/claude-haiku-5.5" \
  --review-fast "github-copilot/claude-haiku-5.5" \
  --review-copy-dir ".review" \
  --main-branch main
```

`node bootstrap.mjs --help` muestra todas las opciones. Sustituye los comandos y modelos de ejemplo por los reales de tu instalación (`opencode models`). Si `harness.config.json` ya existe, el bootstrap se niega a sobrescribirlo salvo que uses `--force`.

5. Revisa `AGENTS.md`, `.opencode/agents/*.md` y `.opencode/commands/revisar.md`: los placeholders deben haber desaparecido.
6. Comprueba los gates:

```bash
node scripts/docs-sync.mjs --check
node scripts/check-secrets.mjs
npm test
```

7. Crea el primer cambio con `/opsx-propose <cambio>`.

## Requisitos

Antes de empezar, revisa qué hay que instalar y qué se da por hecho. El harness funciona en Windows (Git Bash o WSL) y Linux; PowerShell no está soportado para los gates:

| Necesitas | Cómo | Para qué |
|---|---|---|
| **OpenCode** | Instalar: [opencode.ai/docs](https://opencode.ai/docs/) · Windows: binario standalone | Harness de la v0.1: subagentes, permisos y comandos. |
| **OpenSpec** | Instalar: [openspec.dev/docs/installation](https://openspec.dev/docs/installation) · o `npm i -g @fission-ai/openspec@latest` (Node 22.20+) | Especificaciones y tareas; `openspec init` si el proyecto no lo tiene. |
| **Node.js 22+** | Instalar: [nodejs.org](https://nodejs.org/) (LTS 22) | Solo el harness y el CI: bootstrap, `docs-sync`, `worktree-deps`, plan y tests. El producto no lo necesita. |
| **Git y CI** | Tener ya: [git-scm.com](https://git-scm.com/downloads) y tu CI | Ramas, commits y PR; GitHub Actions en la implementación de referencia. |
| **Bash** | Tener ya: Git Bash (incluido en Git for Windows) o `wsl --install` | Los agentes ejecutan los gates ahí; PowerShell no está soportado. |
| **Modelos de OpenCode** | Conectar con `/connect` en OpenCode (p. ej. suscripción de **GitHub Copilot**, OpenRouter, Anthropic) y listar con `opencode models` · [providers](https://opencode.ai/docs/providers) | `bootstrap.mjs` filtra y valida los seis IDs contra `opencode models`. |

## Comandos

| Comando | Cuándo | Qué hace |
|---|---|---|
| `/opsx-propose` | Antes de código | Crea proposal, spec, design y tasks. |
| `/estado` | Cuando no sabes qué toca | Adaptador canónico: resuelve el árbol principal y ejecuta `docs-sync --estado --canonical-status` conservando `cwd` y flags; la ejecución directa de `docs-sync --estado` sigue siendo local. Muestra tabla fija, secuencia y siguiente comando (acotado al carril actual dentro de un worktree; `--self`, `--all`, `--lane`, `--json`, `--fetch`, `--historial`). Sin filas reales no dibuja tabla: la ficha del contexto ocupa su lugar. Solo lectura. |
| `/revisar` | Tarea o bloque | `reviewer` sobre el rango de commits. |
| `/coordinar` | Bloque o tarea | Abre el carril (retirando el anterior si ya está mergeado), encadena las tareas listas o ejecuta una tarea suelta y para en las paradas. |
| `/curar` | Cierre de cambio; `--semana` opcional | Propone filas para `docs/harness.md`; no cambia reglas sin aprobación. |
| `/openspec-review` | Antes de codificar (y si cambian los artefactos) | Revisa coherencia entre artefactos y deja en `tasks.md` los hallazgos con su disposición. |
| `/opsx-verify`, `/opsx-sync`, `/opsx-archive` | Cierre | `/opsx-verify` es opcional y advisory; `/opsx-sync` y `/opsx-archive` cierran el cambio. |

`/opsx-*` vienen de OpenSpec; el resto los aporta el template.

## Método y adaptador

El método es portable: el contrato (`AGENTS.md`), las especificaciones (`openspec/`), los gates, la traza, la documentación y el curador viven en ficheros y git.

La v0.1 usa **OpenCode como implementación de referencia**. `.opencode/agents/`, `.opencode/commands/`, `opencode.jsonc`, los permisos y los seis modelos son su adaptador. Cambiar de harness exige traducir esa capa, no reescribir el método.

| Capa | Dónde | ¿Portable? |
|---|---|---|
| Método | `AGENTS.md`, `openspec/`, `docs/`, `MEMORY.md`, `scripts/`, git y CI | Sí |
| Adaptador OpenCode v0.1 | `.opencode/`, `opencode.jsonc`, modelos, permisos y comandos | No; se traduce |

## Qué incluye

- `AGENTS.md` con placeholders: contrato de proyecto, comandos, ramas, triaje y memoria.
- Tres subagentes de OpenCode: `implementer`, `reviewer` y `openspec-reviewer`.
- Comandos del adaptador OpenCode: `/revisar`, `/coordinar`, `/curar`, `/openspec-review` y `/estado`.
- `scripts/docs-sync.mjs`: genera `docs/index.md`, compacta `tasks.md`, archiva el detalle en `tasks-history.md`, corrige el avance de `MEMORY.md`, valida límites duros de tamaño/longitud de línea en `AGENTS.md` y `MEMORY.md`, y calcula `--plan` (incluyendo capa `test:` y bloques), `--estado`/`--siguiente`/`--decide` (con aislamiento por carril `--self`/`--all`/`--lane`, salida `--json`, cálculo determinista de lote/modelo/revisión, bloqueo por `Review-Causa` repetida y `--decide --fix` para la marcha rápida) y `--cierre` desde la traza (respetando `docs.mainBranch`; `comandos.md` es opcional con `docs.commandLog`). Los dos índices compartidos solo se escriben en la rama principal al cerrar/archivar el cambio (`/curar` y `/opsx-archive`); en carriles y en `--check` su desfase es solo aviso y no rompe CI. La traza `comandos.md` registra también el autor de cada comando.
- `scripts/worktree-deps.mjs`: gestiona la apertura (`open` con enlace `--strict`, rollback, auto-push seguro de `main` si solo contiene `openspec/changes/<cambio>/` y detección de colisiones de `Dominios`) y el cierre físico (`close`) de carriles de bloque, más la marcha rápida (`open --fix <tema>` / `close --fix <tema>` para rama `fix/<tema>`), y enlaza/desenlaza `worktree.sharedDirs` por SHA-256 del lockfile limpiando `.codegraph/`.
- `scripts/check-secrets.mjs`: gate de credenciales y términos prohibidos; en un repo Git usa `git ls-files` (o `--staged`) con fallback a recorrido, escanea cualquier texto (código, `.env*`, etc.) y respeta `.gitignore` y la carpeta de revisión configurada.
- `scripts/install-hooks.mjs` y `scripts/run-hook.mjs`: hooks opcionales de Git (`pre-commit`, `commit-msg` y `check-range` para el gate de trailers en CI); no se instalan solos.
- `docs.commandLog` (`false` por defecto): `comandos.md` es opcional; si existe o se activa, se valida y actualiza.
- `bootstrap.mjs`: sustituye placeholders, escribe `harness.config.json` y valida el resultado.
- `template.json`: manifiesto legible por máquina (versión, harness, repositorio, sitio, comandos y agentes). El sitio lo copia y comprueba que no diverge.
- Tests de `docs-sync`, `worktree-deps`, `check-secrets`, hooks, `bootstrap`, del manifiesto y de permisos de agentes.
- Workflow de CI para documentación, tests y secretos.
- `docs/harness.md` como registro de refinamientos y `MEMORY.md` como memoria operativa.

## Qué no incluye

- Un segundo harness (otros agentes o CLIs).
- Wiki implementada; queda fuera de la v0.1.
- Panel de métricas: la traza vive en git y en `tasks.md`.
- Código, datos o infraestructura de ningún proyecto.

## Límites conocidos

- **OpenCode-only en la v0.1.** Cambiar de harness exige traducir `.opencode/`, `opencode.jsonc`, modelos y permisos.
- **Hooks opcionales, no instalados por defecto.** El template ofrece `npm run hooks` (`node scripts/install-hooks.mjs`) para instalar `pre-commit` y `commit-msg`; sin instalarlos, las reglas viven en `AGENTS.md`, agentes y comandos, y en los gates de los scripts.
- **`/estado` depende de `gh` para PR y CI.** Sin `gh`, esas columnas muestran `?` o `—`; el resto de la tabla sigue siendo determinista. Lee ramas locales y las de `origin` conocidas del último `fetch` (usa `--fetch` si quieres refrescar `origin` antes), así que ve carriles de otros clones si están empujados. Cuando no hay filas reales no se dibuja tabla: la ficha de corrección o la explicación del contexto describen el estado, y `COMANDO: —` se justifica en `MOTIVO`. En la ficha humana `CORRECCIÓN` la rama identifica la ubicación del trabajo; la carpeta exacta está en `current.worktree` del `--json`. `OTROS CARRILES` es informativo (motivo incluido) y no recomienda ni ejecuta sus comandos ni consulta su CI. `--estado --json` conserva las claves anteriores y añade `engine` (`{ mode: "local" | "canonical", root }` con la ruta real del motor) y `warnings` (lista estable; vacía si no aplica), incluyendo la procedencia del `fetch`; la ficha humana y el JSON comparten los mismos hechos. La rama principal se toma de `docs.mainBranch` y no se hardcodea `main`. Una sesión ya abierta retiene las instrucciones viejas hasta recargar o entrar al contexto actualizado; las copias antiguas no aprenden el adaptador retroactivamente y no se parchean worktrees para ocultarlo. La invocación y sus límites están en [`.opencode/commands/estado.md`](.opencode/commands/estado.md) y [`AGENTS.md`](AGENTS.md).
- **Multiusuario limitado.** Está pensado para 2–4 personas con cambios independientes y un dueño por bloque: no hay claims, asignación de usuarios ni merge queue, aunque `worktree-deps open` comprueba colisiones de `> Dominios:` contra carriles abiertos (locales o en `origin`) según `automation.domainCollision`. Los bloques de un mismo cambio son seriales; dos carriles que tocan los mismos ficheros chocan en el merge.
- **Ficheros compartidos.** `docs/index.md` y `MEMORY.md` solo se escriben en la rama principal, automáticamente al cerrar/archivar el cambio (`/curar` y `/opsx-archive`); en carriles y en `--check` su desfase es solo aviso y no rompe el CI. Así se evitan choques entre PRs y pasos manuales tras cada bloque.
- **Bash, no PowerShell.** Los gates se encadenan en Git Bash o WSL.
- **Sin auto-update.** Cada release se porta a mano; el template no cambia bajo los pies.

## Módulos opcionales

- `codegraph`: índice local de código por MCP, **desactivado por defecto**. No es una dependencia del template ni de CI. Guía: `docs/codegraph.md`.
- `hooks`: guards locales de Git, **desactivados hasta instalarlos**. `npm run hooks` instala `pre-commit` (ejecuta `check-secrets.mjs --staged` y `docs-sync.mjs --check`) y `commit-msg` (comprueba los trailers `Brief-*`/`Review-*` en el último párrafo cuando el mensaje los usa). Los shims POSIX delegan en `scripts/run-hook.mjs`, se omiten si un worktree no tiene ese fichero y usan fallback a la ruta de Node de la instalación; `node scripts/install-hooks.mjs --force` sobrescribe hooks ajenos y `--remove` retira solo los gestionados. Se pueden saltar con `git commit --no-verify`.

## Estructura

| Ruta | Para qué |
|---|---|
| `AGENTS.md` | Contrato del proyecto: comandos, niveles, ramas, triaje y memoria. |
| `harness.config.json` | Configuración generada por `bootstrap.mjs`; el ejemplo versionado es `harness.config.example.json`. |
| `opencode.jsonc` | Configuración del adaptador OpenCode; `codegraph` queda desactivado por defecto. |
| `.opencode/agents/` | Subagentes del adaptador OpenCode. |
| `.opencode/commands/` | Comandos del adaptador OpenCode. |
| `scripts/docs-sync.mjs` | CLI: índices, memoria, compactación de tareas, plan ejecutable, estado y decisión. |
| `scripts/docs-sync-*.mjs` | Módulos internos del motor (`runtime`, `plan`, `git`, `state`, `log`, `decision`). |
| `scripts/worktree-deps.mjs` | Enlace seguro de directorios compartidos en worktrees y limpieza al cerrar. |
| `scripts/check-secrets.mjs` | Gate de secretos y términos prohibidos. |
| `scripts/install-hooks.mjs`, `scripts/run-hook.mjs` | Instalador y lógica de hooks opcionales de Git. |
| `docs/` | Operación y decisiones. Empieza por `docs/index.md`. |
| `docs/codegraph.md` | Módulo opcional de exploración de código. |
| `openspec/changes/` | Cambios activos. |
| `openspec/specs/` | Especificaciones vivas. |
| `MEMORY.md` | Estado operativo, no registro histórico. |

## Niveles, pruebas y modelos

La etiqueta de `tasks.md` decide el modelo de la sesión hija, el tamaño del lote y la capa de verificación antes de codificar:

- `[HARD]`: una tarea por ejecución y revisión por tarea.
- NORMAL: lotes de tareas del mismo bloque; revisión al cerrar el bloque.
- `[FAST]`: lotes mayores del mismo grupo; revisión al cerrar el bloque.
- `(test: unit|integration|e2e|none)` (combinables con `+`, p. ej. `test: unit+integration`): fija en el plan la capa de prueba esperada para la tarea; `docs-sync --plan` valida el vocabulario y avisa si falta, `openspec-reviewer` audita que encaje con el riesgo del escenario y `reviewer` rechaza pruebas más blandas que la acordada.

La tabla canónica, con modelos y umbrales exactos, vive en `AGENTS.md` § Comandos («Modelo por nivel»). El coordinador pasa el modelo explícito y verifica la línea `Agente:` del informe de revisión contra `AGENTS.md`. Si no coincide, la revisión no es válida. `implementer` tiene bloqueada la edición de contratos (`AGENTS.md`, `.opencode/**`, `harness.config.json`) y `opencode.jsonc` exige confirmación interactiva (`ask`) al coordinador.

## Secretos y datos

`data/forbidden.json` solo lleva ejemplos genéricos. Los términos del proyecto real se leen de un fichero local fuera del repositorio:

- `~/.config/openspec-software-factory/forbidden.json`, o
- la ruta indicada por `OPENSPEC_FORBIDDEN_FILE`.

No guardes credenciales en el repositorio. `scripts/check-secrets.mjs` corre en CI y falla si encuentra una.

## Actualizar el template

El template no se sincroniza automáticamente con los proyectos que lo usan. Cada release se compara y se porta a mano, revisando primero qué aplica y qué no. Los cambios de una v0.1 no prometen compatibilidad con adaptaciones locales.

`template.json` es el contrato legible por máquina. Si cambias `AGENTS.md`, un agente, un comando o la versión, propágalo en la misma tanda a `template.json` y al sitio público (`data/template.json` y páginas de `content/` en ES/EN); el test de manifest y el CI del sitio verifican que no diverjan.

## Documentación

- `docs/referencia-tecnica.md`: referencia técnica completa de `docs-sync.mjs`, `worktree-deps.mjs`, `harness.config.json` (`automation`, límites) y reglas finas de auditoría.
- `docs/harness.md`: por qué el harness es como es y registro de refinamientos.
- `docs/codegraph.md`: módulo opcional de exploración de código.
- `docs/index.md`: mapa generado de la documentación.

## Licencia

MIT. Ver `LICENSE`.
