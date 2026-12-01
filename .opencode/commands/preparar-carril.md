---
description: "Prepara el worktree del bloque: rama, dependencias e índice, y mueve la sesión. NO implementa ni revisa."
---

Prepara el carril del bloque indicado. Es el único carril que puedes abrir en esta sesión; no cambies de cambio ni de bloque.

Argumentos: `$ARGUMENTS` (`<cambio> <bloque>`; ejemplo: `notas 1`).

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
if command -v codegraph >/dev/null 2>&1; then
  (cd "paralelo/<cambio>-<bloque>" && codegraph init . --yes)
else
  echo "codegraph no instalado: se omite el índice"
fi
```

Comprueba que `git -C "paralelo/<cambio>-<bloque>" status --short` está limpio. Si `worktree-deps.mjs link` avisó de un lockfile distinto o de un directorio sin enlazar, para: el worktree no está listo.

## 3. Mover la sesión

Mueve la sesión al worktree (`session_move` a `paralelo/<cambio>-<bloque>`). El coordinador y los subagentes deben trabajar allí; no implementes nada en `main`.

## Cierre

1. Registra el cierre en `openspec/changes/<cambio>/comandos.md`:
   `node scripts/docs-sync.mjs --registra <cambio> --comando "preparar-carril <cambio> <bloque>" --estado-registro ejecutado --origen <usuario|propuesto> --nota "carril <bloque>"`
   Usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin crear el carril.
2. Ejecuta `node scripts/docs-sync.mjs --siguiente`, registra su `SIGUIENTE` como `pendiente` con `--origen propuesto --nota "<MOTIVO>"` (si es `—`, no registres nada) y muestra la salida tal cual. Debe recomendar `/coordinar <cambio> <bloque>`. No ejecutes el comando recomendado.

<!-- cierre:siguiente -->
