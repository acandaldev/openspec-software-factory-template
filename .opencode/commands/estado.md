---
description: "Muestra la tabla determinista de estado, la secuencia de comandos del usuario y el siguiente. Solo lectura; NO ejecuta la recomendación."
---

Resuelve el árbol principal de este repositorio con metadatos de Git, sin `cd` y sin asumir la profundidad del worktree: por ejemplo el primer campo `worktree` de `git worktree list --porcelain` o el directorio padre de `git rev-parse --git-common-dir`. Comprueba que existe `"<árbol-principal>/scripts/docs-sync.mjs"` y ejecuta desde el directorio actual `node "<árbol-principal>/scripts/docs-sync.mjs" --estado --canonical-status <flags>`, pasando los flags de `$ARGUMENTS` (`--self`, `--all`, `--lane <cambio> [bloque]`, `--json`, `--historial`, `--fetch`) como argumentos separados, sin concatenarlos. No cambies el directorio de trabajo.

En modo canónico, si la principal local del árbol principal va por detrás de `origin/<docs.mainBranch>`, no evalúa el estado con datos viejos: muestra `COMANDO: —` y el motivo `principal local desfasada: N commit(s) por detrás de origin/<rama>; ejecuta git pull --ff-only en el árbol principal`, y `--json` añade `freshness: { state: "stale-main", behind, remote }` de forma aditiva. Sin `--fetch` la comprobación refleja el último fetch; no hay fetch implícito.

Sin flags, dentro de un carril muestra solo ese carril (y el resto en `OTROS CARRILES` sin comando); en la rama principal configurada muestra todos. Devuelve stdout **literal**: no añadas, quites, interpretes ni reformatees nada, y no ejecutes el `COMANDO` recomendado ni la `SECUENCIA`.

La ejecución directa `node scripts/docs-sync.mjs --estado` sigue siendo local y no se redirige; `--plan`, `--siguiente`, `--decide` y `--cierre` tampoco cambian de motor ni de escritura. Si Git no resuelve el árbol principal, falta el motor o la ejecución falla, muestra el diagnóstico y para: no uses la copia del carril como fallback ni interpretes el estado por tu cuenta.
