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
- Sincronizar índices: `node scripts/docs-sync.mjs` solo escribe `docs/index.md` y `MEMORY.md` en `{{mainBranch}}` y se ejecuta automáticamente al cerrar/archivar el cambio (`/curar` y antes del commit de `/opsx-archive`, junto con `worktree-deps.mjs close <cambio>`). En carriles y en CI (`--check`), el desfase de esos dos ficheros es solo aviso y nunca rompe el CI: no hace falta un commit manual tras cada bloque.
- Plan ejecutable: `node scripts/docs-sync.mjs --plan <cambio>` imprime JSON (bloque, nivel, estado, dependencias y tareas listas) y falla con ciclos o dependencias rotas; no escribe ficheros.
- Estado actual: `/estado` ejecuta `node scripts/docs-sync.mjs --estado` (offline por defecto; acepta `--fetch` para actualizar `origin` antes) y devuelve una tabla fija por cambio con `ESTADO` (`listo`, `mergear`, `completo`, `esperando`, `aparcado`, `bloqueado`), las líneas `COMANDO` y `MOTIVO`, y un bloque `SECUENCIA <cambio> · hechas/total` con un tramo por bloque del plan (revisión de artefactos, implementación y `mergear bloque N` de cada bloque, y archivo) marcado `[hecho]` (un bloque lo está cuando lo están todas sus tareas y sin `[HARD]` pendiente de revisión; el merge al entrar en la rama principal; la revisión solo con la fila `artefactos` en `APROBADO`), `[siguiente]` o `[pendiente]`; lee las ramas locales y las de `origin` del último `fetch` (un carril de otro clon aparece leyendo su `tasks.md` de `origin` en estado `esperando` con `COMANDO: —` para no pisarlo, o `mergear` si ya terminó el bloque); si hay un worktree activo sin mergear, lee su `tasks.md` para reflejar el avance real también desde la raíz; si una tarea `[HARD]` hecha del bloque activo o sin mergear aún no tiene fila `APROBADO` en `## Revisiones`, recomienda `/revisar <cambio> <id>` antes de continuar o mergear; los bloques cerrados siguen visibles, `comandos.md` no se lee porque es auditoría y un cambio completo sin `APROBADO` vuelve a revisión en vez de recomendar el archivo. La tabla solo lista cambios activos; `--historial` añade los archivados con `ESTADO = archivado`, y sin el flag una línea `ARCHIVADOS: N (último: …)` recuerda cuántos hay. Si hay curación pendiente, muestra `CURACIÓN: …` y, sin cambio activo, recomienda `/curar`. La verificación (`/opsx-verify`) es advisory y queda cubierta por la revisión y los gates del cierre de bloque más el CI de la PR; la curación se registra en el commit de archivo (fila de `docs/harness.md` o «no hay nada que curar»). Los comandos de git, carril, gates y PR los ejecuta el coordinador. Un bloqueo real (CI rojo, árbol sucio) deja `ESTADO = bloqueado` y `COMANDO: —` sin marcar `[siguiente]`. Si el carril del bloque anterior o el del bloque en curso (con el cambio completo) está listo pero aún no está mergeado en la rama principal, pasa a `ESTADO = mergear`, deja `COMANDO: —` con `MOTIVO: mergea el bloque N` y marca `[siguiente] mergear bloque N`; el cambio solo recomienda `/opsx-archive` con su carril en la rama principal. Es solo lectura y no ejecuta la recomendación.
- Cierre de comando: los comandos del harness (`openspec-review`, `preparar-carril`, `cerrar-carril`, `coordinar`, `revisar`, `curar`) terminan ejecutando `node scripts/docs-sync.mjs --siguiente` y muestran su salida tal cual, sin ejecutar la recomendación; `--check` exige el marcador `<!-- cierre:siguiente -->`. Antes de mostrar la salida registran el cierre y la recomendación en `comandos.md` (`--registra`; ver bullet siguiente). La revisión de artefactos deja su veredicto como fila `artefactos` en `## Revisiones` de `tasks.md`; `--estado` y `--siguiente` solo avanzan con `APROBADO` (la celda admite contadores, `APROBADO · 0 C · 7 W · 6 S`, y el gate lee el prefijo). `/openspec-review` es la puerta de entrada: no se repite al cerrar si los artefactos no cambiaron, porque `--estado` ya exige `APROBADO` para archivar; `/opsx-verify` es opcional y advisory. Los `opsx-*` de OpenSpec no se editan: esta regla de cierre les aplica sin tocar su copia.
- Traza de comandos: `openspec/changes/<cambio>/comandos.md` registra cada comando del harness con `node scripts/docs-sync.mjs --registra <cambio> --comando "<comando, sin la barra inicial>" --estado-registro <pendiente|ejecutado|bloqueado|omitido> --origen <usuario|propuesto> [--autor "<texto>"] [--nota "<texto>"]` (Git Bash convierte `"/comando"` en una ruta; el script restaura la barra). El autor se toma de `git config user.name` si no se pasa; las trazas antiguas sin columna `Autor` se leen y se migran al siguiente registro. `/opsx-propose` crea el archivo con su fila `ejecutado`; la recomendación de `--siguiente` se apunta `pendiente`/`propuesto` y el siguiente comando la actualiza a `ejecutado` (o `bloqueado`); una propuesta nueva marca `omitido` la pendiente anterior. El log es auditoría: `--estado` no lo lee, `--check` exige que exista y sea válido en cambios activos, y viaja al `archive` con el cambio.
- Ciclo de vida del carril (automático): `/coordinar` abre el carril cuando falta con `node scripts/worktree-deps.mjs open <cambio> <bloque>` (sincroniza `docs.mainBranch` con `--ff-only`, retira automáticamente carriles anteriores ya mergeados y limpios, valida `APROBADO` y `--plan`, enlaza `--strict` y hace rollback si falla) y mueve la sesión al worktree; antes de `/opsx-archive` (y en `/curar` con el cambio completo), el coordinador retira cualquier carril mergeado abierto ejecutando desde la raíz `node scripts/worktree-deps.mjs close <cambio>` (exige ancestro sin squash, árbol limpio, `unlink` sin junctions vivos, `worktree remove`, `prune` y borrado local). `/preparar-carril` y `/cerrar-carril` quedan como comandos opcionales de mantenimiento.
- Implementar (**obligatorio**): `/coordinar <cambio> <tarea>` para una tarea suelta o `/coordinar <cambio> <bloque>` para encadenar el bloque (subagente `implementer`); revisar (**obligatorio**): `/revisar <cambio> <alcance>` (subagente `reviewer`); `/opsx-*` para crear, verificar y archivar cambios. La sesión principal coordina: escribe el brief, lanza el comando y ejecuta los gates; no implementa ni revisa la tarea. Si la tarea toca un contrato, el brief incluye los test y fixtures que construyen el tipo afectado.
- Continuidad: `/coordinar <cambio> <bloque>` encadena las tareas listas del bloque (orden de `docs-sync --plan`) sin preguntar entre una y otra; `/coordinar <cambio> <tarea>` ejecuta solo esa tarea y para. Paradas: tarea `[HARD]` tras su revisión, tercera ronda de `CAMBIOS NECESARIOS`, permiso denegado, hallazgo fuera del plan, fichero en colisión con otro carril, CI rojo, fin de bloque o de tarea (PR) o el umbral de contexto.
- Curar el harness: `/curar <cambio>` o `/curar --semana` (propone filas para `docs/harness.md` §2; no cambia reglas sin aprobación). No se ejecuta por tarea ni por bloque: se hace al cerrar el cambio; `--semana` es un barrido opcional de mantenimiento. El cierre de un cambio registra la fila de curación o un «no hay nada que curar» explícito en el commit de archivo; las filas se proponen con `/curar` y se aprueban antes de archivar, y el coordinador no las escribe por su cuenta. Si el cambio ya está archivado, la revisión va con `/curar --semana`. Sin argumentos retoma la tanda pendiente anotada en `MEMORY.md` § Pendiente; el curador escribe o retira esa línea. Una fila que toca `AGENTS.md`, un agente o un comando se propaga en la misma tanda al sitio (`data/template.json` y las páginas de `content/`) y a los readme que lo indexen, con el manifiesto y su versión al día.
- Gates de una tarea: build, tests filtrados, formato y `git status` en una sola llamada encadenada, con la salida filtrada; sin scripts intermedios.
- Esperar un run: usa el comando bloqueante de tu CI (`gh run watch <id> --exit-status` en GitHub Actions). Prohibido `sleep` o sondeos en bucle cuando el comando puede esperar la respuesta.
- Shell de los agentes: Bash (Git Bash en Windows o WSL). Los gates se encadenan con `&&`; PowerShell no está soportado.
- Exploración opcional: si el proyecto activa `codegraph` (ver `docs/codegraph.md`), indexa cada worktree con `codegraph init . --yes` y usa `codegraph_explore` con `projectPath` del worktree; si no hay índice, `grep -n` y `read`. Sin `projectPath`, la consulta devuelve el árbol principal.

