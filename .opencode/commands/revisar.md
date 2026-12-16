---
description: "Revisa el código y tests de una tarea o bloque con el subagente reviewer según la matriz de AGENTS.md. NO revisa artefactos (eso es /openspec-review)."
---

Usa el subagente `reviewer` para auditar la implementación contra el cambio OpenSpec indicado.

Argumentos: `$ARGUMENTS` (ejemplo: `<cambio> 2.1-2.7` o `<cambio> 2.2`).

## Modelo de la revisión

Tabla única: `AGENTS.md` § Comandos («Modelo por nivel»). El nivel se toma del alcance más alto: si la revisión incluye una tarea `[HARD]`, todo el alcance se revisa con el modelo de `[HARD]`. El coordinador pasa el `model` explícito en la invocación; el defecto del agente es el de `[HARD]`, así que un olvido no degrada la revisión, pero NORMAL y `[FAST]` deben llevar su modelo explícito.

## Reglas para esta sesión principal (coordinador)

1. **Verifica el alcance y el modelo**:
   - Necesitas el nombre del cambio, el alcance (IDs de tarea) y la **rama del bloque** (`feat/<cambio>-<bloque>`); la base es `{{mainBranch}}`. Si falta alguno en `$ARGUMENTS` y no es inequívoco por el último mensaje de la conversación, sigue `automation.ambiguity`: con `"fail"` (defecto) lista los candidatos y para sin preguntar; con `"ask"` pregunta una vez antes de lanzar el subagente.
   - Invoca `reviewer` según `AGENTS.md` § Comandos («Modelo por nivel») para el nivel del alcance, pasando el `model` explícito.
2. **No revises ni cargues el diff en la sesión principal**:
   - No ejecutes `git diff`, tests ni leas las specs o archivos de código desde la sesión principal; todo ese trabajo debe ocurrir dentro de la sesión aislada de `reviewer`.
   - **Guarda determinista obligatoria del worktree:** antes de lanzar a `reviewer`, captura `git rev-parse HEAD` y `git status --porcelain` del worktree del carril. Al terminar la revisión, repite ambos comandos y compáralos con los valores iniciales; si `HEAD` o el estado del árbol cambiaron durante la revisión, invalida el veredicto, no registres filas ni commits y PARA indicando el cambio detectado.
3. **Crea la copia de revisión** (antes de invocar al subagente):
   - `git worktree add "{{reviewCopyDir}}/<cambio>-rev<bloque>" <commit revisado>` para congelar el estado y no leer un árbol que sigue avanzando, seguido de `node scripts/worktree-deps.mjs link "{{reviewCopyDir}}/<cambio>-rev<bloque>"` si el proyecto declara `worktree.sharedDirs`.
   - Si usas una herramienta de indexado (`codegraph`), inicialízala en la copia solo cuando el alcance supere **8 ficheros** o requiera buscar llamadores fuera del diff; en alcances de **≤8 ficheros**, pasa `git diff --stat {{mainBranch}}..<rama>` en el brief y el reviewer usará `grep`/`read`.
