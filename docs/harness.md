---
type: Proceso
hint: bucles, registro de refinamientos y mantenimiento del harness
---

# Cómo trabajamos: harness, bucles y refinamientos

Este documento explica **por qué** el harness es como es. `AGENTS.md` contiene la regla; aquí queda el incidente, la decisión y el commit que la originaron. No es un diario de tareas.

## 1. Los cuatro bucles

| Bucle | Cadencia | Artefacto | Pregunta |
|---|---|---|---|
| Proyecto | Meses | `MEMORY.md` y este registro | ¿Dónde estamos y qué viene después? |
| Cambio | Semanas | `openspec/changes/<cambio>/` | ¿Qué debe ser verdad y cómo lo demostramos? |
| Bloque | Días | Rama y PR | ¿Qué se puede integrar junto sin romper nada? |
| Tarea | Horas | Brief, gates y commit | ¿Qué hago ahora y cómo sé que está bien? |

Cada nivel contiene al siguiente y no se salta ninguna puerta.

## 2. Registro de refinamientos

Solo entran decisiones que cambiaron el comportamiento del sistema. Un ajuste de presupuesto, una versión de paquete o una preferencia no entran. `/curar` propone 0–3 filas por tanda; el humano aprueba antes de cambiar una regla.

| Fecha | Origen | Hueco | Decisión | Dónde | Commit |
|---|---|---|---|---|---|
| 24-nov | Incidente | Los briefs del coordinador endurecían el protocolo: pedían 2 pasadas y 3 mutaciones en tareas NORMAL, contra `implementer.md` y el `AGENTS.md` del stack, con filtro ancho | El brief no endurece el protocolo: mutaciones y pasadas verdes las fija el nivel (1 y 1 en NORMAL/`[FAST]`; 2 y 2 en `[HARD]` o concurrencia); el filtro son las clases tocadas; si hace falta más evidencia, se sube el nivel de la tarea | `implementar`, `coordinar`, `implementer` | `6b752e5` |
| 25-nov | Propio | El coordinador empujaba y esperaba CI por tarea, pero los workflows de código corren en la PR; el push por tarea añadía pasos sin gate de código | El push y la espera del CI son del bloque o de la PR; la evidencia intra-bloque son los gates locales y el commit | `AGENTS.md`, `coordinar`, `implementar`, `revisar` | `9ca6c0c` |
| 25-nov | Propio | La mutación manual se pedía por tarea aunque NORMAL/`[FAST]` se revisan por bloque; en las tareas con mutación manual multiplicaba el coste | NORMAL/`[FAST]`: una mutación manual por bloque en la revisión, sobre el comportamiento de mayor riesgo; `[HARD]`: 2 por tarea; la lógica pura puede usar la herramienta de mutación del proyecto | `implementer`, `reviewer` | `d366a3b` |
| 25-nov | Incidente | Reinstalar directorios pesados (`node_modules`) en cada worktree/copia de revisión añadía minutos por tarea, indexar `codegraph` en copias efímeras pequeñas no se amortizaba y su daemon bloqueaba `git worktree remove` en Windows | `worktree.sharedDirs` en `harness.config.json`, `scripts/worktree-deps.mjs` (`link`/`unlink` verificando SHA-256 del lockfile y `codegraph uninit --force`) e indexado de copias solo con >8 ficheros | `harness.config.example.json`, `bootstrap.mjs`, `scripts/worktree-deps.*`, `implementar`, `revisar`, `docs/codegraph.md` | `5eb19f7` |
| 25-nov | Incidente | Se esperaba el CI con `sleep` de 5–8 min; en una sesión se perdieron ~35 min en esperas fijas | Esperar con el comando bloqueante del CI (`gh run watch <id> --exit-status` en GitHub Actions); prohibido `sleep` o sondeo en bucle cuando el comando puede esperar | `AGENTS.md` | `b49e89d` |
| 25-nov | Propio | La revisión repetía gates y mutaba alcances sin lógica de producción (docs, tests, verificación) | El reviewer ejecuta los gates mínimos sin duplicar el build y no muta si no hay lógica de producción; la suite completa sigue siendo una por bloque | `reviewer`, `implementer` | `b49e89d` |
| 25-nov | Propio | Cada bloque se trataba como ventana de deploy; los merges encadenaban despliegues y CI duplicado | El deploy es del carril: los bloques se mergean sin desplegar; el proyecto define su mecanismo y se lanza al cerrar el carril | `AGENTS.md`, `coordinar` | este commit |
| 26-nov | Incidente | Los revisores comprobaban requisitos, no escenarios: un mensaje podía quedarse encolado y aprobarse porque el test solo miraba la fila del outbox | Matriz escenario → tarea en `openspec-reviewer` y escenario → evidencia en `reviewer`; un `SHALL`/`MUST` de entrega manda sobre el escenario, la evidencia llega al borde de entrega y todo punto de integración nuevo exige mutación de omisión | `.opencode/agents/reviewer.md`, `.opencode/agents/openspec-reviewer.md`, `.opencode/commands/revisar.md`, `.opencode/commands/openspec-review.md`, `AGENTS.md` | `b730662` |
| 27-nov | Incidente | `/estado` dependía del modelo: la misma tabla salía distinta, el CI sin PR aparecía verde y el rojo no tenía una acción definida | `/estado` ejecuta `docs-sync --estado`: tabla fija por cambio, `ESTADO` y `COMANDO`; un bloqueo (CI rojo, árbol sucio, CI en curso) deja `COMANDO: —` y espera decisión humana. `coordinar` sigue siendo el ejecutor del bloque | `.opencode/commands/estado.md`, `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `AGENTS.md`, `README.md` | este commit |
| 27-nov | Incidente | Un `AddScoped` nuevo de un servicio que otro registrado recibe por constructor no lo ponía rojo ninguna mutación: ningún test resolvía el consumidor desde el contenedor de la aplicación, así que quitar la línea de registro dejaba la suite en verde | Un registro DI nuevo exige un test que resuelva el consumidor desde el `ServiceProvider` real (con scope); la mutación quita la línea del arranque y exige ese rojo | `AGENTS.md`, `.opencode/agents/reviewer.md`, `.opencode/commands/revisar.md` | este commit |
| 27-nov | Incidente | El contrato del reviewer permitía escribir en la copia de revisión pero no fijaba dónde está ni quién la crea: intentó mutar el worktree del carril y recibió `permission.rejected`, así que el rojo lo ejecutó el implementer | La copia se fija en `{{reviewCopyDir}}/<cambio>-rev<bloque>`, la crea el coordinador al abrir la revisión (el reviewer si no existe) y `permission.rejected` significa que está editando el carril: no se rodea con scripts | `.opencode/agents/reviewer.md`, `.opencode/commands/revisar.md` | este commit |
| 27-nov | Incidente | Las urgencias fuera de OpenSpec no tienen `tasks.md` y su revisión no dejaba rastro en git: veredicto, modelo y ronda vivían solo en la conversación | Toda revisión deja `chore: registra revisión` con `Review-*`, también sin cambio OpenSpec; si la urgencia toca un cambio, además fila en su `## Revisiones` | `AGENTS.md`, `.opencode/commands/revisar.md` | este commit |
| 27-nov | Incidente | Aplicar una fila que cambiaba reglas dejaba el sitio publicado atrás: el manifiesto y la versión del sitio dependen del template y la propagación acabó dependiendo de que alguien la recordara | Una fila que toca `AGENTS.md`, agentes o comandos se propaga en la misma tanda al sitio (`data/template.json`, versión y páginas de `content/`) y a los readme que lo indexen | `AGENTS.md`, `.opencode/commands/curar.md` | este commit |
| 27-nov | Incidente | Un cambio completo recomendaba `/curar` para siempre: `--estado` no distinguía una curación hecha de una pendiente y el comando se ejecutó tres veces seguidas sobre el mismo cambio | Un cambio completo recomienda `/opsx-verify`; la curación se exige al archivar, y `docs-sync.test.mjs` cubre la recomendación | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `AGENTS.md` | este commit |
| 27-nov | Incidente | `curar` decía «no empujes salvo que el usuario lo pida», pero la propagación obliga a empujar el sitio: el commit de origen quedaba a criterio del curador | Si la tanda se propaga, el commit de origen se empuja en la misma tanda; si no, se queda local | `.opencode/commands/curar.md` | este commit |
| 27-nov | Incidente | Un cambio completo recomendaba `/opsx-verify`, que no escribe nada: el estado devolvía la misma recomendación en cada llamada y el comando se repitió dos veces | La recomendación de un cambio completo es terminal (`/opsx-archive`); verificar y curar son pasos previos que se exigen al archivar, y un test cubre la recomendación | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `AGENTS.md` | este commit |
| 29-nov | Incidente | `/estado` daba solo el siguiente comando: el usuario no sabía qué comandos teclea en un cambio ni cuáles ya ejecutó | `/estado` añade un bloque `SECUENCIA` por cambio con los comandos que teclea el usuario (`/openspec-review`, `/coordinar`, `/opsx-verify`, `/curar`, `/opsx-archive`) y su estado; sin carril ni tareas hechas recomienda `/openspec-review` antes de `/coordinar`. Los comandos de git, gates y PR no entran | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `.opencode/commands/estado.md`, `AGENTS.md`, `README.md` | este commit |
| 29-nov | Incidente | `/estado` marcaba `/opsx-verify` y `/curar` como `[pendiente]` para siempre: su `done` estaba fijado a `false`, así que ejecutarlos no cambiaba la salida y el usuario los repitió buscando el avance | La secuencia solo lista pasos con traza (`/openspec-review`, `/coordinar`/`/implementar`, `/opsx-archive`); la verificación es advisory y la cubren la revisión y los gates del cierre más el CI, y la curación va en el commit de archivo. Un test fija la ausencia de los dos pasos | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `AGENTS.md` | este commit |
| 29-nov | Incidente | `/estado` solo mostraba cambios activos y, tras archivar, el usuario no encontraba los hechos | `--estado --historial` añade los archivados con `ESTADO = archivado`; sin el flag, una línea `ARCHIVADOS: N (último: …)` indica cuántos hay. Un test cubre el aviso y las filas | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `AGENTS.md` | este commit |
| 29-nov | Incidente | El coordinador archivó y escribió las filas de curación en el commit de archivo sin ejecutar `/curar` ni pedir aprobación | Las filas se proponen con `/curar` y se aprueban antes de archivar; el commit de archivo solo registra filas aprobadas o el «no hay nada que curar». Si el cambio ya está archivado, la revisión va con `/curar --semana` | `AGENTS.md` § Comandos, `.opencode/commands/curar.md` | este commit |
| 29-nov | Incidente | El escenario «fecha de liberación en el idioma activo» solo se comprobó en `es`; `gl`, `en` y `fr` miraban la etiqueta y el reviewer lo marcó PARCIAL | Todo escenario que mencione idioma se verifica en los cuatro locales con el valor formateado real (ICU), no con la etiqueta o la clave | `AGENTS.md` § Ramas y PR, `.opencode/agents/reviewer.md` | este commit |
| 29-nov | Propio | Un commit de tarea sin los trailers `Brief-*` era WARNING y el reviewer podía aprobarlo; el cauce quedaba sin huella auditable | El reviewer rechaza con `CAMBIOS NECESARIOS` (causa `brief`) cualquier commit de tarea posterior a la adopción sin `Brief-*`; el trailer se copia literal | `.opencode/agents/reviewer.md` y su espejo de `.agents/` | `af44631` |
| 30-nov | Incidente | La tanda pendiente de `/curar` solo vivía en la salida del comando; `/estado` no la veía y recomendaba `/opsx-propose` con la deuda abierta | `/curar` sin argumentos retoma la tanda anotada en `MEMORY.md` § Pendiente; `/estado` muestra `CURACIÓN: …` y, sin cambio activo, recomienda `/curar`. Un test cubre la línea y el comando | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `.opencode/commands/curar.md`, `AGENTS.md` | este commit |
| 30-nov | Incidente | Al cerrar la copia de revisión de 2.1–2.2 se ejecutó `git worktree remove` sin `worktree-deps.mjs unlink`; el junction de `front/node_modules` apuntaba al árbol principal y el borrado vació sus paquetes | El cierre de una copia/worktree ejecuta `worktree-deps.mjs unlink` antes de `git worktree remove` y comprueba que `front/node_modules` ya no es un enlace; si sigue, para y avisa | `AGENTS.md` § Ramas y PR, `.opencode/commands/revisar.md` | este commit |
| 30-nov | Incidente | El `Brief-Ficheros` de 1.2 no incluía los tres tests que construyen `AvailabilityResponse`; al añadir `unavailableUnits` el typecheck falló y hubo que tocarlos fuera del brief | Si el cambio toca un contrato, `Brief-Ficheros` incluye los test y fixtures que construyen el tipo afectado, o el implementer declara la desviación en el commit | `AGENTS.md` § Comandos, `.opencode/commands/implementar.md` | este commit |

