---
description: "Muestra la tabla determinista de estado, la secuencia de comandos del usuario y el siguiente. Solo lectura; NO ejecuta la recomendación."
---

Ejecuta `node scripts/docs-sync.mjs --estado` (pasa tal cual los flags que pida el usuario en `$ARGUMENTS`: `--self`, `--all`, `--lane <cambio> [bloque]`, `--json`, `--historial` o `--fetch`) y devuelve su salida **tal cual**. Sin flags, dentro de un carril muestra solo ese carril (y el resto en `OTROS CARRILES` sin comando); en la rama principal muestra todos. No añadas, quites ni reformatees nada. No ejecutes el `COMANDO` recomendado ni la `SECUENCIA`: solo los muestras.

Si el script falla, muestra el error y para. No interpretes el estado por tu cuenta ni consultes otras fuentes.