### Modelo por nivel

La etiqueta de `tasks.md` decide el modelo de la sesión hija; el coordinador lo pasa explícito y anota cualquier desviación en la traza.

| Nivel | Implementar | Revisar | Ejecución |
|---|---|---|---|
| `[HARD]` | `{{modelImplementHard}}` | `{{modelReviewHard}}` | 1 a 1 |
| NORMAL | `{{modelImplementNormal}}` | `{{modelReviewNormal}}` | Lotes de 1–3, una invocación por lote |
| `[FAST]` | `{{modelImplementFast}}` | `{{modelReviewFast}}` | Lotes de 3–5 |

El coordinador pasa el modelo explícito según la etiqueta y verifica la línea `Agente:` del informe contra esta tabla; si no coincide, la revisión no es válida: se relanza con el modelo correcto y no se registra la fila. Cualquier otra elección se anota en la traza.

### Tamaño de una tarea

Una tarea se parte **antes de empezar** si cumple dos o más de: toca más de 3 ficheros de producción, mezcla dos flujos independientes, cruza más de un sistema externo o tiene más de 5 escenarios verificables por separado. Cada subtarea es un flujo observable con ≤3 ficheros de producción, ≤1 de test y su commit; las dependencias (`a` → `b`) se declaran en `tasks.md`. `[HARD]` no autoriza tareas grandes: cambia la revisión (1 a 1) y el modelo, no el tamaño.

