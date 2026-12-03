---
description: "Opcional (mantenimiento): prepara el worktree de un bloque por separado con validación determinista y rollback. En el flujo habitual /coordinar ya abre el carril automáticamente."
---

Prepara el carril del bloque indicado desde el árbol principal del repositorio. Es un comando **opcional de mantenimiento** para preparar un worktree sin arrancar tareas; en el flujo habitual, `/coordinar` ya ejecuta `worktree-deps.mjs open` automáticamente. Es el único carril que puedes abrir en esta sesión; no cambies de cambio ni de bloque.

Argumentos: `$ARGUMENTS` (`<cambio> <bloque>`; ejemplo: `notas 1`).

## 1. Asegurar raíz del repositorio

Si la sesión está dentro de otro worktree, muévela primero a la raíz del repositorio principal.

## 2. Abrir el carril (script determinista con rollback)

Ejecuta desde la raíz del repositorio:

```bash
node scripts/worktree-deps.mjs open "<cambio>" "<bloque>"
```

El script comprueba en código que el árbol principal es la raíz real y está limpio, sincroniza `docs.mainBranch` con `--ff-only` si está detrás de `origin` (y rechaza si está delante), verifica que la revisión `artefactos` está en `APROBADO`, que `docs-sync --plan` tiene tareas listas en el bloque, que los bloques anteriores están hechos y mergeados (retirando automáticamente sus carriles mergeados y limpios si aún seguían abiertos), y que el carril aún no existe. Después crea `paralelo/<cambio>-<bloque>` (`feat/<cambio>-<bloque>`), enlaza `worktree.sharedDirs` en modo `--strict` e indexa con CodeGraph solo si está instalado (`command -v codegraph`); si cualquier paso posterior a `git worktree add` falla, deshace enlaces, worktree y rama automáticamente.

Si el script devuelve error, **para y muéstralo**: no crees la rama ni el worktree a mano.

## 3. Mover la sesión

Mueve la sesión al worktree (`session_move` a `paralelo/<cambio>-<bloque>`). El coordinador y los subagentes deben trabajar allí; no implementes nada en la rama principal.

## Cierre

1. Registra el cierre en `openspec/changes/<cambio>/comandos.md`:
   `node scripts/docs-sync.mjs --registra <cambio> --comando "preparar-carril <cambio> <bloque>" --estado-registro ejecutado --origen <usuario|propuesto> [--autor "<nombre>"] --nota "carril <bloque>"`
   Usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin crear el carril. Si el comando llegó desde una recomendación de `--siguiente`, la fila `pendiente` ya existe y esta llamada la actualiza; no la dupliques.
2. Ejecuta `node scripts/docs-sync.mjs --siguiente`, registra su `SIGUIENTE` como `pendiente` con `--origen propuesto --nota "<MOTIVO>"` (si es `—`, no registres nada) y muestra la salida tal cual. Debe recomendar `/coordinar <cambio> <bloque>` (o `/coordinar <cambio> <tarea>` si empieza por `[HARD]`). No ejecutes el comando recomendado.

<!-- cierre:siguiente -->
