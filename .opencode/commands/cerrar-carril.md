---
description: "Opcional (mantenimiento): cierra y retira físicamente el carril de un bloque ya mergeado sin esperar al siguiente bloque ni al archivo. NO mergea ni despliega."
---

Cierra físicamente el carril del bloque indicado cuando su PR ya está mergeada en la rama principal. Es un comando **opcional de mantenimiento**; en el flujo habitual, `/coordinar` retira automáticamente los carriles anteriores ya mergeados al abrir el siguiente bloque, y `/curar` / el cierre previo a `/opsx-archive` retiran el último con `worktree-deps.mjs close <cambio>`. No hace merge, no borra ramas remotas y no lanza despliegues.

Argumentos: `$ARGUMENTS` (`<cambio> <bloque>`; ejemplo: `notas 1`).

## 1. Mover la sesión a la raíz

Si la sesión sigue dentro de `paralelo/<cambio>-<bloque>`, muévela primero al árbol principal del repositorio (`session_move` a la raíz). Un proceso situado dentro del worktree impide que el sistema operativo borre el directorio.

## 2. Cerrar y retirar el carril (script determinista)

Ejecuta desde la raíz del repositorio:

```bash
node scripts/worktree-deps.mjs close "<cambio>" "<bloque>"
```

El script verifica antes de tocar nada:
- que `feat/<cambio>-<bloque>` es ancestro real de la rama principal (`git merge-base --is-ancestor`, rechazando ramas sin mergear o mergeadas con squash);
- que no queda una PR abierta para esa rama (si `gh` está disponible);
- que el worktree está limpio y sin commits pendientes;
- que tras `unlink` (incluido `codegraph uninit --force`) no sobrevive ningún enlace simbólico o *junction* dentro del worktree antes de ejecutar `git worktree remove`, `git worktree prune` y borrar la rama local tras verificar el ancestro; `git pull --ff-only` solo se ejecuta si la sesión está en la rama principal.

Si el script falla, **no intentes forzar el borrado** (`--force`, `rm -rf` ni `git branch -D`): muestra el error y para.

## Cierre

1. Registra el cierre en `openspec/changes/<cambio>/comandos.md`:
   `node scripts/docs-sync.mjs --registra <cambio> --comando "cerrar-carril <cambio> <bloque>" --estado-registro ejecutado --origen <usuario|propuesto> [--autor "<nombre>"] --nota "carril <bloque> retirado"`
   Usa `--estado-registro bloqueado --nota "<motivo>"` si paras sin retirar el carril. Si el comando llegó desde una recomendación de `--siguiente`, la fila `pendiente` ya existe y esta llamada la actualiza; no la dupliques.
2. Ejecuta `node scripts/docs-sync.mjs --siguiente`, registra su `SIGUIENTE` como `pendiente` con `--origen propuesto --nota "<MOTIVO>"` (si es `—`, no registres nada) y muestra la salida tal cual. No ejecutes el comando recomendado.

<!-- cierre:siguiente -->