### Tamaño y coherencia de un bloque

Un bloque (`## N.` en `tasks.md`) agrupa tareas de **un mismo resultado entregable** que deja `{{mainBranch}}` verde y desplegable por sí solo; nunca mezcla dos flujos independientes. Bajo cada `## N. <Título>` declara `> Entrega: <resultado verificable> · Dominios: <áreas o ficheros de colisión>` (las dependencias entre bloques las deduce `docs-sync --plan` desde `dep:`). Orientación: **2–6 tareas** por bloque (aviso si supera **8** totales o **6** `NORMAL`/`[FAST]` acumuladas en una sola revisión de bloque) y a lo sumo **una migración**; superar el umbral exige dividir el bloque antes de abrir carril o justificar en `Entrega` que es un barrido homogéneo. Reordenar o partir bloques con un carril abierto exige cerrar/mergear antes y actualizar `tasks.md` en `{{mainBranch}}`.

## Ramas y PR

- `{{mainBranch}}` es la rama de integración: recibe merges de PR; el proyecto define cómo se despliega. La excepción es documentación y harness (`docs/`, `openspec/`, `.opencode/`, `AGENTS.md`, `MEMORY.md`).
- Un bloque es una fase entregable y su PR es el merge. Una rama por bloque (`## N.` de `tasks.md`): `feat/<cambio>-<bloque>`. Sus tareas son **commits dentro de esa rama**, no ramas aparte.
- Una ejecución = un commit. El `implementer` commitea cada tarea en el worktree del bloque cuando los gates post-reversión están en verde y **no empuja**; el padre empuja la rama al cerrar el bloque y espera el CI. El `reviewer` revisa `{{mainBranch}}..<rama>`, nunca un árbol sin commitear: antes de su brief, `git status` debe estar limpio.
- El commit de tarea lleva el brief en trailers al final del mensaje, copiados literales: `Brief-Cambio`, `Brief-Tareas`, `Brief-Nivel`, `Brief-Modelo`, `Brief-Aceptacion` y, si aplica, `Brief-Ficheros` y `Brief-Ronda`. El commit `chore: registra revisión` lleva a su vez `Review-Veredicto`, `Review-Modelo`, `Review-Ronda`, `Review-Hallazgos` (contadores `0 C · 2 W · 1 S`) y, en `CAMBIOS NECESARIOS`, `Review-Causa`; se hace **también** en una urgencia fuera de bloque (`fix/<tema>`), que no tiene `tasks.md` donde anotar la fila. La PR se mergea con merge commit, **nunca squash**, o los trailers se pierden.
- Revisión: `[HARD]` por tarea; NORMAL y `[FAST]` por bloque, antes de la PR. Excepción: el primer lote de un carril se revisa antes de seguir.
- Cobertura de escenarios: `openspec-reviewer` devuelve la matriz escenario → tarea; un escenario sin tarea ni cobertura delegada citada (cambio, tarea y dueño) es `CRITICAL` salvo `Fuera del MVP` con motivo y dueño; un `SHALL`/`MUST` de entrega sin escenario que lo refleje es `CRITICAL`. `reviewer` devuelve la matriz escenario → test/mutación; un test que solo comprueba el encolado o el registro no cubre un escenario ni un requisito de entrega. Todo punto de integración nuevo lleva mutación de omisión: quitar el cableado y exigir un test rojo. Un registro DI nuevo (`AddScoped`/`AddSingleton`/`AddTransient`) de un servicio que otro registrado recibe por constructor lleva además un test que resuelva el consumidor desde el `ServiceProvider` real de la aplicación (con scope): sin él la mutación de omisión del registro no puede ponerse roja y el fallo alcanza a todos los mensajes del worker, no solo a los del tipo nuevo. Todo escenario que mencione idioma se verifica en los cuatro locales con el valor formateado real; la etiqueta o la clave no bastan.
- Hallazgos de revisión: `openspec-reviewer` y `reviewer` cierran el informe con una tabla `| ID | Severidad | Dónde | Qué | Recomendación |` (IDs `C1`/`W1`/`S1` por ronda) y una línea `Contadores: N C · N W · N S`; no proponen disposición ni dueño. El coordinador copia la tabla a `## Hallazgos` de `tasks.md` con `Alcance`, `Disposición`, `Dueño` y `Ronda`: `corregido (ronda N)`, `Ahora`, `Bloque N`, `Después` (con destino) o `Fuera` (con motivo), reutilizando § Triaje; una fila sin disposición deja el veredicto en `CAMBIOS NECESARIOS`, y la celda de `## Revisiones` lleva los contadores. Un `Ahora` se corrige antes del siguiente paso y se verifica en la re-revisión; un `Bloque` entra como criterio de aceptación de la tarea y lo verifica `revisar`; `curar` comprueba al archivar que no quede `Ahora` ni `Bloque` abierto. Se pregunta al usuario en bloque y una vez por ronda solo si el hallazgo cambia alcance (partir o crear tarea), toca contrato (`AGENTS.md`, agente, comando, permisos, migración, API pública o significado de un requisito), la prioridad es ambigua o el arreglo obliga a rehacer trabajo ya escrito; el resto lo clasifica y firma el coordinador.
- Un `CAMBIOS NECESARIOS` no crea tarea nueva: se reabre la tarea (`[ ]`), se arregla y se vuelve a marcar; la revisión del arreglo se registra en `## Revisiones` con el mismo ID y el sufijo `(delta)`. Una tarea solo se divide por tamaño, y antes de dividirla se pregunta al usuario.
- Un carril es una rama con worktree en `paralelo/<cambio>-<bloque>` (ignorado por git), preparado con `node scripts/worktree-deps.mjs link paralelo/<cambio>-<bloque>` (y limpiado con `unlink` antes de `git worktree remove`). No se abre si su dominio de colisión está ocupado.
- La PR se abre cuando la última tarea del bloque está `[x]` y revisada, **cuando el usuario lo pida**. Un bloque = un merge; un carril = una ventana de deploy. Los merges no despliegan: el deploy se decide al cerrar el carril con el mecanismo del proyecto.
- El push es del bloque; el CI de código se espera al abrir la PR, no tras cada tarea: la evidencia intra-bloque son los gates locales y el commit. El run que exista se espera y se corrige el rojo antes de seguir: no se deja para después ni se pregunta si hay que mirarlo.
- Urgencias fuera de bloque: `fix/<tema>` con PR. Tras el merge: borrar la rama y `git switch {{mainBranch}} && git pull`.