## 3. Métricas

Las métricas se leen de la traza, no de un panel:

- tareas con test, con mutación roja y con formato;
- rondas de revisión por tarea y causa (`brief`, `regla`, `test`, `alcance`);
- paradas por permisos, colisiones, CI rojo o contexto;
- tiempo y coste por tarea, cuando el entorno lo expone.

## 4. Lo que no copiamos, y por qué

- **Un segundo harness en la v0.1.** OpenCode es el único soportado; los adaptadores quedan para después.
- **Herramientas de diagnóstico personal.** Sin consumidor en CI, se pudren.
- **Datos, dominios, rutas o decisiones del proyecto de origen.** Cada proyecto escribe su historia.
- **Un agente autónomo que cambie reglas.** El curador propone; el humano aprueba.

## 5. Cómo se mantiene

La cadencia y el alcance de `/curar` viven en `AGENTS.md` § Comandos. No hay un cron que cure: la comprobación periódica solo valida la documentación.
| 30-nov | Propio | Cada comando terminaba sin decir el siguiente paso; `/openspec-review` no dejaba traza y `--estado` volvía a recomendar la revisión | Todo comando del harness cierra ejecutando `--siguiente` (sin ejecutar la recomendación); la revisión de artefactos deja una fila `artefactos` en `## Revisiones` y `--estado` solo avanza con `APROBADO`; `--check` exige el marcador de cierre | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `.opencode/commands/coordinar.md`, `.opencode/commands/curar.md`, `.opencode/commands/implementar.md`, `.opencode/commands/openspec-review.md`, `.opencode/commands/revisar.md`, `AGENTS.md` | este commit |
| 30-nov | Incidente | `--siguiente` recomendaba `/coordinar` con el cambio revisado pero sin worktree; el coordinador se paraba en su paso 3 y el usuario no sabía cómo avanzar | La secuencia incluye `/preparar-carril <cambio> <bloque>` entre la revisión y la coordinación; `--estado` lo recomienda si falta el carril exacto del bloque y lo marca `[hecho]` cuando existe. El comando crea el worktree, enlaza dependencias, indexa y mueve la sesión | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `.opencode/commands/preparar-carril.md`, `AGENTS.md` | este commit |
| 30-nov | Incidente | El estado proponía preparar el carril del bloque 2 con el bloque 1 aún sin mergear; el siguiente carril debe salir de `main` actualizado | Si el carril del bloque anterior existe y no está mergeado en `main`, `--estado` deja `COMANDO: —` y `MOTIVO: mergea el bloque N`; con el carril mergeado recomienda `/preparar-carril` del siguiente | `scripts/docs-sync.mjs`, `scripts/docs-sync.test.mjs`, `AGENTS.md` | este commit |