4. **Invoca al subagente `reviewer`** pasándole en el brief:
   - **Cambio**: `<cambio>`
   - **Alcance**: IDs de tarea (indicando cuáles son `[HARD]` y si es revisión `delta`).
   - **Rama y commits**: `feat/<cambio>-<bloque>`; el rango a revisar es `{{mainBranch}}..feat/<cambio>-<bloque>` (y el commit del delta si es `delta`), no el árbol.
   - **Diff**: `git diff --stat {{mainBranch}}..feat/<cambio>-<bloque>` (solo el stat).
   - **Desviaciones**: las declaradas por `implementer`; si no hay, «ninguna».
   - **Entorno y Modelo**: el modelo explícito de la tabla, para que lo incluya junto con el coste/tokens en la cabecera del informe (`Agente: ... | Coste: ...`).
   - **No repitas en el brief** los criterios de la tarea ni la spec (el protocolo de revisión y mutaciones vive en `.opencode/agents/reviewer.md`): `reviewer` los lee en la copia y el brief no se ablanda entre rondas. Pide explícitamente la **matriz escenario → evidencia** completa; sin ella, o con un escenario `NO CUBIERTO`/`NO VERIFICADO` sin aplazamiento, no es válido para `APROBADO`.
   - **Salidas del motor**: si el alcance documenta `/estado`, `--decide`, `--cierre` u otra salida, exige el stdout literal de una ejecución real y contrasta el documento es/en con ese literal; una descripción de memoria es `CAMBIOS NECESARIOS · causa: regla`.
   - **Pruebas**: pide solo el filtro de las clases tocadas; si el alcance incluye `e2e`, el brief declara si el spec necesita API/BD de pruebas y el coordinador la deja viva hasta cerrar la revisión; si no está viva, el escenario queda NO VERIFICADO y no se aprueba.
5. **Verifica el modelo del informe antes de aceptarlo**:
   - La línea `Agente: ...` del informe debe coincidir con el modelo que exige la matriz para el nivel del alcance. Si no coincide, la revisión **no es válida**: relánzala con el modelo correcto y no registres la fila.