### Multiusuario

- **Un dueño por bloque.** Dos sesiones no trabajan a la vez sobre la misma tarea, rama o worktree. Los cambios independientes pueden correr en paralelo; los bloques de un mismo cambio, no: el siguiente sale de `{{mainBranch}}` con el anterior mergeado.
- **Sin claims ni merge queue.** No hay asignación de usuarios ni bloqueo distribuido. La rama remota y la PR abierta son la única señal compartida: `worktree-deps open` falla si la rama ya existe en `origin`. Si dos clones abren el mismo bloque, el segundo lo descubre al empujar.
- **`Dominios` es convención, no gate.** `docs-sync --plan` no detecta colisiones entre carriles. Si dos carriles tocan los mismos ficheros, se para y se decide el orden antes de seguir.
- **Ficheros compartidos.** `docs/index.md` y `MEMORY.md` solo se escriben en `{{mainBranch}}` (automáticamente al cerrar/archivar el cambio con `/curar` y `/opsx-archive`); en carriles y en `--check` su desfase es solo aviso y nunca rompe el CI. `openspec/specs/` se sincroniza al archivar el cambio, no por bloque.
- **Visibilidad.** `comandos.md` registra el autor de cada comando y `--estado` lee también las ramas de `origin` del último `fetch` (usa `--fetch` para refrescar `origin` al consultar); si un carril existe solo en `origin`, lee su `tasks.md` remoto y lo marca `esperando` (`COMANDO: —`) para no pisarlo; un carril sin empujar sigue siendo invisible para el resto.

