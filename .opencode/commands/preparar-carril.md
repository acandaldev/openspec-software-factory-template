---
description: "Prepara el worktree del bloque: rama, dependencias e índice, y mueve la sesión"
---

Prepara el carril del bloque indicado. Es el único carril que puedes abrir en esta sesión; no cambies de cambio ni de bloque.

Argumentos: `$ARGUMENTS` (`<cambio> <bloque>`; ejemplo: `orden-listado-reservas 1`).

## 1. Comprobaciones (para si algo falla)

- `git status --porcelain` en la raíz debe estar vacío.
- `git fetch origin` y `git rev-list --left-right --count origin/main...main` debe devolver `0 0`.
- `node scripts/docs-sync.mjs --plan <cambio>` debe incluir el bloque con tareas pendientes y sus `deps` en `hecha`.
- No deben existir `feat/<cambio>-<bloque>` ni `paralelo/<cambio>-<bloque>`; si existen, no crees nada y usa `/coordinar <cambio> <bloque>`.
- No abras ningún otro carril.

## 2. Crear el carril

```bash
git worktree add "paralelo/<cambio>-<bloque>" -b "feat/<cambio>-<bloque>" main
node scripts/worktree-deps.mjs link "paralelo/<cambio>-<bloque>"
(cd "paralelo/<cambio>-<bloque>" && codegraph init . --yes)
```

Comprueba que `front/node_modules` existe en el worktree y que `git -C "paralelo/<cambio>-<bloque>" status --short` está limpio.

## 3. Mover la sesión

Mueve la sesión al worktree (`session_move` a `paralelo/<cambio>-<bloque>`). El coordinador y los subagentes deben trabajar allí; no implementes nada en `main`.

## Cierre

Ejecuta `node scripts/docs-sync.mjs --siguiente` y muestra su salida tal cual. Debe recomendar `/coordinar <cambio> <bloque>`. No ejecutes el comando recomendado.

<!-- cierre:siguiente -->