6. **Salida y registro automático**:
   - No edites código ni artefactos: la revisión es de solo lectura.
   - Devuelve el informe de `reviewer` tal cual (con su `VEREDICTO`, línea `Agente: ... | Coste: ...`, tabla escenario → evidencia → estado y hallazgos), sin recortarlo. Si falta la matriz o algún escenario queda `NO CUBIERTO`/`NO VERIFICADO` sin tarea de aplazamiento, no registres `APROBADO`.
   - Urgencia sin cambio OpenSpec (`fix/<tema>`): no hay `tasks.md` ni sección `## Revisiones`; la traza de la revisión va **solo** en el commit `chore: registra revisión <tema>` con los mismos trailers `Review-*`. Si la urgencia toca un cambio existente, añade además su fila en el `## Revisiones` de ese cambio.
   - En el flujo con cambio, añade **siempre** una fila a la sección `## Revisiones` de `openspec/changes/<cambio>/tasks.md` con el alcance, el veredicto, el agente/modelo, el coste y la fecha y hora (`YYYY-MM-DD HH:mm`). Si la sección no existe, créala al final con la cabecera `| Alcance | Veredicto | Agente | Coste | Fecha y hora |`. No modifiques ninguna otra parte del archivo y no preguntes si hay que añadirla. Si el veredicto es `CAMBIOS NECESARIOS`, añade la causa en esa celda con el formato `CAMBIOS NECESARIOS · causa: <brief|regla|test|alcance>`: `brief` = la tarea o el brief no estaban claros; `regla` = una regla del harness se contradice o falta; `test` = el test no cubre lo que dice; `alcance` = el cambio se salió de lo pedido.
   - Si el alcance tocó `docs/` o se está cerrando el bloque antes de la PR, ejecuta `node scripts/docs-sync.mjs --check` en el carril (los índices compartidos `docs/index.md` y `MEMORY.md` solo se escriben en `{{mainBranch}}` tras el merge).
   - Copia la tabla de hallazgos del informe a `## Hallazgos` de `tasks.md` (créala antes de `## Revisiones` si no existe) con `| ID | Alcance | Severidad | Dónde | Disposición | Dueño | Ronda |`, una fila por hallazgo, con `Alcance` = el del brief y `Ronda` = 1 o `delta`. La `Disposición` la decides tú con § Triaje (`corregido`, `Ahora`, `Bloque N`, `Después` con destino o `Fuera` con motivo) y ninguna fila queda sin ella: un `WARNING` o `SUGGESTION` en el aire deja el veredicto en `CAMBIOS NECESARIOS`. Pregunta al usuario en bloque, una vez por ronda, solo si el hallazgo cambia alcance (partir o crear tarea), toca contrato (`AGENTS.md`, agente, comando, permisos, migración, API pública o significado de un requisito), la prioridad es ambigua o el arreglo obliga a rehacer trabajo ya escrito; el resto lo clasificas y firmas tú. La celda del veredicto lleva los contadores (`<n> C · <n> W · <n> S`).
   - Si el veredicto es **APROBADO**, haz commit **solo de esa fila** con el mensaje `chore: registra revisión <alcance>` —tras una línea en blanco lleva `Review-Veredicto`, `Review-Modelo`, `Review-Ronda` y `Review-Hallazgos` (contadores `0 C · 2 W · 1 S`), copiados del informe—. No empujes: el push es del bloque o de la PR; si el usuario lo pide, va a la **rama del bloque** y nunca a `{{mainBranch}}` si el alcance contiene código. Los cambios del alcance ya vienen en los commits de `implementer`. Si el árbol contiene cambios fuera del alcance, no commitees y avísalo.
   - Si el usuario pide empujar, espera el run de esa rama según `AGENTS.md`. Si falla por causas del cambio, pásale el log a `implementer` como brief, corrige y vuelve a empujar; no cierres la revisión con el run en rojo.
   - Si el veredicto es **CAMBIOS NECESARIOS**: añade y commitea la fila (`chore: registra revisión <alcance>` con los mismos trailers más `Review-Causa: <causa>`), no empujes por revisión y, **sin preguntar**, continúa en el `implementer` existente de la tarea con los hallazgos como brief, `CRITICAL` primero. Commitea; si el usuario pide push, empuja, espera el run y vuelve a invocar a `reviewer` sobre el rango nuevo.
   - **Tope de 3 rondas de corrección por alcance y parada por causa repetida, obligatorios.** Si tras la tercera sigue en `CAMBIOS NECESARIOS`, o si **dos rondas seguidas fallan con la misma `Review-Causa`**, para y muestra al usuario el veredicto, los hallazgos pendientes y qué se intentó en cada ronda; no lances otra sin autorización explícita del usuario en ese mismo turno, y anota cualquier desviación en `## Revisiones`. **No preguntes al usuario fuera de la lista cerrada** (solo triaje de alcance/contrato con opciones `Ahora | Bloque | Después | Fuera`, bloqueos reales o edición de contratos).
   - El criterio no cambia entre rondas: misma spec y mismo brief, más los hallazgos. No se ablanda para cerrar el bucle ni se añaden requisitos nuevos que la primera ronda no pidió.
   - **Al cerrar la revisión** (veredicto registrado), borra la copia: primero `node scripts/worktree-deps.mjs unlink "<ruta de la copia>"`, después `git worktree remove "<ruta de la copia>"` y `git worktree prune`. Antes de borrar, comprueba que los directorios compartidos de `worktree.sharedDirs` ya no son enlaces; si sigue alguno, para y avisa: el junction vaciaría el directorio del árbol principal. Si el comando se niega por ficheros «modificados», comprueba con `git -C "<ruta>" diff --quiet` (exit 0 = solo ruido de finales de línea) y usa `--force` solo en ese caso.

## Rama y PR

Sigue la política de `AGENTS.md` (§ Ramas y PR). El commit de la revisión va a la rama actual; nunca a `{{mainBranch}}` si el alcance contiene código.

## Cierre

Ejecuta en una sola llamada `node scripts/docs-sync.mjs --cierre [<cambio>] --comando "revisar <argumentos>" --estado-registro ejecutado [--autor "<nombre>"] --nota "<veredicto y ronda>"` (omite `<cambio>` solo en urgencias `fix/<tema>` sin cambio; usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin veredicto) y muestra `SIGUIENTE` y `MOTIVO` tal cual, sin ejecutar la recomendación.

<!-- cierre:siguiente -->