## Triaje

Cuando aparece algo que no estaba en el plan —hallazgo de revisión, alerta, bug o petición— se clasifica antes de tocarlo:

| Categoría | Cuándo | Dónde queda |
|---|---|---|
| **Ahora** | Rompe contrato, spec o seguridad, o bloquea el deploy del bloque en curso | Se arregla antes de seguir; tarea en el `tasks.md` del cambio |
| **Bloque** | Deuda del bloque actual que no impide desplegar | Se cierra antes de la PR; fila en `## Revisiones` |
| **Después** | Deuda real con destino conocido | `MEMORY.md` § Pendiente o tarea del cambio, con dueño |
| **Fuera** | No entra en el MVP | Motivo escrito en `docs/` o en el `tasks.md`; la pista no se borra |

- No hay tablero ni reunión: se escribe donde vive el trabajo.
- Si la categoría no está clara, decide el usuario; el agente no inventa prioridad.

## Límites

- Siempre: abrir specs y docs por la sección que toque y empezar `git diff` por `--stat` o filtrar por ruta. Antes de cerrar, los gates de § Comandos del lado tocado.
- Pregunta antes: cambios de esquema, DNS, archivos nuevos o cualquier cambio en los permisos o el contrato de los agentes (`.opencode/agents/`). Al planificar (`/opsx-propose`), si `design.md` requiere una decisión estructural no fijada ya por el repositorio (modelo de concurrencia, persistencia, colas, dependencias nuevas o fronteras entre módulos), presenta 2–3 opciones con sus trade-offs y espera elección antes de generar los artefactos; si el patrón ya existe en el código, síguelo sin preguntar.
- Nunca: tocar producción sin rollback, editar migraciones ya aplicadas.
- Nunca: implementar o revisar una tarea en la sesión principal; el cauce obligatorio es `/coordinar` y `/revisar`. Cualquier otro subagente requiere petición explícita del usuario en ese mismo turno. Un «para» detiene toda ejecución hasta nueva autorización.
- Subagentes: nunca dos sesiones simultáneas sobre la misma tarea o rama; sin brief cerrado no se lanza; si el `implementer` de la tarea sigue vivo en la sesión actual, el delta se le envía por continuación para reutilizar su contexto en caché en vez de abrir otro desde cero; un subagente no puede aprobar una confirmación de permiso.
- No guardes secretos.

## Memoria y contexto

- Lee `MEMORY.md` al iniciar sesión, al cambiar de bloque o tras compactar (no en cada tarea). No sustituye a OpenSpec.
- `MEMORY.md` es **memoria operativa, no un registro**: solo estado, decisiones y pendientes vigentes; el detalle técnico vive en `docs/`.
- Actualízalo al cerrar un bloque o un cambio, no en cada tarea ni revisión.
- Orientación: ≤85 líneas. En `Estado`, una fila por cambio con hechas/total y el siguiente paso.
- Si algo se vuelve regla permanente, muévelo al `AGENTS.md` correspondiente.
- Antes de compactar: checkpoint en `MEMORY.md`; después, lee `MEMORY.md` y solo la sección en curso. Umbrales en % del modelo: checkpoint 75–80 %, parar 85–87 %.
- No guardes secretos.
