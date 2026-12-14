// Regresión del archivado de trazas en tasks-history.md. El script se ejecuta como
// proceso hijo sobre un proyecto mínimo en un directorio temporal: docs-sync.mjs es
// un script con efectos al importarse, así que no se puede cargar como módulo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readArtifactGate } from "./artifact-review.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "docs-sync.mjs");
const READER = path.join(HERE, "artifact-review.mjs");
const CHANGE = "cambio-prueba";

const LONG_RESULT = `texto de resultado muy largo ${"que se repite ".repeat(40)}`.trim();

const TASKS_MD = `# Tareas

- [x] 9.9 Tarea con traza larga — [Agente: Test/Modelo (high) | Coste: ~1k tok] — Resultado: ${LONG_RESULT}
`;

// Formato canónico que escribe `renderHistoryFile`. El cuerpo de 1.1 contiene un
// `## Otra sección` que no debe truncarlo.
const CANONICAL_HISTORY = `<!-- generado/actualizado por scripts/docs-sync.mjs; archivo histórico fuera del contexto por defecto -->

# Historial detallado de tareas (\`${CHANGE}\`)

Este archivo conserva las crónicas completas (\`Resultado\`, deltas y notas extensas de revisión) extraídas de \`tasks.md\` para mantener ligero el contexto de los agentes.

### 1.1

cuerpo de la tarea 1.1

## Otra sección

contenido que debe seguir ahí

### 1.2

cuerpo de la tarea 1.2

## Notas de revisión archivadas

nota archivada de revisión
`;

const DUPLICATED_HISTORY = `### 1.1

primera sección

### 1.1

segunda sección con el mismo id
`;

async function makeProject(history) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-test-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  const changeDir = path.join(root, "openspec", "changes", CHANGE);
  await mkdir(changeDir, { recursive: true });

  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  await writeFile(
    path.join(root, "docs", "guia.md"),
    "---\ntype: guia\n---\n\n# Guía\n",
    "utf8",
  );
  await writeFile(path.join(root, "MEMORY.md"), "# Memoria\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(path.join(changeDir, "tasks.md"), TASKS_MD, "utf8");
  await writeFile(path.join(changeDir, "tasks-history.md"), history, "utf8");
  await writeFile(
    path.join(changeDir, "comandos.md"),
    "# Comandos\n\n| ID | Fecha y hora | Comando | Estado | Origen | Nota |\n|---|---|---|---|---|---|\n| C1 | 2026-01-01 00:00 | /opsx-propose | ejecutado | usuario | — |\n",
    "utf8",
  );
  return {
    root,
    tasks: path.join(changeDir, "tasks.md"),
    history: path.join(changeDir, "tasks-history.md"),
  };
}

function runSync(root) {
  // Los proyectos temporales no son repositorios Git: el motor debe tratarlos
  // como un main aislado. Se neutraliza GITHUB_REF_NAME para que el CI de una PR
  // (rama feat/...) no los degrade a rama secundaria y omita docs/index.md.
  return spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_REF_NAME: "" },
  });
}

test("render → parse → render es byte a byte idéntico", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  assert.equal(runSync(project.root).status, 0);
  const first = await readFile(project.history, "utf8");

  // Segundo pase con el mismo estado de tasks.md que en el primero: la traza ya
  // archivada se vuelve a parsear y reescribir, y el resultado no debe cambiar.
  await writeFile(project.tasks, TASKS_MD, "utf8");
  assert.equal(runSync(project.root).status, 0);
  const second = await readFile(project.history, "utf8");

  assert.equal(second, first);
  assert.ok(first.includes("### 9.9"), "la traza nueva se archiva");
});

test("un cuerpo con '## Otra sección' no se trunca", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  assert.equal(runSync(project.root).status, 0);
  const history = await readFile(project.history, "utf8");

  assert.ok(history.includes("## Otra sección"), "conserva el encabezado del cuerpo");
  assert.ok(history.includes("contenido que debe seguir ahí"), "conserva el texto posterior");
  assert.ok(history.includes("cuerpo de la tarea 1.2"), "conserva la sección siguiente");
  assert.ok(history.includes("nota archivada de revisión"), "conserva las notas de revisión");
});

test("aborta sin escribir si hay menos secciones parseadas que encabezados", async () => {
  const project = await makeProject(DUPLICATED_HISTORY);
  const result = runSync(project.root);

  assert.equal(result.status, 1, "el script falla en lugar de escribir a ciegas");
  assert.match(result.stderr, /aborta sin escribir/);
  assert.equal(await readFile(project.history, "utf8"), DUPLICATED_HISTORY);
  assert.equal(await readFile(project.tasks, "utf8"), TASKS_MD);
});

test("ejecutar dos veces es idempotente", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  assert.equal(runSync(project.root).status, 0);
  const historyOnce = await readFile(project.history, "utf8");
  const tasksOnce = await readFile(project.tasks, "utf8");

  assert.equal(runSync(project.root).status, 0);
  assert.equal(await readFile(project.history, "utf8"), historyOnce);
  assert.equal(await readFile(project.tasks, "utf8"), tasksOnce);
});

test("docs-sync no escribe los índices compartidos fuera de main", async () => {
  const root = await makeEstadoProjectNuevo();
  await writeFile(path.join(root, "docs", "nueva.md"), "---\ntype: guia\n---\n\n# Nueva\n", "utf8");
  const tasksPath = path.join(root, "openspec", "changes", "nuevo", "tasks.md");
  await writeFile(
    tasksPath,
    (await readFile(tasksPath, "utf8")).replace("- [ ] 1.1", "- [x] 1.1"),
    "utf8",
  );
  assert.equal(
    spawnSync("git", ["checkout", "-b", "feat/nuevo-1"], { cwd: root, encoding: "utf8" }).status,
    0,
  );

  const laneRun = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs")],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(laneRun.status, 0, laneRun.stderr);
  assert.match(laneRun.stdout, /no se escribe/);
  assert.equal(await readFile(path.join(root, "docs", "index.md"), "utf8").catch(() => ""), "");
  assert.match(await readFile(path.join(root, "MEMORY.md"), "utf8"), /\| `nuevo` \| 0\/2 \|/);

  assert.equal(
    spawnSync("git", ["checkout", "main"], { cwd: root, encoding: "utf8" }).status,
    0,
  );
  const mainRun = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs")],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(mainRun.status, 0, mainRun.stderr);
  assert.match(await readFile(path.join(root, "docs", "index.md"), "utf8"), /nueva\.md/);
  assert.match(await readFile(path.join(root, "MEMORY.md"), "utf8"), /\| `nuevo` \| 1\/2 \|/);
});

test("lee excludedDirs y límites desde harness.config.json", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await mkdir(path.join(project.root, "docs", "privado"), { recursive: true });
  await writeFile(
    path.join(project.root, "docs", "privado", "sin-frontmatter.md"),
    "# Sin frontmatter pero excluido\n",
    "utf8",
  );
  await writeFile(
    path.join(project.root, "harness.config.json"),
    JSON.stringify({
      docs: {
        excludedDirs: { privado: "carpeta de prueba excluida" },
        limits: { memoryMaxLines: 1 },
      },
    }),
    "utf8",
  );
  await writeFile(path.join(project.root, "MEMORY.md"), "# Memoria\n\nlínea extra\n", "utf8");

  const result = runSync(project.root);
  assert.equal(result.status, 0);
  const index = await readFile(path.join(project.root, "docs", "index.md"), "utf8");
  assert.ok(index.includes("- `privado/` — carpeta de prueba excluida."));
  assert.ok(!index.includes("sin-frontmatter.md"));
  assert.match(result.stderr, /orientación: ≤1 líneas/);
});

// ------------------------------------------------------------------ --plan

const PLAN_TASKS = `# Tareas

## 1. Fundamentos

- [x] 1.1 Base
- [x] 1.2 Encima de 1.1

## 2. Datos

- [ ] 2.1 Primera del bloque
- [ ] 2.2 dep: 1.2
- [ ] 2.3
`;

function runPlan(root, change = CHANGE) {
  return spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--plan", change],
    { cwd: root, encoding: "utf8" },
  );
}

test("--plan emite tareas, dependencias y las siguientes", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(project.tasks, PLAN_TASKS, "utf8");

  const result = runPlan(project.root);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);

  assert.equal(plan.cambio, CHANGE);
  assert.equal(plan.tareas.length, 5);
  assert.equal(plan.bloques.length, 2);

  const byId = new Map(plan.tareas.map((t) => [t.id, t]));
  assert.equal(byId.get("1.2").bloque, 1);
  assert.equal(byId.get("1.2").estado, "hecha");
  assert.deepEqual(byId.get("1.2").deps, ["1.1"], "dependencia implícita del bloque");
  assert.deepEqual(byId.get("2.2").deps, ["1.2", "2.1"], "explícita + implícita");
  assert.deepEqual(
    plan.siguientes.map((t) => t.id),
    ["2.1"],
    "solo la primera pendiente del bloque está lista",
  );
});

test("--plan falla con un ciclo o con una dependencia inexistente", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 dep: 1.2\n- [ ] 1.2 dep: 1.1\n",
    "utf8",
  );
  const cycle = runPlan(project.root);
  assert.equal(cycle.status, 1);
  assert.match(cycle.stderr, /ciclo/);

  await writeFile(project.tasks, "# Tareas\n\n## 1. A\n\n- [ ] 1.1 dep: 9.9\n", "utf8");
  const missing = runPlan(project.root);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no existe/);
});

test("--plan parsea Entrega y Dominios, calcula dependeDeBloques y emite avisos de umbral", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  const richPlan = [
    "# Tareas",
    "",
    "## 1. Núcleo",
    "> Entrega: modelo y persistencia · Dominios: migraciones, Program.cs",
    "",
    "- [x] 1.1 [HARD] Esquema",
    "- [ ] 1.2 Servicio",
    "",
    "## 2. Panel",
    "> Entrega: vista del panel · Dominios: front-admin, i18n",
    "",
    "- [ ] 2.1 Cliente dep: 1.2",
    "- [ ] 2.2 Tabla",
    "- [ ] 2.3 Filtros",
    "- [ ] 2.4 Detalle",
    "- [ ] 2.5 Acciones",
    "- [ ] 2.6 Exportación",
    "- [ ] 2.7 [FAST] Docs",
    "",
    "## 3. Suelta",
    "",
    "- [ ] 3.1 [FAST] Retoque dep: 2.7",
    "",
  ].join("\n");
  await writeFile(project.tasks, richPlan, "utf8");

  const result = runPlan(project.root);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);

  assert.equal(plan.bloques[0].entrega, "modelo y persistencia");
  assert.deepEqual(plan.bloques[0].dominios, ["migraciones", "Program.cs"]);
  assert.equal(plan.bloques[0].totalTareas, 2);
  assert.equal(plan.bloques[0].tareasRevisionBloque, 1);
  assert.deepEqual(plan.bloques[0].dependeDeBloques, []);

  assert.deepEqual(plan.bloques[1].dependeDeBloques, [1]);
  assert.equal(plan.bloques[1].totalTareas, 7);
  assert.equal(plan.bloques[1].tareasRevisionBloque, 7);

  assert.deepEqual(plan.bloques[2].dependeDeBloques, [2]);
  assert.ok(
    plan.avisos.some((w) => w.includes("bloque 2: 7 tareas NORMAL/[FAST]")),
    `faltó aviso de umbral NORMAL/[FAST]: ${JSON.stringify(plan.avisos)}`,
  );
  assert.ok(
    plan.avisos.some((w) => w.includes("bloque 3: falta '> Entrega:")),
    `faltó aviso de metadatos en bloque 3: ${JSON.stringify(plan.avisos)}`,
  );
  assert.ok(
    plan.avisos.some((w) => w.includes("bloque 3: micro-bloque de 1 sola tarea [FAST]")),
    `faltó aviso de micro-bloque: ${JSON.stringify(plan.avisos)}`,
  );
});

test("--plan falla ante dependencia invertida entre bloques, bloque vacío o repetido", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Base dep: 2.1\n\n## 2. B\n\n- [ ] 2.1 Futuro\n",
    "utf8",
  );
  const inverted = runPlan(project.root);
  assert.equal(inverted.status, 1);
  assert.match(inverted.stderr, /dependencia invertida entre bloques: 1\.1 \(bloque 1\) depende de 2\.1 \(bloque 2\)/);

  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. Vacío\n\n## 2. Con tarea\n\n- [ ] 2.1 Ok\n",
    "utf8",
  );
  const empty = runPlan(project.root);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /bloque vacío sin tareas: ## 1\./);

  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Uno\n\n## 1. Duplicado\n\n- [ ] 1.2 Dos\n",
    "utf8",
  );
  const duplicated = runPlan(project.root);
  assert.equal(duplicated.status, 1);
  assert.match(duplicated.stderr, /bloque repetido: ## 1\./);
});

// ------------------------------------------------------------------ --estado
// `--estado` alinea la tabla y la secuencia con espacios; las aserciones
// comparan con un solo espacio para no depender del ancho de las columnas.
const normalizeEstado = (stdout) => stdout.replace(/ {2,}/g, " ");


const ESTADO_MEMORY = `# Memoria

| Cambio | Hechas/Total | Estado |
|---|---|---|
| \`completo\` | 2/2 | cerrado |
| \`pendiente\` | 1/3 | en curso |
`;

async function makeEstadoProject() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes", "completo"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes", "pendiente"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  await cp(READER, path.join(root, "scripts", "artifact-review.mjs"));
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "MEMORY.md"), ESTADO_MEMORY, "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(
    path.join(root, "openspec", "changes", "completo", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n- [x] 1.2 Hecha\n\n## Revisiones\n\n| Alcance | Veredicto | Agente | Coste | Fecha y hora |\n|---|---|---|---|---|\n| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |\n",
    "utf8",
  );
  await writeFile(
    path.join(root, "openspec", "changes", "pendiente", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n\n## 2. B\n\n- [ ] 2.1 Pendiente\n- [ ] 2.2 Pendiente\n",
    "utf8",
  );
  await mkdir(path.join(root, "openspec", "changes", "archive", "2026-11-01-viejo"), { recursive: true });
  await writeFile(
    path.join(root, "openspec", "changes", "archive", "2026-11-01-viejo", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n- [x] 1.2 Hecha\n",
    "utf8",
  );
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

test("--estado emite la tabla fija y manda archivar el cambio completo", async () => {
  const root = await makeEstadoProject();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^\| CAMBIO \| TAREAS \| BLOQUE \| CARRIL \| PR \| CI \| ESTADO \| MOTIVO \|$/m);
  assert.match(out, /^\|(?:-+\|){8}$/m);
  assert.match(out, /\| `completo` \| 2\/2 \| 1 \| — \| — \| — \| completo \| — \|/);
  assert.match(out, /\| `pendiente` \| 1\/3 \| 2 \| — \| — \| — \| listo \| — \|/);
  assert.match(out, /^COMANDO: \/opsx-archive completo$/m);
  assert.match(out, /^MOTIVO: todas las tareas están hechas$/m);
  assert.match(out, /^SECUENCIA completo · 2\/2$/m);
  assert.match(out, /^\[hecho\] \/openspec-review completo$/m);
  assert.match(out, /^\[hecho\] \/coordinar completo 1$/m);
  assert.match(out, /^\[siguiente\] \/opsx-archive completo$/m);
  assert.ok(!out.includes("/preparar-carril"), "preparar-carril no aparece en el camino feliz");
  assert.ok(!out.includes("/cerrar-carril"), "cerrar-carril no aparece en el camino feliz");
  assert.ok(!out.includes("/opsx-verify"), "verify no deja traza y no debe aparecer");
  assert.ok(!out.includes("/curar"), "curar se registra en el commit de archivo y no debe aparecer");
});

test("--estado cierra la tabla Markdown con línea en blanco y envuelve el pie en bloque text", async () => {
  const root = await makeEstadoProject();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("|\n\n```text\nCOMANDO: "), result.stdout);
  assert.ok(result.stdout.endsWith("\n```\n"), result.stdout);
});

test("--estado no archiva un cambio completo sin la revisión de artefactos aprobada", async () => {
  const root = await makeEstadoProject();
  const tasks = "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n- [x] 1.2 Hecha\n";
  await writeFile(path.join(root, "openspec", "changes", "completo", "tasks.md"), tasks, "utf8");
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(normalizeEstado(result.stdout), /^COMANDO: \/openspec-review completo$/m);
  assert.match(normalizeEstado(result.stdout), /^MOTIVO: artefactos sin revisar$/m);
  assert.match(normalizeEstado(result.stdout), /^\[siguiente\] \/openspec-review completo$/m);
  assert.match(normalizeEstado(result.stdout), /^\[pendiente\] \/opsx-archive completo$/m);
});

test("--estado conserva los bloques cerrados y marca el siguiente del bloque en curso", async () => {
  const root = await makeEstadoProject();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [x] 1.1 Hecha",
    "",
    "## 2. B",
    "",
    "- [ ] 2.1 Pendiente",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "pendiente", "tasks.md"), tasks, "utf8");
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);
  assert.match(out, /^SECUENCIA pendiente · 1\/2$/m);
  assert.match(out, /^\[hecho\] \/coordinar pendiente 1$/m);
  assert.match(out, /^\[siguiente\] \/coordinar pendiente 2$/m);
  assert.match(out, /^\[pendiente\] \/opsx-archive pendiente$/m);
});

test("--estado resume los archivados y --historial los pinta", async () => {
  const root = await makeEstadoProject();
  const estado = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(estado.status, 0, estado.stderr);
  assert.match(
    normalizeEstado(estado.stdout),
    /^ARCHIVADOS: 1 \(último: 2026-11-01-viejo\) — usa --historial para verlos$/m,
  );

  const historial = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado", "--historial"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(historial.status, 0, historial.stderr);
  assert.match(
    normalizeEstado(historial.stdout),
    /\| `2026-11-01-viejo` \| 2\/2 \| 1 \| — \| — \| — \| archivado \| — \|/,
  );
  assert.ok(!historial.stdout.includes("ARCHIVADOS:"));
});

async function makeEstadoProjectSoloCura() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-cura-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  await cp(READER, path.join(root, "scripts", "artifact-review.mjs"));
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n## Pendiente\n\n- **Curación**: 2 filas pendientes (guard, fixtures); ejecuta `/curar`.\n",
    "utf8",
  );
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

test("--estado recomienda /curar cuando solo hay curación pendiente", async () => {
  const root = await makeEstadoProjectSoloCura();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(normalizeEstado(result.stdout), /^COMANDO: \/curar$/m);
  assert.match(
    result.stdout,
    /^CURACIÓN: 2 filas pendientes \(guard, fixtures\); ejecuta `\/curar`\.$/m,
  );
});

async function makeEstadoProjectNuevo() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-nuevo-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes", "nuevo"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  await cp(READER, path.join(root, "scripts", "artifact-review.mjs"));
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n| Cambio | Hechas/Total | Estado |\n|---|---|---|\n| `nuevo` | 0/2 | en curso |\n",
    "utf8",
  );
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(
    path.join(root, "openspec", "changes", "nuevo", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Pendiente\n- [ ] 1.2 Pendiente\n",
    "utf8",
  );
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "README.md"), "# Prueba\n", "utf8");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "init"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

test("--estado propone revisar los artefactos antes de coordinar un cambio sin empezar", async () => {
  const root = await makeEstadoProjectNuevo();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: \/openspec-review nuevo$/m);
  assert.match(out, /^SECUENCIA nuevo · 0\/2$/m);
  assert.match(out, /^\[siguiente\] \/openspec-review nuevo$/m);
  assert.match(out, /^\[pendiente\] \/coordinar nuevo 1$/m);
});

async function makeEstadoProjectRevisado(verdict) {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [ ] 1.1 Pendiente",
    "- [ ] 1.2 Pendiente",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    `| artefactos | ${verdict} | Test/Modelo | ~1k tok | 2026-11-30 12:00 |`,
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  return root;
}

test("--estado avanza directamente a coordinar cuando la revisión está aprobada aunque falte el worktree", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO · 3 warnings");
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: \/coordinar nuevo 1$/m);
  assert.match(out, /^MOTIVO: siguiente tarea lista del bloque 1 \(abrirá el carril\)$/m);
  assert.match(out, /^\[hecho\] \/openspec-review nuevo$/m);
  assert.match(out, /^\[siguiente\] \/coordinar nuevo 1$/m);
  assert.match(out, /^\[pendiente\] \/opsx-archive nuevo$/m);
  assert.doesNotMatch(out, /\/preparar-carril/);
  assert.doesNotMatch(out, /\/cerrar-carril/);
});

test("--estado mantiene coordinar sin aviso de apertura cuando el carril del bloque ya existe", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  spawnSync("git", ["branch", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: \/coordinar nuevo 1$/m);
  assert.match(out, /^MOTIVO: siguiente tarea lista del bloque 1$/m);
  assert.match(out, /^\[siguiente\] \/coordinar nuevo 1$/m);
});

test("--estado mantiene la revisión cuando el veredicto es CAMBIOS NECESARIOS", async () => {
  const root = await makeEstadoProjectRevisado("CAMBIOS NECESARIOS · causa: cobertura");
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: \/openspec-review nuevo$/m);
  assert.match(out, /^\[siguiente\] \/openspec-review nuevo$/m);
});

test("--siguiente imprime el comando y el motivo sin la tabla", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "SIGUIENTE: /coordinar nuevo 1\nMOTIVO: siguiente tarea lista del bloque 1 (abrirá el carril)\n",
  );
});

test("--siguiente recomienda coordinar cuando el carril ya existe", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  spawnSync("git", ["branch", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "SIGUIENTE: /coordinar nuevo 1\nMOTIVO: siguiente tarea lista del bloque 1\n",
  );
});

test("--estado y --siguiente marcan esperando y leen tasks.md de origin en un carril solo remoto", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "base"],
    { cwd: root, encoding: "utf8" },
  );
  const mainSha = spawnSync("git", ["rev-parse", "main"], { cwd: root, encoding: "utf8" }).stdout.trim();
  assert.equal(
    spawnSync("git", ["update-ref", "refs/remotes/origin/main", mainSha], { cwd: root, encoding: "utf8" }).status,
    0,
  );
  assert.equal(
    spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: root, encoding: "utf8" }).status,
    0,
  );
  const tasksPath = path.join(root, "openspec", "changes", "nuevo", "tasks.md");
  await writeFile(
    tasksPath,
    (await readFile(tasksPath, "utf8")).replace("- [ ] 1.1", "- [x] 1.1"),
    "utf8",
  );
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=other@example.test", "-c", "user.name=Other", "commit", "-m", "avance remoto"],
    { cwd: root, encoding: "utf8" },
  );
  const remoteSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  assert.equal(
    spawnSync("git", ["update-ref", "refs/remotes/origin/feat/nuevo-1", remoteSha], {
      cwd: root,
      encoding: "utf8",
    }).status,
    0,
  );
  assert.equal(spawnSync("git", ["switch", "main"], { cwd: root, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["branch", "-D", "feat/nuevo-1"], { cwd: root, encoding: "utf8" }).status, 0);

  const siguiente = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(siguiente.status, 0, siguiente.stderr);
  assert.equal(
    siguiente.stdout,
    "SIGUIENTE: —\nMOTIVO: carril remoto en origin (otro clon)\n",
  );

  const estado = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(estado.status, 0, estado.stderr);
  assert.match(
    normalizeEstado(estado.stdout),
    /\| `nuevo` \| 1\/2 \| 1 \| `feat\/nuevo-1` \| .* \| esperando \| carril remoto en origin \(otro clon\) \|/,
  );
});

async function makeEstadoProjectVacio() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-vacio-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  await cp(READER, path.join(root, "scripts", "artifact-review.mjs"));
  await writeFile(path.join(root, "MEMORY.md"), "# Memoria\n", "utf8");
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

test("--siguiente recomienda /curar con una tanda pendiente y /opsx-propose sin cambios", async () => {
  const cura = await makeEstadoProjectSoloCura();
  const conCura = spawnSync(
    process.execPath,
    [path.join(cura, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: cura, encoding: "utf8" },
  );
  assert.equal(conCura.status, 0, conCura.stderr);
  assert.equal(
    conCura.stdout,
    "SIGUIENTE: /curar\nMOTIVO: hay una tanda de curación pendiente en MEMORY.md\n",
  );

  const vacio = await makeEstadoProjectVacio();
  const sinCambios = spawnSync(
    process.execPath,
    [path.join(vacio, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: vacio, encoding: "utf8" },
  );
  assert.equal(sinCambios.status, 0, sinCambios.stderr);
  assert.equal(
    sinCambios.stdout,
    'SIGUIENTE: /opsx-propose "<descripción>"\nMOTIVO: no hay ningún cambio activo\n',
  );
});

test("los comandos del harness declaran el cierre con --siguiente", async () => {
  const root = path.resolve(HERE, "..");
  for (const name of [
    "coordinar.md",
    "curar.md",
    "openspec-review.md",
    "revisar.md",
  ]) {
    const text = await readFile(path.join(root, ".opencode", "commands", name), "utf8");
    assert.match(text, /<!-- cierre:siguiente -->/, `${name} no declara el cierre`);
    assert.match(text, /--cierre/, `${name} no usa --cierre en una sola llamada`);
  }
});

async function makeEstadoProjectBloque2() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [x] 1.1 Hecha",
    "",
    "## 2. B",
    "",
    "- [ ] 2.1 Pendiente",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "rama.txt"), "x\n", "utf8");
  spawnSync("git", ["add", "rama.txt"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "rama"],
    { cwd: root, encoding: "utf8" },
  );
  spawnSync("git", ["switch", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

test("--estado pasa a mergear si el carril anterior no está mergeado", async () => {
  const root = await makeEstadoProjectBloque2();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: —$/m);
  assert.match(out, /\| `nuevo` \| 1\/2 \| 2 \| .* \| mergear \| mergea el bloque 1 \|/);
  assert.match(out, /^\[hecho\] \/coordinar nuevo 1$/m);
  assert.match(out, /^\[siguiente\] mergear bloque 1$/m);
  assert.match(out, /^\[pendiente\] \/coordinar nuevo 2$/m);
});

test("--estado avanza directamente a coordinar el bloque siguiente cuando el carril anterior está mergeado", async () => {
  const root = await makeEstadoProjectBloque2();
  const lane1 = path.join(root, "paralelo", "nuevo-1");
  assert.equal(
    spawnSync("git", ["worktree", "add", lane1, "feat/nuevo-1"], { cwd: root, encoding: "utf8" }).status,
    0,
  );
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "merge", "--no-ff", "feat/nuevo-1", "-m", "merge"],
    { cwd: root, encoding: "utf8" },
  );
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: \/coordinar nuevo 2$/m);
  assert.match(out, /^MOTIVO: siguiente tarea lista del bloque 2 \(cerrará el carril 1 y abrirá el 2\)$/m);
  assert.match(out, /^\[hecho\] \/coordinar nuevo 1$/m);
  assert.match(out, /^\[siguiente\] \/coordinar nuevo 2$/m);
  assert.doesNotMatch(out, /\/preparar-carril/);
  assert.doesNotMatch(out, /\/cerrar-carril/);
});

// ------------------------------------------------------------------- comandos.md

async function makeCommandLogProject() {
  const root = await makeEstadoProjectNuevo();
  return { root, file: path.join(root, "openspec", "changes", "nuevo", "comandos.md") };
}

function runRegistra(root, args) {
  // El autor se fija en el test para no depender del `git config` de la máquina.
  const withAuthor = args.includes("--autor") ? args : [...args, "--autor", "Test"];
  return spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--registra", "nuevo", ...withAuthor],
    { cwd: root, encoding: "utf8" },
  );
}

test("--registra crea comandos.md y actualiza la fila pendiente al ejecutarse", async () => {
  const { root, file } = await makeCommandLogProject();

  const pending = runRegistra(root, [
    "--comando", "preparar-carril nuevo 1",
    "--estado-registro", "pendiente",
    "--origen", "propuesto",
    "--nota", "falta el carril",
  ]);
  assert.equal(pending.status, 0, pending.stderr);
  let log = await readFile(file, "utf8");
  assert.match(log, /^\| ID \| Fecha y hora \| Comando \| Estado \| Origen \| Autor \| Nota \|$/m);
  assert.match(log, /^\| C1 \| \d{4}-\d{2}-\d{2} \d{2}:\d{2} \| \/preparar-carril nuevo 1 \| pendiente \| propuesto \| Test \| falta el carril \|$/m);

  const done = runRegistra(root, ["--comando", "/preparar-carril nuevo 1", "--estado-registro", "ejecutado"]);
  assert.equal(done.status, 0, done.stderr);
  log = await readFile(file, "utf8");
  assert.match(log, /^\| C1 \| .* \| \/preparar-carril nuevo 1 \| ejecutado \| propuesto \| Test \| falta el carril \|$/m);
  assert.equal((log.match(/\| C\d+ \|/g) ?? []).length, 1, "la pendiente se actualiza, no se duplica");
});

test("--registra sustituye la pendiente anterior por una propuesta nueva", async () => {
  const { root, file } = await makeCommandLogProject();
  assert.equal(runRegistra(root, ["--comando", "/openspec-review nuevo", "--estado-registro", "pendiente", "--origen", "propuesto"]).status, 0);
  assert.equal(runRegistra(root, ["--comando", "/coordinar nuevo 1", "--estado-registro", "pendiente", "--origen", "propuesto"]).status, 0);

  const log = await readFile(file, "utf8");
  assert.match(log, /^\| C1 \| .* \| \/openspec-review nuevo \| omitido \| propuesto \| Test \| — \|$/m);
  assert.match(log, /^\| C2 \| .* \| \/coordinar nuevo 1 \| pendiente \| propuesto \| Test \| — \|$/m);
});

test("--registra migra una traza anterior sin columna Autor", async () => {
  const { root, file } = await makeCommandLogProject();
  await writeFile(
    file,
    "# Comandos\n\n| ID | Fecha y hora | Comando | Estado | Origen | Nota |\n|---|---|---|---|---|---|\n| C1 | 2026-01-01 00:00 | /opsx-propose | ejecutado | usuario | — |\n",
    "utf8",
  );

  const result = runRegistra(root, ["--comando", "/coordinar nuevo 1", "--estado-registro", "ejecutado"]);
  assert.equal(result.status, 0, result.stderr);
  const log = await readFile(file, "utf8");

  assert.match(log, /^\| ID \| Fecha y hora \| Comando \| Estado \| Origen \| Autor \| Nota \|$/m);
  assert.match(log, /^\| C1 \| .* \| \/opsx-propose \| ejecutado \| usuario \| — \| — \|$/m);
  assert.match(log, /^\| C2 \| .* \| \/coordinar nuevo 1 \| ejecutado \| usuario \| Test \| — \|$/m);
});

test("--registra rechaza un comando convertido en ruta por Git Bash", async () => {
  const { root, file } = await makeCommandLogProject();
  const result = runRegistra(root, [
    "--comando", "C:/Program Files/Git/coordinar nuevo 1",
    "--estado-registro", "ejecutado",
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /sin la barra inicial/);
  await assert.rejects(readFile(file, "utf8"));
});

test("--registra falla con estado inválido y no toca el fichero", async () => {
  const { root, file } = await makeCommandLogProject();
  assert.equal(runRegistra(root, ["--comando", "/x", "--estado-registro", "ejecutado"]).status, 0);
  const before = await readFile(file, "utf8");

  const bad = runRegistra(root, ["--comando", "/y", "--estado-registro", "hecho"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /estado inválido/);
  assert.equal(await readFile(file, "utf8"), before);
});

test("--registra resuelve un cambio ya archivado", async () => {
  const { root, file } = await makeCommandLogProject();
  assert.equal(runRegistra(root, ["--comando", "/opsx-archive nuevo", "--estado-registro", "ejecutado"]).status, 0);
  const archiveRoot = path.join(root, "openspec", "changes", "archive");
  const archived = path.join(archiveRoot, "2026-11-30-nuevo");
  await mkdir(archiveRoot, { recursive: true });
  await cp(path.join(root, "openspec", "changes", "nuevo"), archived, { recursive: true });
  await rm(path.join(root, "openspec", "changes", "nuevo"), { recursive: true, force: true });

  const result = runRegistra(root, ["--comando", "/opsx-archive nuevo", "--estado-registro", "ejecutado", "--nota", "archivado"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(await readFile(path.join(archived, "comandos.md"), "utf8"), /\| archivado \|$/m);
});

test("--check exige comandos.md en los cambios activos", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  assert.equal(runSync(project.root).status, 0);
  await rm(path.join(project.root, "openspec", "changes", CHANGE, "comandos.md"));
  const runCheck = () =>
    spawnSync(process.execPath, [path.join(project.root, "scripts", "docs-sync.mjs"), "--check"], {
      cwd: project.root,
      encoding: "utf8",
    });

  const missing = runCheck();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /comandos\.md no existe: todo cambio activo registra sus comandos/);

  const registra = spawnSync(
    process.execPath,
    [
      path.join(project.root, "scripts", "docs-sync.mjs"),
      "--registra", CHANGE,
      "--comando", "/opsx-propose",
      "--estado-registro", "ejecutado",
      "--origen", "usuario",
    ],
    { cwd: project.root, encoding: "utf8" },
  );
  assert.equal(registra.status, 0, registra.stderr);

  const present = runCheck();
  assert.doesNotMatch(present.stderr, /comandos\.md no existe/);
  assert.doesNotMatch(present.stderr, /no tiene la tabla de comandos/);
});

async function makeEstadoProjectCompleto() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [x] 1.1 Hecha",
    "- [x] 1.2 Hecha",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "rama.txt"), "x\n", "utf8");
  spawnSync("git", ["add", "rama.txt"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "rama"],
    { cwd: root, encoding: "utf8" },
  );
  spawnSync("git", ["switch", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

test("--estado pasa a mergear y no propone archivar con el carril del cambio sin mergear", async () => {
  const root = await makeEstadoProjectCompleto();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: —$/m);
  assert.match(out, /\| mergear \| mergea el bloque 1 \|/);
  assert.match(out, /^\[hecho\] \/coordinar nuevo 1$/m);
  assert.match(out, /^\[siguiente\] mergear bloque 1$/m);
  assert.match(out, /^\[pendiente\] \/opsx-archive nuevo$/m);
});

test("--estado lee el tasks.md del worktree activo aunque se ejecute desde main", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "aprobado"],
    { cwd: root, encoding: "utf8" },
  );
  const lane = path.join(root, "paralelo", "nuevo-1");
  assert.equal(
    spawnSync("git", ["worktree", "add", lane, "-b", "feat/nuevo-1"], {
      cwd: root,
      encoding: "utf8",
    }).status,
    0,
  );
  const doneTasks = (await readFile(path.join(lane, "openspec", "changes", "nuevo", "tasks.md"), "utf8"))
    .replaceAll("- [ ]", "- [x]");
  await writeFile(path.join(lane, "openspec", "changes", "nuevo", "tasks.md"), doneTasks, "utf8");
  spawnSync("git", ["-C", lane, "add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-C", lane, "-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "hecho"],
    { cwd: root, encoding: "utf8" },
  );

  // Ejecutado desde main (donde tasks.md sigue 0/2), debe leer el 2/2 del worktree activo.
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /\| `nuevo` \| 2\/2 \| 1 \| `feat\/nuevo-1` \| .* \| mergear \| mergea el bloque 1 \|/);
  assert.match(out, /^COMANDO: —$/m);
  assert.match(out, /^\[siguiente\] mergear bloque 1$/m);

  // Si el worktree queda sucio, vuelve a bloqueado y deja mergear bloque 1 como pendiente.
  await writeFile(path.join(lane, "sucio.txt"), "x\n", "utf8");
  const dirtyRes = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(dirtyRes.status, 0, dirtyRes.stderr);
  const dirtyOut = normalizeEstado(dirtyRes.stdout);
  assert.match(dirtyOut, /\| bloqueado \| árbol sucio \|/);
  assert.match(dirtyOut, /^\[pendiente\] mergear bloque 1$/m);
  assert.ok(!dirtyOut.includes("[siguiente]"));
});

test("--estado propone archivar con el carril del cambio mergeado", async () => {
  const root = await makeEstadoProjectCompleto();
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "merge", "--no-ff", "feat/nuevo-1", "-m", "merge"],
    { cwd: root, encoding: "utf8" },
  );
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: \/opsx-archive nuevo$/m);
  assert.match(out, /\| completo \| — \|/);
  assert.match(out, /^\[siguiente\] \/opsx-archive nuevo$/m);
});

test("--estado propone archivar directamente cuando el último carril está mergeado y su worktree sigue abierto", async () => {
  const root = await makeEstadoProjectCompleto();
  const lane = path.join(root, "paralelo", "nuevo-1");
  assert.equal(
    spawnSync("git", ["worktree", "add", lane, "feat/nuevo-1"], {
      cwd: root,
      encoding: "utf8",
    }).status,
    0,
  );
  assert.equal(
    spawnSync(
      "git",
      [
        "-c",
        "user.email=test@example.test",
        "-c",
        "user.name=Test",
        "merge",
        "--no-ff",
        "feat/nuevo-1",
        "-m",
        "merge",
      ],
      { cwd: root, encoding: "utf8" },
    ).status,
    0,
  );

  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);
  assert.match(out, /^COMANDO: \/opsx-archive nuevo$/m);
  assert.match(
    out,
    /^MOTIVO: todas las tareas están hechas \(al archivar se retira el carril mergeado del bloque 1\)$/m,
  );
  assert.match(out, /^\[siguiente\] \/opsx-archive nuevo$/m);
  assert.doesNotMatch(out, /\/cerrar-carril/);
});

test("docs-sync trata HEAD detached local como no-main y respeta GITHUB_REF_NAME en CI", async () => {
  const root = await makeEstadoProjectNuevo();
  await writeFile(
    path.join(root, "openspec", "changes", "nuevo", "comandos.md"),
    "# Comandos\n\n| ID | Fecha y hora | Comando | Estado | Origen | Autor | Nota |\n|---|---|---|---|---|---|---|\n| C1 | 2026-01-01 00:00 | /opsx-propose | ejecutado | usuario | Test | — |\n",
    "utf8",
  );
  await writeFile(path.join(root, "docs", "nueva.md"), "---\ntype: guia\n---\n\n# Nueva\n", "utf8");
  const tasksPath = path.join(root, "openspec", "changes", "nuevo", "tasks.md");
  await writeFile(
    tasksPath,
    (await readFile(tasksPath, "utf8")).replace("- [ ] 1.1", "- [x] 1.1"),
    "utf8",
  );
  assert.equal(
    spawnSync("git", ["checkout", "--detach", "HEAD"], { cwd: root, encoding: "utf8" }).status,
    0,
  );

  const envWithoutGithub = { ...process.env };
  delete envWithoutGithub.GITHUB_REF_NAME;

  const detachedWrite = spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: envWithoutGithub,
  });
  assert.equal(detachedWrite.status, 0, detachedWrite.stderr);
  assert.match(detachedWrite.stdout, /no se escribe/);
  assert.equal(await readFile(path.join(root, "docs", "index.md"), "utf8").catch(() => ""), "");

  const detachedCheck = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--check"],
    { cwd: root, encoding: "utf8", env: envWithoutGithub },
  );
  assert.equal(detachedCheck.status, 0, detachedCheck.stderr);
  assert.match(detachedCheck.stderr, /aviso: docs\/index\.md está desfasado en HEAD/);

  const prCiCheck = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--check"],
    { cwd: root, encoding: "utf8", env: { ...envWithoutGithub, GITHUB_REF_NAME: "42/merge" } },
  );
  assert.equal(prCiCheck.status, 0, prCiCheck.stderr);

  const mainCiCheck = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--check"],
    { cwd: root, encoding: "utf8", env: { ...envWithoutGithub, GITHUB_REF_NAME: "main" } },
  );
  assert.equal(mainCiCheck.status, 0, mainCiCheck.stderr);
  assert.match(mainCiCheck.stderr, /aviso: docs\/index\.md está desfasado/);
  assert.match(mainCiCheck.stderr, /aviso: MEMORY\.md:/);

  const mainCiWrite = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs")],
    { cwd: root, encoding: "utf8", env: { ...envWithoutGithub, GITHUB_REF_NAME: "main" } },
  );
  assert.equal(mainCiWrite.status, 0, mainCiWrite.stderr);
  assert.match(await readFile(path.join(root, "docs", "index.md"), "utf8"), /nueva\.md/);
  assert.match(await readFile(path.join(root, "MEMORY.md"), "utf8"), /\| `nuevo` \| 1\/2 \|/);
});

test("--estado no marca como mergeada una rama local con commits aunque origin/<rama> esté en origin/main", async () => {
  const root = await makeEstadoProjectCompleto();
  const mainSha = spawnSync("git", ["rev-parse", "main"], { cwd: root, encoding: "utf8" }).stdout.trim();
  assert.equal(
    spawnSync("git", ["update-ref", "refs/remotes/origin/main", mainSha], { cwd: root, encoding: "utf8" }).status,
    0,
  );
  assert.equal(
    spawnSync("git", ["update-ref", "refs/remotes/origin/feat/nuevo-1", mainSha], { cwd: root, encoding: "utf8" }).status,
    0,
  );

  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);
  assert.match(out, /\| mergear \| mergea el bloque 1 \|/);
  assert.match(out, /^COMANDO: —$/m);
});

test("--registra normaliza --autor vacío, preserva autor con --id y rechaza flag sin valor", async () => {
  const { root, file } = await makeCommandLogProject();
  spawnSync("git", ["config", "user.name", "GitUser"], { cwd: root, encoding: "utf8" });

  const emptyAutor = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "docs-sync.mjs"),
      "--registra", "nuevo",
      "--comando", "coordinar nuevo 1",
      "--estado-registro", "ejecutado",
      "--autor", "   ",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(emptyAutor.status, 0, emptyAutor.stderr);
  let log = await readFile(file, "utf8");
  assert.match(log, /^\| C1 \| .* \| \/coordinar nuevo 1 \| ejecutado \| usuario \| GitUser \| — \|$/m);

  // Editar por --id sin pasar --autor conserva el autor original.
  spawnSync("git", ["config", "user.name", "OtroUsuario"], { cwd: root, encoding: "utf8" });
  const editById = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "docs-sync.mjs"),
      "--registra", "nuevo",
      "--id", "C1",
      "--comando", "coordinar nuevo 1",
      "--estado-registro", "omitido",
      "--nota", "ajustada",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(editById.status, 0, editById.stderr);
  log = await readFile(file, "utf8");
  assert.match(log, /^\| C1 \| .* \| \/coordinar nuevo 1 \| omitido \| usuario \| GitUser \| ajustada \|$/m);

  const missingVal = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "docs-sync.mjs"),
      "--registra", "nuevo",
      "--comando", "coordinar nuevo 1",
      "--estado-registro", "ejecutado",
      "--autor",
      "--nota", "x",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(missingVal.status, 2);
  assert.match(missingVal.stderr, /falta el valor de --autor/);
});

test("--estado --fetch actualiza origin y detecta un carril recién empujado por otro clon", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "base"],
    { cwd: root, encoding: "utf8" },
  );
  const bare = await mkdtemp(path.join(tmpdir(), "docs-sync-bare-"));
  const other = await mkdtemp(path.join(tmpdir(), "docs-sync-other-"));
  assert.equal(spawnSync("git", ["init", "--bare", "-b", "main"], { cwd: bare, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "origin", bare], { cwd: root, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["push", "-u", "origin", "main"], { cwd: root, encoding: "utf8" }).status, 0);

  // Otro clon crea y empuja feat/nuevo-1.
  assert.equal(spawnSync("git", ["clone", bare, other], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: other, encoding: "utf8" }).status, 0);
  await writeFile(path.join(other, "otro.txt"), "ok\n", "utf8");
  spawnSync("git", ["add", "otro.txt"], { cwd: other, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=other@example.test", "-c", "user.name=Other", "commit", "-m", "carril"],
    { cwd: other, encoding: "utf8" },
  );
  assert.equal(spawnSync("git", ["push", "-u", "origin", "feat/nuevo-1"], { cwd: other, encoding: "utf8" }).status, 0);

  // Sin --fetch, el clon local aún no ve el carril remoto.
  const offline = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(offline.status, 0, offline.stderr);
  assert.match(normalizeEstado(offline.stdout), /\| `nuevo` \| 0\/2 \| 1 \| — \|/);

  // Con --fetch, actualiza origin y muestra `feat/nuevo-1`.
  const online = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado", "--fetch"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(online.status, 0, online.stderr);
  assert.match(normalizeEstado(online.stdout), /\| `nuevo` \| 0\/2 \| 1 \| `feat\/nuevo-1` \|/);
});

test("--estado y --siguiente exigen /revisar tras una tarea [HARD] hecha sin APROBADO en ## Revisiones", async () => {
  const root = await makeEstadoProjectNuevo();
  const tasksPath = path.join(root, "openspec", "changes", "nuevo", "tasks.md");
  const baseTasks = [
    "# Tareas",
    "",
    "## 1. Base",
    "",
    "- [x] 1.1 [HARD] Modelo",
    "- [ ] 1.2 Endpoint",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(tasksPath, baseTasks, "utf8");

  const pending = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(pending.status, 0, pending.stderr);
  assert.equal(
    pending.stdout,
    "SIGUIENTE: /revisar nuevo 1.1\nMOTIVO: revisión pendiente de tarea [HARD] 1.1\n",
  );

  // Con CAMBIOS NECESARIOS sigue pidiendo /revisar.
  await writeFile(
    tasksPath,
    `${baseTasks}| 1.1 | CAMBIOS NECESARIOS · causa: test | Test/Modelo | ~1k tok | 2026-11-30 12:10 |\n`,
    "utf8",
  );
  const changes = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(changes.status, 0, changes.stderr);
  assert.match(changes.stdout, /^SIGUIENTE: \/revisar nuevo 1\.1\nMOTIVO: revisión \[HARD\] 1\.1 con CAMBIOS NECESARIOS/);

  // Al registrar 1.1 (delta) APROBADO avanza a la siguiente tarea del bloque.
  await writeFile(
    tasksPath,
    `${baseTasks}| 1.1 | CAMBIOS NECESARIOS · causa: test | Test/Modelo | ~1k tok | 2026-11-30 12:10 |\n| 1.1 (delta) | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-11-30 12:20 |\n`,
    "utf8",
  );
  const approved = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--siguiente"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(approved.status, 0, approved.stderr);
  assert.match(approved.stdout, /^SIGUIENTE: \/coordinar nuevo 1\n/);
});

test("--check falla ante AGENTS.md o MEMORY.md inflados y ante líneas apelotonadas (respetando tablas)", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(
    path.join(project.root, "harness.config.json"),
    JSON.stringify({
      docs: {
        limits: {
          memoryMaxLines: 85,
          memoryMaxChars: 400,
          agentsMaxLines: 125,
          agentsMaxChars: 500,
          agentsMaxLineChars: 120,
        },
      },
    }),
    "utf8",
  );
  // Tabla larga (>120 chars) permitida; líneas normales cortas: debe pasar.
  await writeFile(
    path.join(project.root, "AGENTS.md"),
    `# Contrato\n\n| Col1 | Col2 |\n|---|---|\n| ${"x".repeat(140)} | ok |\n\n- Regla corta.\n`,
    "utf8",
  );
  assert.equal(runSync(project.root).status, 0);
  const okRes = spawnSync(
    process.execPath,
    [path.join(project.root, "scripts", "docs-sync.mjs"), "--check"],
    { cwd: project.root, encoding: "utf8" },
  );
  assert.equal(okRes.status, 0, okRes.stderr);

  // Línea no-tabla apelotonada >120 chars y tamaño total >500 chars: debe fallar.
  await writeFile(
    path.join(project.root, "AGENTS.md"),
    `# Contrato\n\n- ${"palabra ".repeat(70)}\n`,
    "utf8",
  );
  await writeFile(
    path.join(project.root, "MEMORY.md"),
    `# Memoria\n\n| Cambio | Hechas/Total | Estado |\n|---|---|---|\n| \`${CHANGE}\` | 1/1 | ok |\n\n${"m".repeat(420)}\n`,
    "utf8",
  );
  const badRes = spawnSync(
    process.execPath,
    [path.join(project.root, "scripts", "docs-sync.mjs"), "--check"],
    { cwd: project.root, encoding: "utf8" },
  );
  assert.equal(badRes.status, 1, "debe fallar en --check al superar los límites duros");
  assert.match(badRes.stderr, /MEMORY\.md tiene \d+ caracteres \(máximo 400/);
  assert.match(badRes.stderr, /AGENTS\.md tiene \d+ caracteres \(máximo 500/);
  assert.match(badRes.stderr, /AGENTS\.md:3 tiene \d+ caracteres \(máximo 120 por línea/);
});

test("--plan parsea capa test:, avisa si falta en pendientes, ignora 'sin test:' y falla con valores inválidos", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  const validTasks = [
    "# Tareas",
    "",
    "## 1. Pagos y UI",
    "> Entrega: cobro idempotente y botón · Dominios: api, ui",
    "",
    "- [x] 1.1 Documentar flujo (test: none) — [Agente: Test/Modelo (high) | Coste: ~1k tok] — Resultado: sin test: documentación",
    "- [ ] 1.2 [HARD] Webhook de pago (test: unit+integration)",
    "- [ ] 1.3 Botón en cuenta (test: e2e) dep: 1.2",
    "- [ ] 1.4 Regla sin etiqueta",
    "",
  ].join("\n");
  await writeFile(project.tasks, validTasks, "utf8");

  const okRes = runPlan(project.root);
  assert.equal(okRes.status, 0, okRes.stderr);
  const plan = JSON.parse(okRes.stdout);
  assert.deepEqual(plan.tareas[0].test, ["none"]);
  assert.deepEqual(plan.tareas[1].test, ["unit", "integration"]);
  assert.deepEqual(plan.tareas[2].test, ["e2e"]);
  assert.equal(plan.tareas[3].test, null);
  assert.deepEqual(plan.siguientes[0].test, ["unit", "integration"]);
  assert.ok(
    plan.avisos.some((w) => w.includes("bloque 1: tareas pendientes sin capa") && w.includes("1.4")),
    `faltó aviso por 1.4 sin test:: ${JSON.stringify(plan.avisos)}`,
  );

  // Valor fuera de vocabulario y mezcla de none deben fallar en --plan.
  const invalidTasks = [
    "# Tareas",
    "",
    "## 1. Inválido",
    "> Entrega: prueba · Dominios: api",
    "",
    "- [ ] 1.1 Algo (test: manual)",
    "- [ ] 1.2 Otro (test: unit+none)",
    "",
  ].join("\n");
  await writeFile(project.tasks, invalidTasks, "utf8");
  const badRes = runPlan(project.root);
  assert.equal(badRes.status, 1, "debe fallar ante capas test inválidas");
  assert.match(badRes.stderr, /tarea 1\.1: etiqueta test inválida "manual"/);
  assert.match(badRes.stderr, /tarea 1\.2: etiqueta test inválida "unit\+none"/);
});

test("--cierre registra ejecución, calcula --siguiente y anota propuesta pendiente en una llamada", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  const logPath = path.join(root, "openspec", "changes", "nuevo", "comandos.md");

  // Propuesta previa que coincidirá con el comando ejecutado.
  assert.equal(
    runRegistra(root, [
      "--comando", "openspec-review nuevo",
      "--estado-registro", "pendiente",
      "--origen", "propuesto",
      "--nota", "revisar artefactos",
    ]).status,
    0,
  );

  const cierre = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "docs-sync.mjs"),
      "--cierre", "nuevo",
      "--comando", "openspec-review nuevo",
      "--autor", "Test",
      "--nota", "artefactos APROBADO",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(cierre.status, 0, cierre.stderr);
  assert.match(
    cierre.stdout,
    /SIGUIENTE: \/coordinar nuevo 1\nMOTIVO: siguiente tarea lista del bloque 1 \(abrirá el carril\)\n$/,
  );

  const log = await readFile(logPath, "utf8");
  assert.match(
    log,
    /^\| C1 \| .* \| \/openspec-review nuevo \| ejecutado \| propuesto \| Test \| artefactos APROBADO \|$/m,
  );
  assert.match(
    log,
    /^\| C2 \| .* \| \/coordinar nuevo 1 \| pendiente \| propuesto \| Test \| siguiente tarea lista del bloque 1 \(abrirá el carril\) \|$/m,
  );

  // Sin <cambio> (ej. /curar --semana), calcula SIGUIENTE sin fallar por falta de directorio.
  const withoutChange = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "docs-sync.mjs"),
      "--cierre",
      "--comando", "curar --semana",
      "--autor", "Test",
      "--nota", "sin hallazgos",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(withoutChange.status, 0, withoutChange.stderr);
  assert.match(withoutChange.stdout, /SIGUIENTE: \/coordinar nuevo 1\nMOTIVO:/);
});

test("--cierre dentro de un worktree limpio no marca árbol sucio por comandos.md y normaliza barra inicial", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  const logPath = path.join(root, "openspec", "changes", "nuevo", "comandos.md");
  await writeFile(
    logPath,
    [
      "# Comandos",
      "",
      "Traza de los comandos del harness de este cambio.",
      "",
      "| ID | Fecha y hora | Comando | Estado | Origen | Autor | Nota |",
      "|---|---|---|---|---|---|---|",
      "| C1 | 2026-12-07 10:00 | coordinar nuevo 1.1 | pendiente | propuesto | Test | siguiente tarea |",
      "",
    ].join("\n"),
    "utf8",
  );
  const runGit = (args) =>
    spawnSync("git", ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args], {
      cwd: root,
      encoding: "utf8",
    });
  assert.equal(runGit(["add", "."]).status, 0);
  assert.equal(runGit(["commit", "-m", "chore: prepara comandos.md"]).status, 0);

  const wt = path.join(root, "paralelo", "nuevo-1");
  assert.equal(runGit(["worktree", "add", "-b", "feat/nuevo-1", wt]).status, 0);

  const cierre = spawnSync(
    process.execPath,
    [
      path.join(wt, "scripts", "docs-sync.mjs"),
      "--cierre", "nuevo",
      "--comando", "coordinar nuevo 1.1",
      "--autor", "Test",
      "--nota", "tarea completada",
    ],
    { cwd: wt, encoding: "utf8" },
  );
  assert.equal(cierre.status, 0, cierre.stderr);
  assert.doesNotMatch(cierre.stdout, /MOTIVO: árbol sucio/);
  assert.match(cierre.stdout, /SIGUIENTE: \/coordinar nuevo 1\nMOTIVO:/);

  const wtLog = await readFile(path.join(wt, "openspec", "changes", "nuevo", "comandos.md"), "utf8");
  assert.match(
    wtLog,
    /^\| C1 \| .* \| coordinar nuevo 1\.1 \| ejecutado \| propuesto \| Test \| tarea completada \|$/m,
  );
  assert.doesNotMatch(wtLog, /\| omitido \|/);
  assert.match(wtLog, /^\| C2 \| .* \| \/coordinar nuevo 1 \| pendiente \| propuesto \| Test \|/m);
});

async function makeParallelLanesProject({ mainBranch = "main" } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-lanes-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  await cp(READER, path.join(root, "scripts", "artifact-review.mjs"));
  if (mainBranch !== "main") {
    await writeFile(
      path.join(root, "harness.config.json"),
      `${JSON.stringify({ docs: { mainBranch } }, null, 2)}\n`,
      "utf8",
    );
  }
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n| Cambio | Hechas/Total | Estado |\n|---|---|---|\n| `cambio-a` | 0/2 | en curso |\n| `cambio-b` | 0/2 | en curso |\n",
    "utf8",
  );
  const approvedTasks = (title) =>
    [
      `# Tareas ${title}`,
      "",
      "## 1. Núcleo",
      "> Entrega: base · Dominios: api",
      "",
      "- [ ] 1.1 Primera (test: unit)",
      "- [ ] 1.2 Segunda (test: unit)",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:00 |",
      "",
    ].join("\n");
  for (const name of ["cambio-a", "cambio-b"]) {
    const dir = path.join(root, "openspec", "changes", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "tasks.md"), approvedTasks(name), "utf8");
    await writeFile(
      path.join(dir, "comandos.md"),
      "# Comandos\n\n| ID | Fecha y hora | Comando | Estado | Origen | Autor | Nota |\n|---|---|---|---|---|---|---|\n| C1 | 2026-12-07 10:00 | /openspec-review " +
        name +
        " | ejecutado | usuario | Test | APROBADO |\n",
      "utf8",
    );
  }
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `git ${args.join(" ")} falló: ${res.stderr}`);
    return res.stdout.trim();
  };
  runGit(["init", "-b", mainBranch]);
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: base con dos cambios"]);

  const wtA = path.join(root, "paralelo", "cambio-a-1");
  const wtB = path.join(root, "paralelo", "cambio-b-1");
  runGit(["worktree", "add", "-b", "feat/cambio-a-1", wtA]);
  runGit(["worktree", "add", "-b", "feat/cambio-b-1", wtB]);

  // Crea cambio-c en main DESPUÉS de abrir ambos worktrees para comprobar que
  // `--estado` dentro de cambio-a lee el catálogo real desde MAIN_ROOT.
  const dirC = path.join(root, "openspec", "changes", "cambio-c");
  await mkdir(dirC, { recursive: true });
  await writeFile(path.join(dirC, "tasks.md"), approvedTasks("cambio-c"), "utf8");
  runGit(["add", "."]);
  runGit(["commit", "-m", "docs(openspec): añade cambio-c en main"]);

  return { root, wtA, wtB, runGit };
}

// Binario `gh` falso para los tests: sin red y con respuestas controladas.
async function makeFakeGh(bodyLines) {
  const binDir = await mkdtemp(path.join(tmpdir(), "docs-sync-gh-"));
  const fakeScript = path.join(binDir, "fake-gh.mjs");
  await writeFile(fakeScript, bodyLines.join("\n"), "utf8");
  const ghBin = process.platform === "win32" ? path.join(binDir, "gh.cmd") : path.join(binDir, "gh");
  if (process.platform === "win32") {
    await writeFile(ghBin, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`, "utf8");
  } else {
    await writeFile(ghBin, `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`, {
      encoding: "utf8",
      mode: 0o755,
    });
  }
  return ghBin;
}

// `gh` falso guionizado para la PR del fix: responde a `pr list` con las PRs
// indicadas y a `pr view` con el rollup; puede fallar como proveedor caído y
// registra cada llamada para comprobar que no se consulta CI ajena.
async function makeFixGh({ prs = [], rollup = [{ conclusion: "SUCCESS" }], fail = false, logFile = null } = {}) {
  const body = [];
  if (fail) {
    body.push("process.exit(1);");
  } else {
    if (logFile) body.push('import { appendFileSync } from "node:fs";');
    body.push('const args = process.argv.slice(2);');
    if (logFile) {
      body.push(`appendFileSync(${JSON.stringify(logFile)}, args.join(" ") + "\\n", "utf8");`);
    }
    body.push('if (args[0] === "pr" && args[1] === "list") {');
    body.push(`  process.stdout.write(${JSON.stringify(JSON.stringify(prs))});`);
    body.push('} else if (args[0] === "pr" && args[1] === "view") {');
    body.push(
      `  process.stdout.write(${JSON.stringify(JSON.stringify({ statusCheckRollup: rollup }))});`,
    );
    body.push("} else {");
    body.push('  process.stdout.write("[]");');
    body.push("}");
  }
  return makeFakeGh(body);
}

function makeFixDocsRunner(root, ghBin) {
  return (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
}

async function makeFixWorktree(root, runGit, name = "fix-login", branch = "fix/urgencia-login") {
  const fixDir = path.join(root, "paralelo", name);
  runGit(["worktree", "add", "-b", branch, fixDir]);
  await writeFile(path.join(fixDir, "nota-fix.md"), "cambio\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: cambia"], fixDir);
  return fixDir;
}

test("--estado por defecto acota al carril actual, soporta --all/--lane/--json y --cierre no cruza carriles", async () => {
  const { root, wtA, wtB } = await makeParallelLanesProject();
  const runDocs = (cwd, args, scriptPath = path.join(cwd, "scripts", "docs-sync.mjs")) =>
    spawnSync(process.execPath, [scriptPath, ...args], { cwd, encoding: "utf8" });

  // Desde worktree A: solo ve cambio-a y su COMANDO; cambio-b y cambio-c salen en OTROS CARRILES.
  const estadoA = runDocs(wtA, ["--estado"]);
  assert.equal(estadoA.status, 0, estadoA.stderr);
  assert.match(estadoA.stdout, /^CARRIL: cambio-a 1 \(feat\/cambio-a-1\)/);
  assert.match(normalizeEstado(estadoA.stdout), /\| `cambio-a` \| 0\/2 \| 1 \| `feat\/cambio-a-1` \|/);
  assert.doesNotMatch(estadoA.stdout, /\| `cambio-b` \|/);
  assert.match(estadoA.stdout, /COMANDO: \/coordinar cambio-a 1/);
  assert.match(estadoA.stdout, /OTROS CARRILES[\s\S]*- cambio-b · bloque 1 · feat\/cambio-b-1 · listo/);
  assert.match(estadoA.stdout, /OTROS CARRILES[\s\S]*- cambio-c · bloque 1 · sin carril · listo/);

  // Invocar el script de la raíz desde cwd=wtB sigue detectando wtB por process.cwd().
  const estadoB = runDocs(wtB, ["--estado"], path.join(root, "scripts", "docs-sync.mjs"));
  assert.equal(estadoB.status, 0, estadoB.stderr);
  assert.match(estadoB.stdout, /^CARRIL: cambio-b 1 \(feat\/cambio-b-1\)/);
  assert.match(estadoB.stdout, /COMANDO: \/coordinar cambio-b 1/);
  assert.match(estadoB.stdout, /OTROS CARRILES[\s\S]*- cambio-a · bloque 1 · feat\/cambio-a-1 · listo/);

  // --all desde worktree A devuelve la vista global con los 3 cambios.
  const estadoAll = runDocs(wtA, ["--estado", "--all"]);
  assert.equal(estadoAll.status, 0, estadoAll.stderr);
  assert.match(estadoAll.stdout, /\| `cambio-a` \|/);
  assert.match(estadoAll.stdout, /\| `cambio-b` \|/);
  assert.match(estadoAll.stdout, /\| `cambio-c` \|/);

  // --lane desde main focaliza cambio-b bloque 1.
  const estadoLane = runDocs(root, ["--estado", "--lane", "cambio-b", "1"]);
  assert.equal(estadoLane.status, 0, estadoLane.stderr);
  assert.match(estadoLane.stdout, /^CARRIL: cambio-b 1 \(feat\/cambio-b-1\)/);
  assert.match(estadoLane.stdout, /COMANDO: \/coordinar cambio-b 1/);
  assert.doesNotMatch(estadoLane.stdout, /\| `cambio-a` \|/);

  // --json coincide con la vista acotada.
  const estadoJson = runDocs(wtA, ["--estado", "--json"]);
  assert.equal(estadoJson.status, 0, estadoJson.stderr);
  const parsed = JSON.parse(estadoJson.stdout);
  assert.equal(parsed.scope, "self");
  assert.equal(parsed.current.change, "cambio-a");
  assert.equal(parsed.current.block, 1);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].change, "cambio-a");
  assert.equal(parsed.command, "/coordinar cambio-a 1");
  assert.deepEqual(
    parsed.others.map((o) => o.change),
    ["cambio-b", "cambio-c"],
  );

  // --cierre cambio-b dentro de wtB recomienda solo cambio-b y no ensucia laneDirty para el siguiente --estado.
  const cierreB = runDocs(wtB, [
    "--cierre", "cambio-b",
    "--comando", "coordinar cambio-b 1",
    "--autor", "Test",
    "--nota", "lote completado",
  ]);
  assert.equal(cierreB.status, 0, cierreB.stderr);
  assert.match(cierreB.stdout, /SIGUIENTE: \/coordinar cambio-b 1/);
  const estadoBAfter = runDocs(wtB, ["--estado"]);
  assert.equal(estadoBAfter.status, 0, estadoBAfter.stderr);
  assert.doesNotMatch(estadoBAfter.stdout, /árbol sucio/);
});

test("--estado maneja copia de revisión, HEAD detached, fix/<tema>, --self en main y bloques duplicados", async () => {
  const { root, wtA, runGit } = await makeParallelLanesProject();
  const ghBin = await makeFakeGh(['process.stdout.write("[]");']);
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });

  // 1. --self en main sale con código 2 y lista cambios activos.
  const selfInMain = runDocs(root, ["--estado", "--self"]);
  assert.equal(selfInMain.status, 2);
  assert.match(selfInMain.stderr, /--self requiere estar dentro de un carril/);
  assert.match(selfInMain.stderr, /- cambio-a/);

  // 2. Copia de revisión (.review/cambio-a-rev1) nunca propone comando y falla con --self.
  const revCopy = path.join(root, ".review", "cambio-a-rev1");
  runGit(["worktree", "add", "--detach", revCopy, "feat/cambio-a-1"]);
  const revEstado = runDocs(revCopy, ["--estado"]);
  assert.equal(revEstado.status, 0, revEstado.stderr);
  assert.match(revEstado.stdout, /^COPIA DE REVISIÓN: cambio-a bloque 1/);
  assert.match(revEstado.stdout, /COMANDO: —/);
  assert.match(revEstado.stdout, /MOTIVO: copia congelada de revisión/);
  assert.equal(runDocs(revCopy, ["--estado", "--self"]).status, 2);

  // 3. HEAD detached fuera de .review/ no cae a --all ni propone comando.
  const detachedDir = path.join(root, "paralelo", "detached-tmp");
  runGit(["worktree", "add", "--detach", detachedDir, "HEAD"]);
  const detachedEstado = runDocs(detachedDir, ["--estado"]);
  assert.equal(detachedEstado.status, 0, detachedEstado.stderr);
  assert.match(detachedEstado.stdout, /HEAD detached/);
  assert.match(detachedEstado.stdout, /COMANDO: —/);
  assert.equal(runDocs(detachedDir, ["--estado", "--self"]).status, 2);

  // 4. Rama de urgencia fix/<tema>.
  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/urgencia-login", fixDir]);
  const fixEstado = runDocs(fixDir, ["--estado"]);
  assert.equal(fixEstado.status, 0, fixEstado.stderr);
  assert.match(fixEstado.stdout, /^CORRECCIÓN: fix\/urgencia-login/);
  assert.match(fixEstado.stdout, /integrada en main/);
  assert.doesNotMatch(fixEstado.stdout, /URGENCIA/);
  assert.match(fixEstado.stdout, /COMANDO: —/);
  assert.match(fixEstado.stdout, /OTROS CARRILES[\s\S]*- cambio-a/);
  assert.equal(runDocs(fixDir, ["--estado", "--self"]).status, 2);

  // 5. Dos bloques sin mergear del mismo cambio -> bloqueado.
  const tasksA = path.join(wtA, "openspec", "changes", "cambio-a", "tasks.md");
  await writeFile(
    tasksA,
    (await readFile(tasksA, "utf8")).replace(
      "## Revisiones",
      "## 2. Segundo\n> Entrega: parte 2 · Dominios: ui\n\n- [ ] 2.1 Otra (test: unit)\n\n## Revisiones",
    ),
    "utf8",
  );
  runGit(["add", "."], wtA);
  runGit(["commit", "-m", "docs: añade bloque 2"], wtA);
  runGit(["branch", "feat/cambio-a-2", "feat/cambio-a-1"]);
  const dupEstado = runDocs(wtA, ["--estado"]);
  assert.equal(dupEstado.status, 0, dupEstado.stderr);
  assert.match(dupEstado.stdout, /dos bloques sin mergear del mismo cambio/);
  assert.match(dupEstado.stdout, /COMANDO: —/);
});

test("--estado distingue integración, trabajo local y estado desconocido en una corrección", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const ghBin = await makeFakeGh(['process.stdout.write("[]");']);
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/urgencia-login", fixDir]);
  const estadoJson = () => JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout);

  // F01: el tip de la corrección está integrado en la principal local y la
  // carpeta está limpia.
  assert.deepEqual(estadoJson().contextStatus, {
    integration: "merged",
    source: "main",
    workspace: "clean",
    pullRequest: null,
    prLookup: "available",
    additionalCommits: false,
  });
  const f01 = runDocs(fixDir, ["--estado"]);
  assert.equal(f01.status, 0, f01.stderr);
  assert.match(f01.stdout, /^CORRECCIÓN: fix\/urgencia-login/);
  assert.match(f01.stdout, /integrada en main/);
  assert.match(f01.stdout, /sin trabajo local pendiente/);
  assert.match(f01.stdout, /COMANDO: —/);
  assert.doesNotMatch(f01.stdout, /URGENCIA/);
  assert.doesNotMatch(f01.stdout, /registra revisión/);

  // F02: la evidencia negativa sin remoto configurado demuestra integración
  // pendiente sin presentar el trabajo como terminado.
  await writeFile(path.join(fixDir, "nota-fix.md"), "cambio\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: cambia"], fixDir);
  const f02Status = estadoJson().contextStatus;
  assert.equal(f02Status.integration, "not-merged");
  assert.equal(f02Status.source, "main");
  assert.equal(f02Status.workspace, "clean");
  assert.equal(f02Status.additionalCommits, null);
  const f02 = runDocs(fixDir, ["--estado"]);
  assert.equal(f02.status, 0, f02.stderr);
  assert.match(f02.stdout, /integración pendiente en main/);
  assert.doesNotMatch(f02.stdout, /integrada en main/);
  assert.doesNotMatch(f02.stdout, /URGENCIA/);

  // F03: los commits se integran, pero el worktree conserva trabajo local
  // (versionado, sin seguimiento y solo comandos.md) y no es seguro retirarlo.
  runGit(["merge", "--no-ff", "fix/urgencia-login", "-m", "merge: fix"], root);
  await writeFile(path.join(fixDir, "nota-fix.md"), "cambio local\n", "utf8");
  const f03a = estadoJson().contextStatus;
  assert.equal(f03a.integration, "merged");
  assert.equal(f03a.workspace, "dirty");
  const f03aHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(f03aHuman.status, 0, f03aHuman.stderr);
  assert.match(f03aHuman.stdout, /commits integrados en main/);
  assert.match(f03aHuman.stdout, /trabajo local pendiente/);
  assert.doesNotMatch(f03aHuman.stdout, /sin trabajo local pendiente/);
  assert.doesNotMatch(f03aHuman.stdout, /lista para retirar/);
  assert.doesNotMatch(f03aHuman.stdout, /URGENCIA/);

  runGit(["checkout", "--", "nota-fix.md"], fixDir);
  await writeFile(path.join(fixDir, "suelto.txt"), "sin seguimiento\n", "utf8");
  assert.equal(estadoJson().contextStatus.workspace, "dirty");
  await rm(path.join(fixDir, "suelto.txt"));

  // Solo `comandos.md`: `laneDirty` lo excluye, el estado completo del fix no.
  const comandosFix = path.join(fixDir, "openspec", "changes", "cambio-a", "comandos.md");
  await writeFile(comandosFix, `${await readFile(comandosFix, "utf8")}\n`, "utf8");
  const f03c = estadoJson().contextStatus;
  assert.equal(f03c.integration, "merged");
  assert.equal(f03c.workspace, "dirty");
  const f03cHuman = runDocs(fixDir, ["--estado"]);
  assert.match(f03cHuman.stdout, /trabajo local pendiente/);
  assert.doesNotMatch(f03cHuman.stdout, /lista para retirar/);

  // F04: con el índice corrupto `git status` falla; el estado local es
  // desconocido y no se afirma que sea seguro trasladar o retirar.
  runGit(["checkout", "--", "openspec/changes/cambio-a/comandos.md"], fixDir);
  const indexPath = runGit(["rev-parse", "--git-path", "index"], fixDir);
  const absoluteIndex = path.isAbsolute(indexPath) ? indexPath : path.resolve(fixDir, indexPath);
  await writeFile(absoluteIndex, "basura", "utf8");
  const f04Status = estadoJson().contextStatus;
  assert.equal(f04Status.integration, "merged");
  assert.equal(f04Status.workspace, "unknown");
  const f04 = runDocs(fixDir, ["--estado"]);
  assert.equal(f04.status, 0, f04.stderr);
  assert.match(f04.stdout, /estado local desconocido/);
  assert.match(f04.stdout, /no hay garantía de que sea seguro trasladar o retirar/);
  assert.doesNotMatch(f04.stdout, /URGENCIA/);
});

test("--estado usa origin/main como evidencia y no inventa integración con remoto sin referencia", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const ghBin = await makeFakeGh(['process.stdout.write("[]");']);
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/urgencia-login", fixDir]);
  await writeFile(path.join(fixDir, "nota-fix.md"), "cambio\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: cambia"], fixDir);

  // Remoto bare temporal (sin red): configurado pero todavía sin `origin/main`.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-remote-"));
  const remoteUrl = remoteDir.replace(/\\/g, "/");
  runGit(["init", "--bare", remoteUrl]);
  runGit(["remote", "add", "origin", remoteUrl]);

  // Ni confirma ni niega: sin `origin/main`, la negativa local no es evidencia remota.
  const sinReferencia = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout);
  assert.deepEqual(sinReferencia.contextStatus, {
    integration: "unknown",
    source: "none",
    workspace: "clean",
    pullRequest: null,
    prLookup: "available",
    additionalCommits: null,
  });
  const sinReferenciaHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(sinReferenciaHuman.status, 0, sinReferenciaHuman.stderr);
  assert.match(sinReferenciaHuman.stdout, /integración sin confirmar/);
  assert.doesNotMatch(sinReferenciaHuman.stdout, /integración pendiente en/);

  // F01 real: un commit propio del fix integrado en la principal local, worktree limpio.
  const baseSha = runGit(["rev-parse", "HEAD"]);
  runGit(["merge", "--no-ff", "fix/urgencia-login", "-m", "merge: fix"]);
  const integradaLocal = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.equal(integradaLocal.integration, "merged");
  assert.equal(integradaLocal.source, "main");
  assert.equal(integradaLocal.workspace, "clean");
  const integradaLocalHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(integradaLocalHuman.status, 0, integradaLocalHuman.stderr);
  assert.match(integradaLocalHuman.stdout, /integrada en main/);
  assert.match(integradaLocalHuman.stdout, /sin trabajo local pendiente/);

  // `origin/main` contiene el tip y la principal local retrocede: evidencia remota positiva.
  runGit(["push", "origin", "main"]);
  runGit(["fetch", "origin"]);
  runGit(["reset", "--hard", baseSha]);
  const integradaRemota = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.equal(integradaRemota.integration, "merged");
  assert.equal(integradaRemota.source, "origin-main");
  assert.equal(integradaRemota.workspace, "clean");
  const integradaRemotaHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(integradaRemotaHuman.status, 0, integradaRemotaHuman.stderr);
  assert.match(integradaRemotaHuman.stdout, /integrada en origin\/main/);

  // `origin/main` no contiene el tip nuevo: evidencia remota negativa utilizable.
  await writeFile(path.join(fixDir, "nota-fix.md"), "cambio posterior\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: posterior"], fixDir);
  const pendienteRemota = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.equal(pendienteRemota.integration, "not-merged");
  assert.equal(pendienteRemota.source, "origin-main");
  assert.equal(pendienteRemota.workspace, "clean");
  const pendienteRemotaHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(pendienteRemotaHuman.status, 0, pendienteRemotaHuman.stderr);
  assert.match(pendienteRemotaHuman.stdout, /integración pendiente en origin\/main/);
});

test("--estado deja contextStatus null fuera del fix y --decide conserva fix/stop", async () => {
  const { root, wtA, runGit } = await makeParallelLanesProject();
  const okGh = await makeFakeGh(['process.stdout.write("[]");']);
  const runDocs = (cwd, args, env = {}) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: okGh, ...env },
    });

  assert.equal(JSON.parse(runDocs(wtA, ["--estado", "--json"]).stdout).contextStatus, null);
  assert.equal(JSON.parse(runDocs(root, ["--estado", "--all", "--json"]).stdout).contextStatus, null);

  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/urgencia-login", fixDir]);
  const failingGh = await makeFakeGh(["process.exit(1);"]);
  const res = runDocs(fixDir, ["--estado", "--json"], { OPENSPEC_GH_BIN: failingGh });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.scope, "fix");
  assert.equal(parsed.contextStatus.prLookup, "unavailable");
  assert.equal(parsed.contextStatus.pullRequest, null);
  assert.equal(parsed.contextStatus.integration, "merged");
  assert.equal(parsed.contextStatus.workspace, "clean");
  assert.equal(parsed.contextStatus.additionalCommits, false);

  const decide = runDocs(fixDir, ["--decide"], { OPENSPEC_GH_BIN: failingGh });
  assert.equal(decide.status, 0, decide.stderr);
  const decision = JSON.parse(decide.stdout);
  assert.equal(decision.state, "fix");
  assert.equal(decision.action, "stop");
  assert.equal(decision.command, "—");
});

test("F05 --estado muestra la PR abierta del fix, consulta solo su CI y no la equipara a integración", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);
  const tip = runGit(["rev-parse", "HEAD"], fixDir);
  const logDir = await mkdtemp(path.join(tmpdir(), "docs-sync-fix-gh-log-"));
  const logFile = path.join(logDir, "calls.log");
  const ghBin = await makeFixGh({
    logFile,
    prs: [
      {
        number: 7,
        state: "OPEN",
        headRefName: "fix/urgencia-login",
        headRefOid: tip,
        baseRefName: "main",
        mergedAt: null,
        mergeCommit: null,
      },
    ],
  });
  const runDocs = makeFixDocsRunner(root, ghBin);

  const parsed = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout);
  assert.deepEqual(parsed.contextStatus, {
    integration: "not-merged",
    source: "main",
    workspace: "clean",
    pullRequest: { number: 7, state: "open" },
    prLookup: "available",
    additionalCommits: false,
  });

  const human = runDocs(fixDir, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /PR #7 abierta/);
  assert.match(human.stdout, /CI verde/);
  assert.match(human.stdout, /integración pendiente en main/);
  assert.doesNotMatch(human.stdout, /integrada en main/);
  assert.doesNotMatch(human.stdout, /integrada por la PR/);

  const calls = await readFile(logFile, "utf8");
  assert.match(calls, /pr list --state all --head fix\/urgencia-login --base main --limit 20/);
  const viewed = [...calls.matchAll(/pr view (\d+)/g)].map((match) => match[1]);
  assert.ok(viewed.length > 0);
  assert.ok(viewed.every((number) => number === "7"));
  assert.doesNotMatch(calls, /pr checks/);
  assert.doesNotMatch(calls, /run list/);
});

test("F06 --estado confirma la integración por una PR integrada que apunta al tip y descarta una histórica", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);
  const tip = runGit(["rev-parse", "HEAD"], fixDir);
  const oldHead = runGit(["rev-parse", "HEAD~1"], fixDir);
  const ghBin = await makeFixGh({
    prs: [
      {
        number: 4,
        state: "CLOSED",
        headRefName: "fix/urgencia-login",
        headRefOid: oldHead,
        baseRefName: "main",
        mergedAt: null,
        mergeCommit: null,
      },
      {
        number: 8,
        state: "MERGED",
        headRefName: "fix/urgencia-login",
        headRefOid: tip,
        baseRefName: "main",
        mergedAt: "2026-12-09T10:00:00Z",
        mergeCommit: { oid: tip },
      },
    ],
  });
  const runDocs = makeFixDocsRunner(root, ghBin);
  const parsed = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(parsed, {
    integration: "merged",
    source: "pull-request",
    workspace: "clean",
    pullRequest: { number: 8, state: "merged" },
    prLookup: "available",
    additionalCommits: false,
  });
  const human = runDocs(fixDir, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /PR #8 integrada/);
  assert.match(human.stdout, /integrada por la PR #8/);
  assert.match(human.stdout, /confirma la integración del tip/);
  assert.match(human.stdout, /sin trabajo local pendiente/);
  assert.doesNotMatch(human.stdout, /PR #4/);
  assert.doesNotMatch(human.stdout, /commits posteriores/);

  // Una PR integrada cuya cabeza es ancestro del tip no confirma los commits
  // posteriores: la rama no está terminada y no se anuncia CI verde del tip.
  await writeFile(path.join(fixDir, "nota-fix.md"), "cambio posterior\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: posterior"], fixDir);
  const ancestorGh = await makeFixGh({
    prs: [
      {
        number: 5,
        state: "MERGED",
        headRefName: "fix/urgencia-login",
        headRefOid: tip,
        baseRefName: "main",
        mergedAt: "2026-12-08T10:00:00Z",
        mergeCommit: { oid: tip },
      },
    ],
  });
  const runAncestor = makeFixDocsRunner(root, ancestorGh);
  const historical = JSON.parse(runAncestor(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(historical, {
    integration: "not-merged",
    source: "main",
    workspace: "clean",
    pullRequest: { number: 5, state: "merged" },
    prLookup: "available",
    additionalCommits: true,
  });
  const ancestorHuman = runAncestor(fixDir, ["--estado"]);
  assert.equal(ancestorHuman.status, 0, ancestorHuman.stderr);
  assert.match(ancestorHuman.stdout, /PR #5 integrada/);
  assert.match(ancestorHuman.stdout, /commits posteriores/);
  assert.match(ancestorHuman.stdout, /no des la rama por terminada/);
  assert.doesNotMatch(ancestorHuman.stdout, /integrada en main/);
  assert.doesNotMatch(ancestorHuman.stdout, /sin trabajo local pendiente/);
  assert.doesNotMatch(ancestorHuman.stdout, /CI verde/);
});

test("F07 --estado informa de una PR cerrada sin integrar sin anunciar éxito", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);
  const tip = runGit(["rev-parse", "HEAD"], fixDir);
  const ghBin = await makeFixGh({
    prs: [
      {
        number: 10,
        state: "CLOSED",
        headRefName: "fix/urgencia-login",
        headRefOid: tip,
        baseRefName: "main",
        mergedAt: null,
        mergeCommit: null,
      },
    ],
  });
  const runDocs = makeFixDocsRunner(root, ghBin);
  const parsed = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(parsed, {
    integration: "not-merged",
    source: "main",
    workspace: "clean",
    pullRequest: { number: 10, state: "closed" },
    prLookup: "available",
    additionalCommits: false,
  });
  const human = runDocs(fixDir, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /PR #10 cerrada sin integrar/);
  assert.match(human.stdout, /se cerró sin integrar/);
  assert.match(human.stdout, /siguen pendientes/);
  assert.doesNotMatch(human.stdout, /integrada en main/);
  assert.doesNotMatch(human.stdout, /integrada por la PR/);
  assert.doesNotMatch(human.stdout, /no hay trabajo local pendiente/);

  // Integración local desconocida: no se afirma que los commits sigan pendientes.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-fix-remote-"));
  runGit(["init", "--bare", remoteDir.replace(/\\/g, "/")]);
  runGit(["remote", "add", "origin", remoteDir.replace(/\\/g, "/")]);
  const unknown = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(unknown, {
    integration: "unknown",
    source: "none",
    workspace: "clean",
    pullRequest: { number: 10, state: "closed" },
    prLookup: "available",
    additionalCommits: false,
  });
  const unknownHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(unknownHuman.status, 0, unknownHuman.stderr);
  assert.match(unknownHuman.stdout, /integración sin confirmar/);
  assert.match(unknownHuman.stdout, /no constan integrados/);
  assert.doesNotMatch(unknownHuman.stdout, /siguen pendientes/);
  assert.doesNotMatch(unknownHuman.stdout, /integrada en main/);
});

test("F08 --estado declara información remota no disponible sin inventar verde ni integración", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);
  const failingGh = await makeFixGh({ fail: true });
  const runDocs = makeFixDocsRunner(root, failingGh);

  // Remoto configurado sin `origin/main`: la negativa local no es evidencia
  // remota y, sin proveedor, la integración queda desconocida.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-fix-remote-"));
  runGit(["init", "--bare", remoteDir.replace(/\\/g, "/")]);
  runGit(["remote", "add", "origin", remoteDir.replace(/\\/g, "/")]);
  const withoutProvider = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(withoutProvider, {
    integration: "unknown",
    source: "none",
    workspace: "clean",
    pullRequest: null,
    prLookup: "unavailable",
    additionalCommits: null,
  });
  const human = runDocs(fixDir, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /información remota no disponible/);
  assert.match(human.stdout, /integración sin confirmar/);
  assert.doesNotMatch(human.stdout, /PR #/);
  assert.doesNotMatch(human.stdout, /integrada en main/);

  // JSON inválido del proveedor: no es «sin PR», es consulta no disponible.
  const invalidGh = await makeFakeGh(['process.stdout.write("no es json");']);
  const invalid = JSON.parse(makeFixDocsRunner(root, invalidGh)(fixDir, ["--estado", "--json"]).stdout)
    .contextStatus;
  assert.equal(invalid.prLookup, "unavailable");
  assert.equal(invalid.pullRequest, null);

  // Binario ausente: tampoco se interpreta como «sin PR».
  const missing = JSON.parse(
    makeFixDocsRunner(root, path.join(root, "no-existe-gh"))(fixDir, ["--estado", "--json"]).stdout,
  ).contextStatus;
  assert.equal(missing.prLookup, "unavailable");
  assert.equal(missing.pullRequest, null);

  // Una prueba local positiva de integración sigue siendo válida sin proveedor.
  runGit(["merge", "--no-ff", "fix/urgencia-login", "-m", "merge: fix"]);
  const merged = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(merged, {
    integration: "merged",
    source: "main",
    workspace: "clean",
    pullRequest: null,
    prLookup: "unavailable",
    additionalCommits: false,
  });
  const mergedHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(mergedHuman.status, 0, mergedHuman.stderr);
  assert.match(mergedHuman.stdout, /información remota no disponible/);
  assert.match(mergedHuman.stdout, /integrada en main/);
});

test("F09 --estado no deja que una PR histórica oculte una más reciente ni el trabajo posterior", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);
  const firstHead = runGit(["rev-parse", "HEAD"], fixDir);
  await writeFile(path.join(fixDir, "nota-fix.md"), "segundo\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: segundo"], fixDir);
  const secondHead = runGit(["rev-parse", "HEAD"], fixDir);
  await writeFile(path.join(fixDir, "nota-fix.md"), "tercero\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: tercero"], fixDir);

  const ghBin = await makeFixGh({
    prs: [
      {
        number: 5,
        state: "MERGED",
        headRefName: "fix/urgencia-login",
        headRefOid: firstHead,
        baseRefName: "main",
        mergedAt: "2026-12-01T10:00:00Z",
        mergeCommit: { oid: firstHead },
      },
      {
        number: 6,
        state: "OPEN",
        headRefName: "fix/urgencia-login",
        headRefOid: secondHead,
        baseRefName: "main",
        mergedAt: null,
        mergeCommit: null,
      },
    ],
  });
  const runDocs = makeFixDocsRunner(root, ghBin);
  const parsed = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(parsed, {
    integration: "not-merged",
    source: "main",
    workspace: "clean",
    pullRequest: { number: 6, state: "open" },
    prLookup: "available",
    additionalCommits: true,
  });
  const human = runDocs(fixDir, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /PR #6 abierta/);
  assert.match(human.stdout, /commits posteriores/);
  assert.match(human.stdout, /no des la rama por terminada/);
  assert.doesNotMatch(human.stdout, /PR #5/);
  assert.doesNotMatch(human.stdout, /integrada en main/);
  // La cabeza de la PR no es el tip: no se consulta ni se anuncia CI verde.
  assert.doesNotMatch(human.stdout, /CI verde/);
});

test("F09 --estado tolera headRefOid ausente y no asocia PR de otra base; normaliza estados", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);

  // Sin commit de cabeza: la PR se muestra, pero la relación con el tip no se
  // puede determinar y `additionalCommits` queda `null`.
  const nullHeadGh = await makeFixGh({
    prs: [
      {
        number: 12,
        state: "OPEN",
        headRefName: "fix/urgencia-login",
        headRefOid: null,
        baseRefName: "main",
        mergedAt: null,
        mergeCommit: null,
      },
    ],
  });
  const runNullHead = makeFixDocsRunner(root, nullHeadGh);
  const nullHead = JSON.parse(runNullHead(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(nullHead, {
    integration: "not-merged",
    source: "main",
    workspace: "clean",
    pullRequest: { number: 12, state: "open" },
    prLookup: "available",
    additionalCommits: null,
  });
  const nullHeadHuman = runNullHead(fixDir, ["--estado"]);
  assert.equal(nullHeadHuman.status, 0, nullHeadHuman.stderr);
  assert.match(nullHeadHuman.stdout, /PR #12 abierta/);
  assert.match(nullHeadHuman.stdout, /integración pendiente en main/);
  assert.match(nullHeadHuman.stdout, /no está confirmada/);

  // PR de otra base: no se asocia aunque el nombre de rama coincida.
  const otherBaseGh = await makeFixGh({
    prs: [
      {
        number: 14,
        state: "open",
        headRefName: "fix/urgencia-login",
        headRefOid: null,
        baseRefName: "release",
        mergedAt: null,
        mergeCommit: null,
      },
    ],
  });
  const runOtherBase = makeFixDocsRunner(root, otherBaseGh);
  const otherBase = JSON.parse(runOtherBase(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.equal(otherBase.prLookup, "available");
  assert.equal(otherBase.pullRequest, null);
  const otherBaseHuman = runOtherBase(fixDir, ["--estado"]);
  assert.equal(otherBaseHuman.status, 0, otherBaseHuman.stderr);
  assert.doesNotMatch(otherBaseHuman.stdout, /PR #/);

  // Estado en minúsculas: se normaliza al contrato (`open`).
  const lowerGh = await makeFixGh({
    prs: [
      {
        number: 15,
        state: "open",
        headRefName: "fix/urgencia-login",
        headRefOid: null,
        baseRefName: "main",
        mergedAt: null,
        mergeCommit: null,
      },
    ],
  });
  const runLower = makeFixDocsRunner(root, lowerGh);
  const lower = JSON.parse(runLower(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(lower.pullRequest, { number: 15, state: "open" });

  // SHA de cabeza desconocido en el repo local: no rompe ni se interpreta como ancestro;
  // una PR integrada sin relación determinable explica la limitación.
  const unknownSha = "0123456789abcdef0123456789abcdef01234567";
  const unknownGh = await makeFixGh({
    prs: [
      {
        number: 13,
        state: "MERGED",
        headRefName: "fix/urgencia-login",
        headRefOid: unknownSha,
        baseRefName: "main",
        mergedAt: "2026-12-09T10:00:00Z",
        mergeCommit: { oid: unknownSha },
      },
    ],
  });
  const runUnknown = makeFixDocsRunner(root, unknownGh);
  const unknown = JSON.parse(runUnknown(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(unknown, {
    integration: "not-merged",
    source: "main",
    workspace: "clean",
    pullRequest: { number: 13, state: "merged" },
    prLookup: "available",
    additionalCommits: null,
  });
  const unknownHuman = runUnknown(fixDir, ["--estado"]);
  assert.equal(unknownHuman.status, 0, unknownHuman.stderr);
  assert.match(unknownHuman.stdout, /PR #13 integrada/);
  assert.match(unknownHuman.stdout, /no se pudo comprobar si su cabeza corresponde al tip/);
  assert.match(unknownHuman.stdout, /integración del tip no está confirmada/);
  assert.doesNotMatch(unknownHuman.stdout, /no se pudo demostrar la integración de los commits/);
});

test("F09 --estado identifica referencias locales sin actualizar y no deduce integración de la ausencia de PR", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);
  const ghBin = await makeFixGh();
  const runDocs = makeFixDocsRunner(root, ghBin);

  const parsed = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout).contextStatus;
  assert.deepEqual(parsed, {
    integration: "not-merged",
    source: "main",
    workspace: "clean",
    pullRequest: null,
    prLookup: "available",
    additionalCommits: null,
  });
  const human = runDocs(fixDir, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /referencia local sin actualizar/);
  assert.match(human.stdout, /sin --fetch/);
  assert.match(human.stdout, /integración pendiente en main/);
  assert.doesNotMatch(human.stdout, /integrada en main/);
  assert.doesNotMatch(human.stdout, /PR #/);

  // Sin remoto configurado, `--fetch` correcto no puede refrescar: se explicita.
  const fetchedNoRemote = runDocs(fixDir, ["--estado", "--fetch"]);
  assert.equal(fetchedNoRemote.status, 0, fetchedNoRemote.stderr);
  assert.match(fetchedNoRemote.stdout, /sin remoto configurado/);
  assert.doesNotMatch(fetchedNoRemote.stdout, /referencia local sin actualizar/);

  // Remoto bare accesible: el fetch real funciona y no queda etiqueta de frescura.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-fix-fetch-"));
  runGit(["init", "--bare", remoteDir.replace(/\\/g, "/")]);
  runGit(["remote", "add", "origin", remoteDir.replace(/\\/g, "/")]);
  runGit(["push", "origin", "main"]);
  const fetchedOk = runDocs(fixDir, ["--estado", "--fetch"]);
  assert.equal(fetchedOk.status, 0, fetchedOk.stderr);
  assert.doesNotMatch(fetchedOk.stdout, /referencia local sin actualizar/);
  assert.doesNotMatch(fetchedOk.stdout, /sin remoto configurado/);
  assert.doesNotMatch(fetchedOk.stdout, /no se pudo actualizar origin/);
  assert.equal(fetchedOk.stderr, "");

  // Remoto inaccesible: el fetch falla, se avisa y no se finge frescura.
  runGit(["remote", "set-url", "origin", path.join(remoteDir, "no-existe.git").replace(/\\/g, "/")]);
  const fetchedFail = runDocs(fixDir, ["--estado", "--fetch"]);
  assert.equal(fetchedFail.status, 0, fetchedFail.stderr);
  assert.match(fetchedFail.stderr, /aviso: no se pudo actualizar origin con --fetch/);
  assert.match(fetchedFail.stdout, /no se pudo actualizar origin/);
  assert.doesNotMatch(fetchedFail.stdout, /referencia local sin actualizar/);
});

test("--estado --self omite llamadas gh pr view / run list para otros carriles", async () => {
  const { root, wtA } = await makeParallelLanesProject();
  const binDir = await mkdtemp(path.join(tmpdir(), "docs-sync-fake-gh-"));
  const ghLog = path.join(binDir, "gh-calls.log");
  const fakeScript = path.join(binDir, "fake-gh.mjs");
  await writeFile(
    fakeScript,
    [
      'import { appendFileSync } from "node:fs";',
      `const logFile = ${JSON.stringify(ghLog)};`,
      'const args = process.argv.slice(2);',
      'appendFileSync(logFile, args.join(" ") + "\\n", "utf8");',
      'if (args[0] === "pr" && args[1] === "list") {',
      '  process.stdout.write(JSON.stringify([{ number: 10, headRefName: "feat/cambio-a-1" }, { number: 20, headRefName: "feat/cambio-b-1" }]));',
      '} else if (args[0] === "pr" && args[1] === "view") {',
      '  process.stdout.write(JSON.stringify({ statusCheckRollup: [{ conclusion: "SUCCESS" }] }));',
      '} else {',
      '  process.stdout.write("[]");',
      '}',
    ].join("\n"),
    "utf8",
  );
  const ghBin = process.platform === "win32" ? path.join(binDir, "gh.cmd") : path.join(binDir, "gh");
  if (process.platform === "win32") {
    await writeFile(
      ghBin,
      `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`,
      "utf8",
    );
  } else {
    await writeFile(ghBin, `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`, {
      encoding: "utf8",
      mode: 0o755,
    });
  }

  const res = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado", "--self"],
    {
      cwd: wtA,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(normalizeEstado(res.stdout), /\| `cambio-a` \| 0\/2 \| 1 \| `feat\/cambio-a-1` \| #10 \| verde \|/);
  const calls = await readFile(ghLog, "utf8");
  assert.match(calls, /pr view 10/);
  assert.doesNotMatch(calls, /pr view 20/);
  assert.doesNotMatch(calls, /cambio-b-1/);
});

test("--estado bloquea ante 2 rondas seguidas con la misma Review-Causa o 3 rondas y expone automation en --json", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  const tasksPath = path.join(root, "openspec", "changes", "nuevo", "tasks.md");
  await writeFile(
    path.join(root, "harness.config.json"),
    JSON.stringify({
      automation: {
        openPr: "auto",
        merge: "ask",
        pauseAfterHard: false,
        ambiguity: "fail",
        domainCollision: "stop",
      },
    }),
    "utf8",
  );
  // 2 rondas consecutivas con causa: test sobre el mismo alcance -> bloqueado temprano.
  await writeFile(
    tasksPath,
    [
      "# Tareas",
      "",
      "## 1. A",
      "",
      "- [x] 1.1 [HARD] Hecha (test: unit)",
      "- [ ] 1.2 Pendiente (test: unit)",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:00 |",
      "| 1.1 | CAMBIOS NECESARIOS · causa: test · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:10 |",
      "| 1.1 (delta) | CAMBIOS NECESARIOS · causa: test · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:20 |",
      "",
    ].join("\n"),
    "utf8",
  );

  const res = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado", "--json"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.automation.openPr, "auto");
  assert.equal(parsed.automation.pauseAfterHard, false);
  assert.equal(parsed.rows[0].estado, "bloqueado");
  assert.match(parsed.rows[0].motivo, /misma Review-Causa \(test\) en 2 rondas de 1\.1/);
  assert.equal(parsed.command, "—");

  // 3 rondas con causas distintas también bloquea por tope de 3 rondas.
  await writeFile(
    tasksPath,
    [
      "# Tareas",
      "",
      "## 1. A",
      "",
      "- [x] 1.1 [HARD] Hecha (test: unit)",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:00 |",
      "| 1.1 | CAMBIOS NECESARIOS · causa: brief · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:10 |",
      "| 1.1 (delta) | CAMBIOS NECESARIOS · causa: test · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:20 |",
      "| 1.1 (delta) | CAMBIOS NECESARIOS · causa: alcance · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:30 |",
      "",
    ].join("\n"),
    "utf8",
  );
  const res3 = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado", "--json"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(res3.status, 0, res3.stderr);
  const parsed3 = JSON.parse(res3.stdout);
  assert.equal(parsed3.rows[0].estado, "bloqueado");
  assert.match(parsed3.rows[0].motivo, /tope de 3 rondas en revisión de 1\.1/);
  assert.equal(parsed3.command, "—");
});

test("--decide devuelve acción, lote por nivel, modelo, revisión del primer lote y prompt sin ensuciar el árbol", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  await writeFile(
    path.join(root, "harness.config.json"),
    JSON.stringify({
      models: {
        implementHard: "prov/impl-hard#high",
        implementNormal: "prov/impl-normal",
        implementFast: "prov/impl-fast",
        reviewHard: "prov/rev-hard#high",
        reviewNormal: "prov/rev-normal",
        reviewFast: "prov/rev-fast",
      },
      automation: {
        openPr: "ask",
        merge: "ask",
        pauseAfterHard: true,
        ambiguity: "fail",
        domainCollision: "stop",
      },
    }),
    "utf8",
  );
  const tasksPath = path.join(root, "openspec", "changes", "nuevo", "tasks.md");
  const renderTasks = (lines, reviews = []) =>
    [
      "# Tareas",
      "",
      "## 1. Núcleo",
      "> Entrega: flujo completo · Dominios: api",
      "",
      ...lines,
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:00 |",
      ...reviews,
      "",
    ].join("\n");

  const initialLines = [
    "- [ ] 1.1 [HARD] Dominio (test: unit)",
    "- [ ] 1.2 Servicio (test: integration)",
    "- [ ] 1.3 Endpoint (test: integration)",
    "- [ ] 1.4 Vista (test: e2e)",
    "- [ ] 1.5 [FAST] Copy (test: none)",
    "- [ ] 1.6 [FAST] Docs (test: none)",
  ];
  await writeFile(tasksPath, renderTasks(initialLines), "utf8");
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: prepara plan completo"]);

  const decide = (cwd, extra = []) => {
    const res = spawnSync(
      process.execPath,
      [path.join(root, "scripts", "docs-sync.mjs"), "--decide", ...extra],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  // 1. Sin carril todavía -> open-lane.
  const dOpen = decide(root);
  assert.equal(dOpen.state, "lane-missing");
  assert.equal(dOpen.action, "open-lane");

  // Abre worktree del bloque 1.
  const wt = path.join(root, "paralelo", "nuevo-1");
  runGit(["worktree", "add", "-b", "feat/nuevo-1", wt]);
  const wtTasks = path.join(wt, "openspec", "changes", "nuevo", "tasks.md");

  // 2. Tarea [HARD] lista -> implement 1 a 1 con implementHard.
  const dHard = decide(wt);
  assert.equal(dHard.state, "task-ready");
  assert.equal(dHard.action, "implement");
  assert.deepEqual(dHard.tasks, ["1.1"]);
  assert.equal(dHard.level, "HARD");
  assert.equal(dHard.model, "prov/impl-hard#high");
  assert.equal(runGit(["status", "--porcelain"], wt), "", "--decide no ensucia el worktree");

  // 3. 1.1 [HARD] hecha sin revisión -> review-pending tiene prioridad sobre 1.2 lista.
  const afterHard = [...initialLines];
  afterHard[0] = "- [x] 1.1 [HARD] Dominio (test: unit)";
  await writeFile(wtTasks, renderTasks(afterHard), "utf8");
  runGit(["add", "."], wt);
  runGit(["commit", "-m", "feat: 1.1"], wt);

  const dRevHard = decide(wt);
  assert.equal(dRevHard.state, "review-pending");
  assert.equal(dRevHard.action, "review");
  assert.equal(dRevHard.reviewScope, "1.1");
  assert.equal(dRevHard.model, "prov/rev-hard#high");

  // 4. 1.1 aprobada -> lote NORMAL de 3 tareas [1.2, 1.3, 1.4] con implementNormal.
  const rev11 = "| 1.1 | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:15 |";
  await writeFile(wtTasks, renderTasks(afterHard, [rev11]), "utf8");
  runGit(["add", "."], wt);
  runGit(["commit", "-m", "chore: registra revision 1.1"], wt);

  const dNormal = decide(wt);
  assert.equal(dNormal.state, "task-ready");
  assert.equal(dNormal.action, "implement");
  assert.deepEqual(dNormal.tasks, ["1.2", "1.3", "1.4"]);
  assert.equal(dNormal.level, "NORMAL");
  assert.equal(dNormal.model, "prov/impl-normal");

  // 5. Lote [FAST] tras aprobar 1.2-1.4 -> [1.5, 1.6] con implementFast.
  const afterNormal = afterHard.map((l, i) => (i <= 3 ? l.replace("- [ ]", "- [x]") : l));
  const revNormal = "| 1.2-1.4 | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:30 |";
  await writeFile(wtTasks, renderTasks(afterNormal, [rev11, revNormal]), "utf8");
  runGit(["add", "."], wt);
  runGit(["commit", "-m", "feat: 1.2-1.4 aprobadas"], wt);

  const dFast = decide(wt);
  assert.equal(dFast.state, "task-ready");
  assert.equal(dFast.action, "implement");
  assert.deepEqual(dFast.tasks, ["1.5", "1.6"]);
  assert.equal(dFast.level, "FAST");
  assert.equal(dFast.model, "prov/impl-fast");

  // 6. Bloque completo y sin revisar 1.5-1.6 -> review-pending cierre de bloque.
  const allDone = afterNormal.map((l) => l.replace("- [ ]", "- [x]"));
  await writeFile(wtTasks, renderTasks(allDone, [rev11, revNormal]), "utf8");
  runGit(["add", "."], wt);
  runGit(["commit", "-m", "feat: 1.5-1.6"], wt);

  const dRevClose = decide(wt);
  assert.equal(dRevClose.state, "review-pending");
  assert.equal(dRevClose.action, "review");
  assert.equal(dRevClose.reviewScope, "1.5-1.6");
  assert.equal(dRevClose.model, "prov/rev-fast");

  // 7. 1.5-1.6 aprobadas y sin PR -> block-complete con prompt confirm-open-pr (openPr=ask).
  const revFast = "| 1.5-1.6 | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:45 |";
  await writeFile(wtTasks, renderTasks(allDone, [rev11, revNormal, revFast]), "utf8");
  runGit(["add", "."], wt);
  runGit(["commit", "-m", "chore: registra revision 1.5-1.6"], wt);

  const dClose = decide(wt);
  assert.equal(dClose.state, "block-complete");
  assert.equal(dClose.action, "close-block");
  assert.equal(dClose.prompt, "confirm-open-pr");
});

// --------------------------------------------------------------- (externa)
// Una tarea `(externa)` se verifica tras desplegar: no la puede cerrar el
// implementer y `docs-sync` no debe proponerla a `/coordinar` ni archivar el
// cambio mientras siga pendiente.
const EXTERNAL_PLAN_TASKS = `# Tareas

## 1. Implementación
> Entrega: código · Dominios: backend

- [x] 1.1 Base
- [ ] 1.2 Siguiente
- [ ] 1.3 Verificar en pre (cubre escenario: despliegue). \`(test: none)\` \`(externa)\`
`;

test("--plan marca (externa), la excluye de siguientes y la expone en externas", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(project.tasks, EXTERNAL_PLAN_TASKS, "utf8");

  const result = runPlan(project.root);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  const byId = new Map(plan.tareas.map((t) => [t.id, t]));
  assert.equal(byId.get("1.3").externa, true);
  assert.equal(byId.get("1.2").externa, false);
  assert.ok(!byId.get("1.3").texto.includes("(externa)"), byId.get("1.3").texto);
  assert.ok(!byId.get("1.3").texto.includes("test: none"), byId.get("1.3").texto);
  assert.deepEqual(plan.externas, ["1.3"]);
  assert.deepEqual(plan.siguientes.map((t) => t.id), ["1.2"]);

  // Con la última implementable hecha, la externa pendiente no se propone.
  await writeFile(project.tasks, EXTERNAL_PLAN_TASKS.replace("- [ ] 1.2", "- [x] 1.2"), "utf8");
  const done = runPlan(project.root);
  assert.equal(done.status, 0, done.stderr);
  const donePlan = JSON.parse(done.stdout);
  assert.deepEqual(donePlan.siguientes, []);
  assert.deepEqual(donePlan.externas, ["1.3"]);
});

test("--plan falla si (externa) no declara (test: none)", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Verificar (externa)\n",
    "utf8",
  );
  const missing = runPlan(project.root);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /\(externa\) exige \(test: none\)/);

  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Verificar (test: unit) (externa)\n",
    "utf8",
  );
  const unit = runPlan(project.root);
  assert.equal(unit.status, 1);
  assert.match(unit.stderr, /\(externa\) exige \(test: none\)/);
});

test("--plan falla si una tarea no externa depende de una (externa), explícita o implícitamente", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Verificar (test: none) (externa)\n- [ ] 1.2 Implementar (test: unit) (dep: 1.1)\n",
    "utf8",
  );
  const explicit = runPlan(project.root);
  assert.equal(explicit.status, 1);
  assert.match(
    explicit.stderr,
    /no puede depender explícitamente de la verificación externa 1\.1/,
  );

  // Con la (externa) antes en el mismo bloque, la implementable hereda la
  // dependencia implícita y el mensaje lo distingue de la explícita.
  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Verificar (test: none) (externa)\n- [ ] 1.2 Implementar (test: unit)\n",
    "utf8",
  );
  const implicit = runPlan(project.root);
  assert.equal(implicit.status, 1);
  assert.match(
    implicit.stderr,
    /tarea 1\.2: hereda la dependencia implícita de la verificación externa 1\.1 \(mismo bloque\)/,
  );
  assert.doesNotMatch(implicit.stderr, /explícitamente/);

  // La externa al final del bloque no bloquea a la implementable anterior.
  await writeFile(
    project.tasks,
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Implementar (test: unit)\n- [ ] 1.2 Verificar (test: none) (externa)\n",
    "utf8",
  );
  const last = runPlan(project.root);
  assert.equal(last.status, 0, last.stderr);
});

async function makeEstadoProjectExterna() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [x] 1.1 Implementada",
    "- [ ] 1.2 Verificar en pre (test: none) (externa)",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "| 1.1 (bloque 1) | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 13:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "externa"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

async function makeEstadoProjectExternaMerged() {
  const root = await makeEstadoProjectExterna();
  spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "rama.txt"), "x\n", "utf8");
  spawnSync("git", ["add", "rama.txt"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "rama"],
    { cwd: root, encoding: "utf8" },
  );
  spawnSync("git", ["switch", "main"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "merge", "--no-ff", "feat/nuevo-1", "-m", "merge"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

test("--decide devuelve external-pending/noop cuando solo queda una verificación externa", async () => {
  const root = await makeEstadoProjectExterna();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--decide"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const decision = JSON.parse(result.stdout);

  assert.equal(decision.state, "external-pending");
  assert.equal(decision.action, "noop");
  assert.deepEqual(decision.tasks, ["1.2"]);
  assert.equal(decision.reason, "verificación externa pendiente (1.2)");
  assert.equal(decision.command, "—");
});

test("--estado no propone /coordinar ni archiva con una verificación externa pendiente", async () => {
  const root = await makeEstadoProjectExterna();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: —$/m);
  assert.match(out, /^MOTIVO: verificación externa pendiente \(1\.2\)$/m);
  assert.match(out, /\| externo \| verificación externa pendiente \(1\.2\) \|/);
  assert.match(out, /^SECUENCIA nuevo · 1\/2$/m);
  assert.match(out, /^\[hecho\] \/coordinar nuevo 1$/m);
  assert.match(out, /^\[siguiente\] verificación externa \(1\.2\)$/m);
  assert.match(out, /^\[pendiente\] \/opsx-archive nuevo$/m);
  assert.doesNotMatch(out, /^COMANDO: \/coordinar/m);

  // El paso de verificación externa va antes del archivo.
  const externalStep = out.indexOf("verificación externa (1.2)");
  const archiveStep = out.indexOf("[pendiente] /opsx-archive nuevo");
  assert.ok(externalStep !== -1 && externalStep < archiveStep);
});

test("--estado marca mergear bloque N hecho y el carril mergeado con la verificación externa pendiente", async () => {
  const root = await makeEstadoProjectExternaMerged();
  const fromMain = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(fromMain.status, 0, fromMain.stderr);
  const mainOut = normalizeEstado(fromMain.stdout);
  assert.match(mainOut, /^COMANDO: —$/m);
  assert.match(mainOut, /^MOTIVO: verificación externa pendiente \(1\.2\)$/m);
  assert.match(mainOut, /^\[hecho\] mergear bloque 1$/m);
  assert.match(mainOut, /^\[siguiente\] verificación externa \(1\.2\)$/m);
  assert.match(mainOut, /^\[pendiente\] \/opsx-archive nuevo$/m);

  // Dentro del worktree del bloque mergeado, el carril se muestra mergeado.
  const lane = path.join(root, "paralelo", "nuevo-1");
  assert.equal(
    spawnSync("git", ["worktree", "add", lane, "feat/nuevo-1"], {
      cwd: root,
      encoding: "utf8",
    }).status,
    0,
  );
  const inLane = spawnSync(
    process.execPath,
    [path.join(lane, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: lane, encoding: "utf8" },
  );
  assert.equal(inLane.status, 0, inLane.stderr);
  const laneOut = normalizeEstado(inLane.stdout);

  assert.match(laneOut, /^CARRIL: nuevo 1 \(feat\/nuevo-1\)$/m);
  assert.match(
    laneOut,
    /\| mergeado \| carril ya mergeado \(cierra el worktree desde main\); verificación externa pendiente \(1\.2\) \|/,
  );
  assert.match(laneOut, /^\[hecho\] mergear bloque 1$/m);
  assert.match(laneOut, /^\[siguiente\] verificación externa \(1\.2\)$/m);
  assert.match(laneOut, /^\[pendiente\] \/opsx-archive nuevo$/m);
  assert.doesNotMatch(laneOut, /^COMANDO: \/coordinar/m);
});

async function makeEstadoProjectSoloExterna() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [ ] 1.1 Verificar en pre (test: none) (externa)",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "externa"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

test("--estado no da por hecho un bloque con solo tareas (externa) y muestra su verificación", async () => {
  const root = await makeEstadoProjectSoloExterna();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  // Sin tarea implementable no hay bloque implementado: el conjunto vacío de
  // implementables no puede marcar `[hecho]` el paso de /coordinar.
  assert.match(out, /^\[pendiente\] \/coordinar nuevo 1$/m);
  assert.doesNotMatch(out, /^\[hecho\] \/coordinar nuevo 1$/m);
  assert.match(out, /^\[siguiente\] verificación externa \(1\.1\)$/m);
  assert.match(out, /^\[pendiente\] \/opsx-archive nuevo$/m);
});

// ------------------------------------------- 2.3 presentación y contrato JSON
test("--estado --json declara la procedencia del fetch en warnings con la misma frase que la ficha", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = await makeFixWorktree(root, runGit);
  const ghBin = await makeFixGh();
  const runDocs = makeFixDocsRunner(root, ghBin);

  // Sin `--fetch`: el JSON no afirma frescura ni deja el humano sin explicar.
  const sinFetch = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout);
  assert.ok(sinFetch.warnings.includes("referencia local sin actualizar (sin --fetch)"));
  const sinFetchHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(sinFetchHuman.status, 0, sinFetchHuman.stderr);
  assert.match(sinFetchHuman.stdout, /referencia local sin actualizar \(sin --fetch\)/);

  // `--fetch` sin remoto configurado: se explica en ambas representaciones.
  const sinRemoto = JSON.parse(runDocs(fixDir, ["--estado", "--fetch", "--json"]).stdout);
  assert.ok(sinRemoto.warnings.includes("sin remoto configurado"));
  assert.equal(sinRemoto.warnings.includes("referencia local sin actualizar (sin --fetch)"), false);
  const sinRemotoHuman = runDocs(fixDir, ["--estado", "--fetch"]);
  assert.equal(sinRemotoHuman.status, 0, sinRemotoHuman.stderr);
  assert.match(sinRemotoHuman.stdout, /sin remoto configurado/);

  // `--fetch` fallido: el error de actualización también viaja al JSON.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-json-fetch-"));
  runGit(["init", "--bare", remoteDir.replace(/\\/g, "/")]);
  runGit(["remote", "add", "origin", path.join(remoteDir, "no-existe.git").replace(/\\/g, "/")]);
  const fallido = JSON.parse(runDocs(fixDir, ["--estado", "--fetch", "--json"]).stdout);
  assert.ok(fallido.warnings.includes("no se pudo actualizar origin"));
  const fallidoHuman = runDocs(fixDir, ["--estado", "--fetch"]);
  assert.equal(fallidoHuman.status, 0, fallidoHuman.stderr);
  assert.match(fallidoHuman.stdout, /no se pudo actualizar origin/);
  assert.doesNotMatch(fallidoHuman.stdout, /referencia local sin actualizar/);

  // Fuera del fix el humano no muestra el aviso de fetch: el JSON tampoco.
  const laneFetch = JSON.parse(runDocs(path.join(root, "paralelo", "cambio-a-1"), ["--estado", "--fetch", "--json"]).stdout);
  assert.deepEqual(laneFetch.warnings, []);
});
// ---------------------------------------------------- 1.3 presentación y JSON
// Sin filas no se dibuja tabla (ni la fila ficticia de guiones): la ficha de la
// corrección o la explicación del contexto ocupan su lugar.
test("--estado sin filas no dibuja tabla vacía y explica corrección, copia, HEAD detached y rama ajena", async () => {
  const { root, runGit } = await makeParallelLanesProject();
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });

  // Fix sin tareas OpenSpec: ficha CORRECCIÓN, no tabla ni secuencia ficticia.
  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/urgencia-login", fixDir]);
  const fix = runDocs(fixDir, ["--estado"]);
  assert.equal(fix.status, 0, fix.stderr);
  assert.match(fix.stdout, /^CORRECCIÓN: fix\/urgencia-login/);
  assert.match(fix.stdout, /integrada en main/);
  assert.match(fix.stdout, /^COMANDO: —$/m);
  assert.doesNotMatch(fix.stdout, /^\| CAMBIO \|/m);
  assert.doesNotMatch(fix.stdout, /^\| — \|/m);
  assert.doesNotMatch(fix.stdout, /^SECUENCIA /m);
  assert.doesNotMatch(fix.stdout, /URGENCIA/);

  const revCopy = path.join(root, ".review", "cambio-a-rev1");
  runGit(["worktree", "add", "--detach", revCopy, "feat/cambio-a-1"]);
  const rev = runDocs(revCopy, ["--estado"]);
  assert.equal(rev.status, 0, rev.stderr);
  assert.match(rev.stdout, /^COPIA DE REVISIÓN: cambio-a bloque 1/);
  assert.match(rev.stdout, /^COMANDO: —$/m);
  assert.doesNotMatch(rev.stdout, /^\| CAMBIO \|/m);

  const detachedDir = path.join(root, "paralelo", "detached-tmp");
  runGit(["worktree", "add", "--detach", detachedDir, "HEAD"]);
  const det = runDocs(detachedDir, ["--estado"]);
  assert.equal(det.status, 0, det.stderr);
  assert.match(det.stdout, /HEAD detached/);
  assert.match(det.stdout, /no implica un rebase/);
  assert.doesNotMatch(det.stdout, /^\| CAMBIO \|/m);

  const otherDir = path.join(root, "paralelo", "suelto");
  runGit(["worktree", "add", "-b", "trabajo/suelto", otherDir]);
  const other = runDocs(otherDir, ["--estado"]);
  assert.equal(other.status, 0, other.stderr);
  assert.match(other.stdout, /no corresponde a ningún carril OpenSpec/);
  assert.doesNotMatch(other.stdout, /^\| CAMBIO \|/m);

  // Vista sin cambios activos: sin tabla, con la explicación del contexto.
  const vacio = await makeEstadoProjectSoloCura();
  const vacioRun = spawnSync(
    process.execPath,
    [path.join(vacio, "scripts", "docs-sync.mjs"), "--estado", "--all"],
    { cwd: vacio, encoding: "utf8" },
  );
  assert.equal(vacioRun.status, 0, vacioRun.stderr);
  assert.doesNotMatch(vacioRun.stdout, /^\| CAMBIO \|/m);
  assert.match(vacioRun.stdout, /hay una tanda de curación pendiente/);

  // U04 sin cambios ni curación: sin tabla, sin secuencia y motivo explícito.
  const vacioSinCura = await makeEstadoProjectVacio();
  const vacioSinCuraRun = spawnSync(
    process.execPath,
    [path.join(vacioSinCura, "scripts", "docs-sync.mjs"), "--estado", "--all"],
    { cwd: vacioSinCura, encoding: "utf8" },
  );
  assert.equal(vacioSinCuraRun.status, 0, vacioSinCuraRun.stderr);
  assert.doesNotMatch(vacioSinCuraRun.stdout, /^\| CAMBIO \|/m);
  assert.doesNotMatch(vacioSinCuraRun.stdout, /SECUENCIA/);
  assert.doesNotMatch(vacioSinCuraRun.stdout, /^CURACIÓN:/m);
  assert.match(vacioSinCuraRun.stdout, /^COMANDO: (\/opsx-propose "<descripción>"|—)$/m);
  assert.match(vacioSinCuraRun.stdout, /^MOTIVO: no hay ningún cambio activo$/m);
});

test("--estado resume otros carriles con su motivo, sin comandos ni CI ajenos", async () => {
  const { root, wtA, wtB, runGit } = await makeParallelLanesProject();
  // cambio-b queda completo pero con el bloque 1 sin mergear: motivo real.
  const tasksB = path.join(wtB, "openspec", "changes", "cambio-b", "tasks.md");
  await writeFile(tasksB, (await readFile(tasksB, "utf8")).replace(/^- \[ \]/gm, "- [x]"), "utf8");
  runGit(["add", "."], wtB);
  runGit(["commit", "-m", "feat: cambio-b hecho"], wtB);

  // Dos PR abiertas (enfocada cambio-a #10 y ajena cambio-b #20) con registro
  // de llamadas a `gh`: el carril enfocado puede consultar su CI, el ajeno no.
  const binDir = await mkdtemp(path.join(tmpdir(), "docs-sync-gh-log-"));
  const ghLog = path.join(binDir, "gh-calls.log");
  const ghBin = await makeFixGh({
    prs: [
      { number: 10, headRefName: "feat/cambio-a-1" },
      { number: 20, headRefName: "feat/cambio-b-1" },
    ],
    logFile: ghLog,
  });
  const runDocs = (args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd: wtA,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });

  const human = runDocs(["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(
    human.stdout,
    /OTROS CARRILES[\s\S]*- cambio-b · bloque 1 · feat\/cambio-b-1 · #20 · mergear · mergea el bloque 1/,
  );
  assert.doesNotMatch(human.stdout, /OTROS CARRILES[\s\S]*\/coordinar cambio-b/);
  const humanCalls = await readFile(ghLog, "utf8");
  assert.match(humanCalls, /pr view 10/, "el carril enfocado sí consulta su propio CI");
  assert.doesNotMatch(humanCalls, /pr view 20/, "el carril ajeno no consulta su CI");

  const jsonRun = runDocs(["--estado", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const json = JSON.parse(jsonRun.stdout);
  const other = json.others.find((entry) => entry.change === "cambio-b");
  assert.equal(other.motivo, "mergea el bloque 1 (#20)");
  assert.equal("command" in other, false, "otros carriles no exponen un comando a ejecutar");
  assert.equal("ci" in other, false, "otros carriles no exponen el CI ajeno en el JSON");
  const jsonCalls = await readFile(ghLog, "utf8");
  assert.doesNotMatch(jsonCalls, /pr view 20/, "--estado --json tampoco consulta el CI ajeno");
});

test("--estado --json añade engine local y warnings con paridad humana y no escribe", async () => {
  const { root, wtA, runGit } = await makeParallelLanesProject();
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });

  // Fuera del fix: claves previas conservadas, engine local y warnings vacías.
  const laneJson = JSON.parse(runDocs(wtA, ["--estado", "--json"]).stdout);
  for (const key of [
    "scope",
    "current",
    "automation",
    "rows",
    "others",
    "command",
    "reason",
    "hint",
    "curation",
    "contextStatus",
  ]) {
    assert.ok(key in laneJson, `falta la clave previa ${key}`);
  }
  assert.equal(laneJson.engine.mode, "local");
  assert.equal(path.resolve(laneJson.engine.root), path.resolve(realpathSync(root)));
  assert.deepEqual(laneJson.warnings, []);
  assert.equal(laneJson.contextStatus, null);

  // Fix con trabajo local: warnings legibles que coinciden con la ficha humana.
  const assertParity = (json, human, expected) => {
    for (const warning of json.warnings) {
      assert.ok(human.includes(warning), `el humano no refleja: ${warning}`);
    }
    for (const warning of expected ?? json.warnings) {
      assert.ok(json.warnings.includes(warning), `el JSON no incluye: ${warning}`);
      assert.ok(human.includes(warning), `el humano no refleja: ${warning}`);
    }
  };
  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/urgencia-login", fixDir]);
  await writeFile(path.join(fixDir, "nota-local.md"), "x\n", "utf8");
  const fixJson = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout);
  const fixHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(fixHuman.status, 0, fixHuman.stderr);
  assert.equal(fixJson.contextStatus.workspace, "dirty");
  assertParity(fixJson, fixHuman.stdout, ["trabajo local pendiente"]);
  // Misma conclusión de integración en humano y JSON.
  assert.equal(fixJson.contextStatus.integration, "merged");
  assert.match(fixHuman.stdout, /commits integrados en main/);

  // `--json` es de solo lectura: el stdout es JSON puro y el árbol no cambia.
  const before = runGit(["status", "--porcelain"], fixDir);
  const jsonRun = runDocs(fixDir, ["--estado", "--json"]);
  assert.doesNotThrow(() => JSON.parse(jsonRun.stdout));
  assert.equal(runGit(["status", "--porcelain"], fixDir), before);

  // PR integrada con commits posteriores: la advertencia aparece en ambas.
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: guarda"], fixDir);
  const firstHead = runGit(["rev-parse", "HEAD"], fixDir);
  await writeFile(path.join(fixDir, "nota-posterior.md"), "y\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: posterior"], fixDir);
  const ghCommits = await makeFixGh({
    prs: [
      {
        number: 5,
        state: "MERGED",
        headRefName: "fix/urgencia-login",
        headRefOid: firstHead,
        baseRefName: "main",
        mergedAt: "2026-12-01T10:00:00Z",
        mergeCommit: { oid: firstHead },
      },
    ],
  });
  const runDocsCommits = makeFixDocsRunner(root, ghCommits);
  const commitsJson = JSON.parse(runDocsCommits(fixDir, ["--estado", "--json"]).stdout);
  const commitsHuman = runDocsCommits(fixDir, ["--estado"]);
  assert.equal(commitsHuman.status, 0, commitsHuman.stderr);
  assert.equal(commitsJson.contextStatus.additionalCommits, true);
  assertParity(commitsJson, commitsHuman.stdout, [
    "commits posteriores pendientes de integración",
    "referencia local sin actualizar (sin --fetch)",
  ]);

  // Proveedor caído: la falta de información remota también se declara en ambos.
  const runDocsDown = makeFixDocsRunner(root, await makeFixGh({ fail: true }));
  const downJson = JSON.parse(runDocsDown(fixDir, ["--estado", "--json"]).stdout);
  const downHuman = runDocsDown(fixDir, ["--estado"]);
  assert.equal(downHuman.status, 0, downHuman.stderr);
  assert.equal(downJson.contextStatus.prLookup, "unavailable");
  assertParity(downJson, downHuman.stdout, [
    "información remota no disponible",
    "referencia local sin actualizar (sin --fetch)",
  ]);

  // Índice corrupto: el estado local desconocido viaja al JSON y al humano.
  const indexPath = runGit(["rev-parse", "--git-path", "index"], fixDir);
  const absoluteIndex = path.isAbsolute(indexPath) ? indexPath : path.resolve(fixDir, indexPath);
  await writeFile(absoluteIndex, "basura", "utf8");
  const unknownJson = JSON.parse(runDocs(fixDir, ["--estado", "--json"]).stdout);
  const unknownHuman = runDocs(fixDir, ["--estado"]);
  assert.equal(unknownHuman.status, 0, unknownHuman.stderr);
  assert.equal(unknownJson.contextStatus.workspace, "unknown");
  assertParity(unknownJson, unknownHuman.stdout, [
    "estado local desconocido",
    "referencia local sin actualizar (sin --fetch)",
  ]);
});

// ----------------------------------------------- 2.4 externas y decisor
test("--estado muestra los merges hechos y la verificación externa siguiente sin recomendar implementación ni archivo", async () => {
  const root = await makeEstadoProjectExternaMerged();
  const ghBin = await makeFixGh({ prs: [] });
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado"],
    { cwd: root, encoding: "utf8", env: { ...process.env, OPENSPEC_GH_BIN: ghBin } },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = normalizeEstado(result.stdout);

  assert.match(out, /^COMANDO: —$/m);
  assert.doesNotMatch(out, /^COMANDO: \/coordinar/m);
  assert.doesNotMatch(out, /^COMANDO: \/opsx-archive/m);
  assert.match(out, /^MOTIVO: verificación externa pendiente \(1\.2\)$/m);
  assert.doesNotMatch(out, /^MOTIVO: .*\/(coordinar|opsx-archive)\b/m);
  assert.match(out, /^\[hecho\] mergear bloque 1$/m);
  assert.match(out, /^\[siguiente\] verificación externa \(1\.2\)$/m);
  assert.match(out, /^\[pendiente\] \/opsx-archive nuevo$/m);
  const mergeStep = out.indexOf("[hecho] mergear bloque 1");
  const externalStep = out.indexOf("[siguiente] verificación externa (1.2)");
  const archiveStep = out.indexOf("[pendiente] /opsx-archive nuevo");
  assert.ok(mergeStep !== -1 && mergeStep < externalStep, "el merge hecho va antes de la externa");
  assert.ok(externalStep !== -1 && externalStep < archiveStep, "la externa va antes del archivo");
  assert.doesNotMatch(out, /ya se desplegó|despliegue completado/i);
});

test("--decide conserva external-pending/noop y fix/stop sin acciones nuevas", async () => {
  const externaRoot = await makeEstadoProjectExterna();
  const ext = spawnSync(
    process.execPath,
    [path.join(externaRoot, "scripts", "docs-sync.mjs"), "--decide"],
    { cwd: externaRoot, encoding: "utf8" },
  );
  assert.equal(ext.status, 0, ext.stderr);
  const extDec = JSON.parse(ext.stdout);
  assert.equal(extDec.state, "external-pending");
  assert.equal(extDec.action, "noop");
  assert.equal(extDec.command, "—");
  assert.deepEqual(extDec.tasks, ["1.2"]);

  const { root, runGit } = await makeParallelLanesProject();
  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/urgencia-login", fixDir]);
  const failingGh = await makeFakeGh(["process.exit(1);"]);
  const fix = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--decide"],
    { cwd: fixDir, encoding: "utf8", env: { ...process.env, OPENSPEC_GH_BIN: failingGh } },
  );
  assert.equal(fix.status, 0, fix.stderr);
  const fixDec = JSON.parse(fix.stdout);
  assert.equal(fixDec.state, "fix");
  assert.equal(fixDec.action, "stop");
  assert.equal(fixDec.command, "—");
});

// ------------------------------------------------------- 2.5 motor canónico
// Proyecto mínimo con rama principal configurable (`docs.mainBranch`), un carril
// en una ruta con espacios, dos cambios activos y un archivado para
// `--historial`. El motor del árbol principal es la copia real del script.
async function makeCanonicalProject({
  mainBranch = "trunk",
  config = undefined,
  includeReader = true,
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-canonical-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  if (includeReader) await cp(READER, path.join(root, "scripts", "artifact-review.mjs"));
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  if (config === undefined) {
    await writeFile(
      path.join(root, "harness.config.json"),
      `${JSON.stringify({ docs: { mainBranch } }, null, 2)}\n`,
      "utf8",
    );
  } else if (config !== null) {
    await writeFile(
      path.join(root, "harness.config.json"),
      typeof config === "string" ? config : JSON.stringify(config, null, 2),
      "utf8",
    );
  }
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n| Cambio | Hechas/Total | Estado |\n|---|---|---|\n| `cambio-a` | 0/2 | en curso |\n| `cambio-b` | 0/2 | en curso |\n",
    "utf8",
  );
  const tasks = (done) =>
    [
      "# Tareas",
      "",
      "## 1. Núcleo",
      "> Entrega: base · Dominios: api",
      "",
      `- [${done}] 1.1 Primera (test: unit)`,
      "- [ ] 1.2 Segunda (test: unit)",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-10 10:00 |",
      "",
    ].join("\n");
  for (const name of ["cambio-a", "cambio-b"]) {
    const dir = path.join(root, "openspec", "changes", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "tasks.md"), tasks(" "), "utf8");
  }
  const archiveDir = path.join(root, "openspec", "changes", "archive", "2026-11-01-viejo");
  await mkdir(archiveDir, { recursive: true });
  await writeFile(
    path.join(archiveDir, "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n- [x] 1.2 Hecha\n",
    "utf8",
  );
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `git ${args.join(" ")} falló: ${res.stderr}`);
    return res.stdout.trim();
  };
  runGit(["init", "-b", mainBranch]);
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: base canónica"]);
  const laneDir = path.join(root, "paralelo con espacios", "cambio-a-1");
  runGit(["worktree", "add", "-b", "feat/cambio-a-1", laneDir]);
  return { root, laneDir, subDir: path.join(laneDir, "docs"), runGit, mainBranch };
}

const normalizeRealPath = (target) => {
  const real = realpathSync(target);
  return process.platform === "win32" ? real.toLowerCase() : real;
};

test("E01 ejecuta el motor principal desde un worktree con copia antigua y conserva foco y avance", async () => {
  const { root, laneDir, runGit } = await makeCanonicalProject();
  const sentinel = path.join(root, "motor-antiguo-ejecutado.txt");
  // Copia anterior del motor en el carril: si se ejecutara, escribiría el
  // centinela y saldría con código 9 (no tiene contrato `engine`).
  await writeFile(
    path.join(laneDir, "scripts", "docs-sync.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(sentinel)}, "x", "utf8");\nprocess.exit(9);\n`,
    "utf8",
  );
  const tasksPath = path.join(laneDir, "openspec", "changes", "cambio-a", "tasks.md");
  await writeFile(
    tasksPath,
    (await readFile(tasksPath, "utf8")).replace(
      "- [ ] 1.1 Primera (test: unit)",
      "- [x] 1.1 Primera (test: unit)",
    ),
    "utf8",
  );
  runGit(["add", "."], laneDir);
  runGit(["commit", "-m", "test: copia antigua y avance 1/2"], laneDir);

  const runDocs = makeFixDocsRunner(root, await makeFixGh({ prs: [] }));
  const jsonRun = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const state = JSON.parse(jsonRun.stdout);
  assert.equal(state.engine.mode, "canonical");
  assert.equal(normalizeRealPath(state.engine.root), normalizeRealPath(root));
  assert.equal(state.scope, "self");
  assert.equal(state.current.kind, "lane");
  assert.equal(state.current.change, "cambio-a");
  assert.equal(state.current.block, 1);
  assert.equal(normalizeRealPath(state.current.worktree), normalizeRealPath(laneDir));
  const row = state.rows.find((entry) => entry.change === "cambio-a");
  assert.equal(row.done, 1);
  assert.equal(row.total, 2);
  assert.equal(
    await readFile(sentinel, "utf8").catch(() => null),
    null,
    "no se ejecutó la copia antigua del motor",
  );

  const human = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /^CARRIL: cambio-a 1 \(feat\/cambio-a-1\)/m);
});

test("E02 conserva flags, historial, lane y --self desde subdirectorios y rutas con espacios", async () => {
  const { root, laneDir, subDir, runGit } = await makeCanonicalProject();
  const runDocs = makeFixDocsRunner(root, await makeFixGh({ prs: [] }));

  // `--json` desde un subdirectorio del carril: foco, cwd y motor canónico;
  // stdout es JSON puro, sin texto humano mezclado.
  const jsonRun = runDocs(subDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const state = JSON.parse(jsonRun.stdout);
  assert.equal(state.engine.mode, "canonical");
  assert.equal(normalizeRealPath(state.engine.root), normalizeRealPath(root));
  assert.equal(state.scope, "self");
  assert.equal(state.current.change, "cambio-a");
  assert.equal(normalizeRealPath(state.current.worktree), normalizeRealPath(laneDir));

  // `--historial` desde el subdirectorio incluye los archivados del principal.
  const historial = runDocs(subDir, ["--estado", "--canonical-status", "--historial", "--all"]);
  assert.equal(historial.status, 0, historial.stderr);
  assert.match(historial.stdout, /2026-11-01-viejo/);
  assert.match(historial.stdout, /archivado/);

  // `--lane` selecciona el cambio explícito también desde el subdirectorio.
  const lane = runDocs(subDir, [
    "--estado",
    "--canonical-status",
    "--lane",
    "cambio-b",
    "1",
    "--json",
  ]);
  assert.equal(lane.status, 0, lane.stderr);
  const laneState = JSON.parse(lane.stdout);
  assert.equal(laneState.scope, "lane");
  assert.equal(laneState.current.kind, "explicit-lane");
  assert.equal(laneState.current.change, "cambio-b");
  assert.equal(laneState.engine.mode, "canonical");

  // `--fetch` sin remoto configurado no falla ni inventa actualización.
  const fetched = runDocs(subDir, ["--estado", "--canonical-status", "--fetch", "--json"]);
  assert.equal(fetched.status, 0, fetched.stderr);
  assert.equal(JSON.parse(fetched.stdout).engine.mode, "canonical");

  // `--self` fuera de carril sigue rechazándose con código 2 y diagnóstico.
  const suelto = path.join(root, "paralelo con espacios", "suelto");
  runGit(["worktree", "add", "-b", "trabajo/suelto", suelto]);
  const outside = runDocs(suelto, ["--estado", "--canonical-status", "--self"]);
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /--self requiere estar dentro de un carril/);
  assert.doesNotMatch(outside.stdout, /^COMANDO:/m);
});

test("E03 la ejecución directa identifica engine local sin redirección canónica", async () => {
  const { root, laneDir } = await makeCanonicalProject();
  // El motor del árbol principal se sustituye por una copia que falla: si la
  // ejecución directa redirigiera, el proceso no podría terminar en verde.
  const sentinel = path.join(root, "motor-principal-ejecutado.txt");
  await writeFile(
    path.join(root, "scripts", "docs-sync.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(sentinel)}, "x", "utf8");\nprocess.exit(9);\n`,
    "utf8",
  );
  const jsonRun = spawnSync(
    process.execPath,
    [path.join(laneDir, "scripts", "docs-sync.mjs"), "--estado", "--json"],
    {
      cwd: laneDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: await makeFixGh({ prs: [] }) },
    },
  );
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const state = JSON.parse(jsonRun.stdout);
  assert.equal(state.engine.mode, "local");
  assert.equal(normalizeRealPath(state.engine.root), normalizeRealPath(laneDir));
  assert.equal(state.current.kind, "lane");
  assert.equal(state.current.change, "cambio-a");
  assert.equal(
    await readFile(sentinel, "utf8").catch(() => null),
    null,
    "la ejecución directa no invocó el motor principal",
  );
});

test("E04 el marcador solo se acepta con --estado y no redirige plan, siguiente, decide ni cierre", async () => {
  const { root, runGit } = await makeCanonicalProject();
  const runDocs = makeFixDocsRunner(root, await makeFixGh({ prs: [] }));
  const logPath = path.join(root, "openspec", "changes", "cambio-a", "comandos.md");
  const statusBefore = runGit(["status", "--porcelain"]);
  const logBefore = await readFile(logPath, "utf8").catch(() => null);

  const rejected = [
    ["--plan", "cambio-a", "--canonical-status"],
    ["--siguiente", "--canonical-status"],
    ["--decide", "--canonical-status"],
    ["--cierre", "cambio-a", "--comando", "x", "--canonical-status"],
    ["--registra", "cambio-a", "--comando", "y", "--estado-registro", "ejecutado", "--canonical-status"],
    ["--canonical-status"],
  ];
  for (const args of rejected) {
    const res = runDocs(root, args);
    assert.equal(res.status, 2, `${args.join(" ")}: ${res.stderr}`);
    assert.match(res.stderr, /--canonical-status solo es válido junto con --estado/);
    assert.equal(res.stdout, "", `${args.join(" ")} no debe producir éxito ni JSON`);
  }
  // `--estado` no legitima un modo conflictivo: cada combinación se rechaza antes
  // de despachar, nombra el modo recibido y no emite estado ni JSON de éxito.
  const conflictingWithEstado = [
    ["--estado", "--plan", "cambio-a", "--canonical-status"],
    ["--estado", "--siguiente", "--canonical-status"],
    ["--estado", "--decide", "--canonical-status"],
    ["--estado", "--cierre", "cambio-a", "--comando", "x", "--canonical-status"],
    [
      "--estado",
      "--registra",
      "cambio-a",
      "--comando",
      "y",
      "--estado-registro",
      "ejecutado",
      "--canonical-status",
    ],
  ];
  for (const args of conflictingWithEstado) {
    const mode = args.find((arg) => ["--plan", "--siguiente", "--decide", "--cierre", "--registra"].includes(arg));
    const res = runDocs(root, args);
    assert.equal(res.status, 2, `${args.join(" ")}: ${res.stderr}`);
    assert.match(
      res.stderr,
      new RegExp(`--canonical-status solo es válido junto con --estado \\(recibido con ${mode}\\)`),
      args.join(" "),
    );
    assert.doesNotMatch(res.stdout, /^[\[{]/m, `${args.join(" ")} no debe producir JSON de éxito`);
    assert.doesNotMatch(res.stdout, /^(COMANDO|CARRIL|SIGUIENTE|OTROS CARRILES):/m, `${args.join(" ")} no debe emitir estado`);
  }
  // Ninguna acción ni escritura: árbol y comandos.md permanecen intactos.
  assert.equal(runGit(["status", "--porcelain"]), statusBefore);
  assert.equal(await readFile(logPath, "utf8").catch(() => null), logBefore);

  // Sin el marcador, los otros modos siguen funcionando y sin redirección.
  const plan = runDocs(root, ["--plan", "cambio-a"]);
  assert.equal(plan.status, 0, plan.stderr);
  assert.doesNotThrow(() => JSON.parse(plan.stdout));
  const siguiente = runDocs(root, ["--siguiente"]);
  assert.equal(siguiente.status, 0, siguiente.stderr);
  assert.match(siguiente.stdout, /^SIGUIENTE: /m);
  const decide = runDocs(root, ["--decide"]);
  assert.equal(decide.status, 0, decide.stderr);
  assert.doesNotThrow(() => JSON.parse(decide.stdout));
});

test("A01 la consulta canónica no escribe y solo --fetch actualiza refs con fallo declarado", async () => {
  const { root, runGit } = await makeParallelLanesProject({ mainBranch: "trunk" });
  const fixDir = await makeFixWorktree(root, runGit);
  const runDocs = makeFixDocsRunner(root, await makeFixGh({ prs: [] }));
  const snapshot = () => ({
    root: runGit(["status", "--porcelain"], root),
    lane: runGit(["status", "--porcelain"], path.join(root, "paralelo", "cambio-a-1")),
    fix: runGit(["status", "--porcelain"], fixDir),
    branches: runGit(["branch", "--format=%(refname:short)"]),
    worktrees: runGit(["worktree", "list", "--porcelain"]),
  });
  const before = snapshot();

  const human = runDocs(fixDir, ["--estado", "--canonical-status"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /^CORRECCIÓN: fix\/urgencia-login/);
  const json = runDocs(fixDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).engine.mode, "canonical");
  // Consulta de solo lectura: árboles, ramas y worktrees intactos.
  assert.deepEqual(snapshot(), before);

  // Refresco fallido: se declara y no se finge una referencia actualizada.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-canonical-remote-"));
  const remoteUrl = remoteDir.replace(/\\/g, "/");
  runGit(["init", "--bare", remoteUrl]);
  runGit(["remote", "add", "origin", remoteUrl]);
  runGit(["push", "origin", "trunk"]);
  const refBefore = runGit(["rev-parse", "refs/remotes/origin/trunk"]);
  runGit(["remote", "set-url", "origin", path.join(remoteUrl, "no-existe.git")]);
  const failed = runDocs(fixDir, ["--estado", "--canonical-status", "--fetch"]);
  assert.equal(failed.status, 0, failed.stderr);
  assert.match(failed.stderr, /aviso: no se pudo actualizar origin con --fetch/);
  assert.match(failed.stdout, /no se pudo actualizar origin/);
  assert.doesNotMatch(failed.stdout, /referencia local sin actualizar/);
  assert.equal(runGit(["rev-parse", "refs/remotes/origin/trunk"]), refBefore);
  assert.deepEqual(snapshot(), before);

  // Sin `--fetch` no se refresca implícitamente una referencia atrasada: se
  // declara local y la ref se queda donde estaba.
  runGit(["remote", "set-url", "origin", remoteUrl]);
  await writeFile(path.join(root, "nota-main.md"), "main avanza\n", "utf8");
  runGit(["add", "."], root);
  runGit(["commit", "-m", "docs: la principal avanza"]);
  const mainSha = runGit(["rev-parse", "trunk"]);
  runGit(["push", "origin", "trunk"]);
  // Simula la referencia local atrasada: solo un fetch correcto la actualiza.
  runGit(["update-ref", "refs/remotes/origin/trunk", refBefore]);
  const noFetch = runDocs(fixDir, ["--estado", "--canonical-status"]);
  assert.equal(noFetch.status, 0, noFetch.stderr);
  assert.match(noFetch.stdout, /referencia local sin actualizar \(sin --fetch\)/);
  assert.equal(runGit(["rev-parse", "refs/remotes/origin/trunk"]), refBefore);

  // Refresco correcto: mueve la referencia remota y nada del árbol.
  const fetchedOk = runDocs(fixDir, ["--estado", "--canonical-status", "--fetch"]);
  assert.equal(fetchedOk.status, 0, fetchedOk.stderr);
  assert.equal(fetchedOk.stderr, "");
  assert.equal(runGit(["rev-parse", "refs/remotes/origin/trunk"]), mainSha);
  assert.equal(runGit(["status", "--porcelain"], root), "");
  assert.equal(runGit(["status", "--porcelain"], fixDir), "");
});

// ------------------------------------------- D2 frescura de la principal local
// Proyecto canónico con remoto local real: el desfase se simula empujando un
// commit y rebobinando la principal, igual que tras mergear una PR desde otro
// clon. Las refs se mueven sin tocar la copia local de `docs-sync.mjs`, así que
// la validación canónica sigue aceptando el árbol.
async function makeCanonicalProjectRemote() {
  const project = await makeCanonicalProject();
  const { root, mainBranch, runGit } = project;
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-canonical-bare-"));
  const remoteUrl = remoteDir.replace(/\\/g, "/");
  runGit(["init", "--bare", remoteUrl]);
  runGit(["remote", "add", "origin", remoteUrl]);
  runGit(["push", "origin", mainBranch]);
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const advanceOrigin = async (name) => {
    await writeFile(path.join(root, name), "avance remoto\n", "utf8");
    runGit(["add", "."], root);
    runGit(["commit", "-m", `docs: avance en origin (${name})`]);
    runGit(["push", "origin", mainBranch]);
    runGit(["reset", "--hard", "HEAD~1"], root);
  };
  return { ...project, remoteDir, runDocs, advanceOrigin };
}

test("D2 detiene la consulta canónica cuando la principal local va por detrás de origin", async () => {
  const { root, laneDir, runGit, runDocs, advanceOrigin } = await makeCanonicalProjectRemote();

  // Sin refs frescas nada cambia: no hay fetch implícito y la comprobación
  // refleja la referencia del último fetch.
  await advanceOrigin("nota-origin.md");
  runGit(["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
  const staleRefs = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(staleRefs.status, 0, staleRefs.stderr);
  const staleRefsState = JSON.parse(staleRefs.stdout);
  assert.equal("freshness" in staleRefsState, false);
  assert.equal(staleRefsState.scope, "self");

  // `--fetch` actualiza la referencia y deja ver el desfase: la consulta se
  // detiene sin evaluar filas, sin PR y sin recomendar comando.
  const human = runDocs(laneDir, ["--estado", "--canonical-status", "--fetch"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /^COMANDO: —$/m);
  assert.match(
    human.stdout,
    /^MOTIVO: principal local desfasada: 1 commit por detrás de origin\/trunk; ejecuta git pull --ff-only en el árbol principal$/m,
  );
  assert.doesNotMatch(human.stdout, /SECUENCIA|CARRIL:|OTROS CARRILES|\/coordinar|\/revisar/);

  const jsonRun = runDocs(laneDir, ["--estado", "--canonical-status", "--fetch", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const state = JSON.parse(jsonRun.stdout);
  // Aditivo: mismas claves que el estado normal más `freshness`.
  assert.deepEqual(
    Object.keys(state).sort(),
    [
      "scope",
      "current",
      "engine",
      "contextStatus",
      "warnings",
      "automation",
      "rows",
      "others",
      "command",
      "reason",
      "hint",
      "curation",
      "freshness",
    ].sort(),
  );
  assert.equal(state.engine.mode, "canonical");
  assert.equal(normalizeRealPath(state.engine.root), normalizeRealPath(root));
  // La parada ocurre antes de resolver el alcance: `scope` refleja lo pedido.
  assert.equal(state.scope, "auto");
  assert.equal(state.current.kind, "stale-main");
  assert.equal(state.command, "—");
  assert.match(state.reason, /^principal local desfasada: 1 commit por detrás de origin\/trunk/);
  assert.deepEqual(state.rows, []);
  assert.deepEqual(state.others, []);
  assert.deepEqual(state.warnings, []);
  assert.equal(state.contextStatus, null);
  assert.equal(state.hint, null);
  assert.equal(state.curation, null);
  assert.deepEqual(state.freshness, { state: "stale-main", behind: 1, remote: "origin/trunk" });
  // Consulta de solo lectura: sin pull la copia local sigue atrás y el motor y
  // la configuración quedan limpios (el carril enlazado no cuenta).
  assert.equal(runGit(["rev-list", "--count", "HEAD..origin/trunk"]), "1");
  assert.equal(runGit(["status", "--porcelain", "--", "scripts", "harness.config.json"]), "");
});

test("D2 mantiene el estado canónico cuando la principal local está al día", async () => {
  const { root, laneDir, runGit, runDocs } = await makeCanonicalProjectRemote();
  assert.equal(runGit(["rev-list", "--count", "HEAD..origin/trunk"]), "0");
  const jsonRun = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const state = JSON.parse(jsonRun.stdout);
  assert.equal("freshness" in state, false);
  assert.equal(state.scope, "self");
  assert.equal(state.engine.mode, "canonical");
  assert.equal(normalizeRealPath(state.engine.root), normalizeRealPath(root));
  assert.equal(state.rows.length, 1);
  assert.notEqual(state.command, "—");
  const human = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /^CARRIL: cambio-a 1 \(feat\/cambio-a-1\)/m);
  assert.match(human.stdout, /^COMANDO: \//m);
  assert.doesNotMatch(human.stdout, /principal local desfasada/);
});

test("D2 no bloquea la consulta canónica sin referencia remota de la principal", async () => {
  const { root, laneDir, runGit } = await makeCanonicalProject();
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd: laneDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  // Sin remoto configurado no hay `origin/<rama>` que comparar.
  const sinRemoto = runDocs(["--estado", "--canonical-status", "--json"]);
  assert.equal(sinRemoto.status, 0, sinRemoto.stderr);
  const sinRemotoState = JSON.parse(sinRemoto.stdout);
  assert.equal("freshness" in sinRemotoState, false);
  assert.equal(sinRemotoState.scope, "self");
  assert.equal(sinRemotoState.rows.length, 1);

  // Con remoto pero sin `origin/trunk` tampoco hay referencia utilizable.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-canonical-sin-main-"));
  const remoteUrl = remoteDir.replace(/\\/g, "/");
  runGit(["init", "--bare", remoteUrl]);
  runGit(["remote", "add", "origin", remoteUrl]);
  runGit(["push", "origin", "feat/cambio-a-1"]);
  const sinMain = runDocs(["--estado", "--canonical-status", "--json"]);
  assert.equal(sinMain.status, 0, sinMain.stderr);
  const sinMainState = JSON.parse(sinMain.stdout);
  assert.equal("freshness" in sinMainState, false);
  assert.equal(sinMainState.engine.mode, "canonical");
  assert.equal(sinMainState.rows.length, 1);
  assert.notEqual(sinMainState.command, "—");
});

test("D2 no bloquea la consulta canónica con commits locales por delante de origin", async () => {
  const { root, laneDir, runGit, runDocs } = await makeCanonicalProjectRemote();
  await writeFile(path.join(root, "nota-local.md"), "avance local\n", "utf8");
  runGit(["add", "."], root);
  runGit(["commit", "-m", "docs: avance local sin empujar"]);
  assert.equal(runGit(["rev-list", "--count", "HEAD..origin/trunk"]), "0");
  assert.equal(runGit(["rev-list", "--count", "origin/trunk..HEAD"]), "1");
  const jsonRun = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const state = JSON.parse(jsonRun.stdout);
  assert.equal("freshness" in state, false);
  assert.equal(state.scope, "self");
  assert.equal(state.engine.mode, "canonical");
  assert.equal(state.rows.length, 1);
  assert.notEqual(state.command, "—");
});

test("D2 la consulta local no se bloquea con la principal por detrás de origin", async () => {
  const { laneDir, runGit, advanceOrigin } = await makeCanonicalProjectRemote();
  await advanceOrigin("nota-origin.md");
  assert.equal(runGit(["rev-list", "--count", "HEAD..origin/trunk"]), "1");
  const ghBin = await makeFixGh({ prs: [] });
  // Ejecución directa del motor del carril, sin `--canonical-status`: el modo
  // local conserva su comportamiento aunque la principal esté atrasada.
  const runLocal = (args) =>
    spawnSync(process.execPath, [path.join(laneDir, "scripts", "docs-sync.mjs"), ...args], {
      cwd: laneDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const jsonRun = runLocal(["--estado", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  assert.equal(jsonRun.stderr, "");
  const state = JSON.parse(jsonRun.stdout);
  assert.equal("freshness" in state, false);
  assert.equal(state.engine.mode, "local");
  assert.equal(state.scope, "self");
  assert.equal(state.rows.length, 1);
  assert.notEqual(state.command, "—");
  const human = runLocal(["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /^CARRIL: cambio-a 1 \(feat\/cambio-a-1\)/m);
  assert.match(human.stdout, /^COMANDO: \//m);
  assert.doesNotMatch(human.stdout, /principal local desfasada/);
});

// ------------------------------------------------- 2.6 validación canónica (E05–E08)
test("E05 rechaza otro repositorio, un cwd sin Git, un motor no canónico y el motor canónico ausente", async () => {
  const { root, laneDir, runGit } = await makeCanonicalProject();
  const engine = path.join(root, "scripts", "docs-sync.mjs");
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (enginePath, cwd, args) =>
    spawnSync(process.execPath, [enginePath, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const headBefore = runGit(["rev-parse", "HEAD"]);
  const laneHeadBefore = runGit(["rev-parse", "HEAD"], laneDir);

  // Directorio de invocación en otro repositorio: no basta compartir prefijo.
  const otherRepo = await mkdtemp(path.join(tmpdir(), "docs-sync-otro-repo-"));
  const init = spawnSync("git", ["init", "-b", "main"], { cwd: otherRepo, encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const other = runDocs(engine, otherRepo, ["--estado", "--canonical-status", "--json"]);
  assert.equal(other.status, 2, other.stderr);
  assert.match(other.stderr, /pertenece a otro repositorio/);
  assert.equal(other.stdout, "");

  // Raíz del motor fuera de Git: copia del motor en un directorio sin repo.
  const outside = await mkdtemp(path.join(tmpdir(), "docs-sync-sin-git-"));
  await cp(engine, path.join(outside, "docs-sync.mjs"));
  const noGit = runDocs(path.join(outside, "docs-sync.mjs"), laneDir, [
    "--estado",
    "--canonical-status",
  ]);
  assert.equal(noGit.status, 2, noGit.stderr);
  assert.match(noGit.stderr, /no es un repositorio Git/);
  assert.equal(noGit.stdout, "");

  // Copia idéntica del motor en el worktree con el motor principal presente:
  // invocarla con el marcador no la convierte en el motor canónico.
  const laneCopy = runDocs(path.join(laneDir, "scripts", "docs-sync.mjs"), laneDir, [
    "--estado",
    "--canonical-status",
  ]);
  assert.equal(laneCopy.status, 2, laneCopy.stderr);
  assert.match(laneCopy.stderr, /no es el motor canónico/);
  assert.equal(laneCopy.stdout, "");

  // Directorio de invocación fuera de Git con el motor principal y el marcador.
  const looseCwd = await mkdtemp(path.join(tmpdir(), "docs-sync-cwd-sin-git-"));
  const loose = runDocs(engine, looseCwd, ["--estado", "--canonical-status"]);
  assert.equal(loose.status, 2, loose.stderr);
  assert.match(loose.stderr, /directorio de invocación .* no es un repositorio Git/);
  assert.equal(loose.stdout, "");

  // Motor canónico ausente: otra copia dentro del árbol con scripts/ sin motor.
  await mkdir(path.join(root, "tools"), { recursive: true });
  await cp(engine, path.join(root, "tools", "docs-sync.mjs"));
  await rm(path.join(root, "scripts", "docs-sync.mjs"));
  const missing = runDocs(path.join(root, "tools", "docs-sync.mjs"), laneDir, [
    "--estado",
    "--canonical-status",
  ]);
  assert.equal(missing.status, 2, missing.stderr);
  assert.match(missing.stderr, /falta el motor canónico/);
  assert.equal(missing.stdout, "");

  // Sin reparación ni cambios de rama/HEAD en el árbol ni en el carril.
  assert.equal(runGit(["rev-parse", "HEAD"]), headBefore);
  assert.equal(runGit(["rev-parse", "HEAD"], laneDir), laneHeadBefore);
  assert.equal(runGit(["symbolic-ref", "--short", "HEAD"]), "trunk");
});

test("E06 rechaza rama principal distinta o HEAD desacoplado y acepta docs.mainBranch configurado", async () => {
  const { root, laneDir, runGit } = await makeCanonicalProject();
  const engine = path.join(root, "scripts", "docs-sync.mjs");
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [engine, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });

  // Control positivo: docs.mainBranch "trunk" con el árbol principal en trunk.
  const positive = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(positive.status, 0, positive.stderr);
  const positiveState = JSON.parse(positive.stdout);
  assert.equal(positiveState.engine.mode, "canonical");
  assert.equal(normalizeRealPath(positiveState.engine.root), normalizeRealPath(root));

  runGit(["checkout", "-b", "otra-rama"]);
  const otherHead = runGit(["rev-parse", "HEAD"]);
  const other = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(other.status, 2, other.stderr);
  assert.match(other.stderr, /está en la rama otra-rama, no en trunk/);
  assert.equal(other.stdout, "");
  assert.equal(runGit(["rev-parse", "HEAD"]), otherHead);
  assert.equal(runGit(["symbolic-ref", "--short", "HEAD"]), "otra-rama");

  runGit(["checkout", "--detach"]);
  const detachedHead = runGit(["rev-parse", "HEAD"]);
  const detached = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(detached.status, 2, detached.stderr);
  assert.match(detached.stderr, /HEAD desacoplado/);
  assert.equal(detached.stdout, "");
  assert.equal(runGit(["rev-parse", "HEAD"]), detachedHead);
  assert.notEqual(
    spawnSync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).status,
    0,
  );
});

test("E07 rechaza motor o configuración sucios, permite cambios ajenos y no refresca antes de validar", async () => {
  const { root, laneDir, runGit } = await makeCanonicalProject({ mainBranch: "main" });
  const engine = path.join(root, "scripts", "docs-sync.mjs");
  const configPath = path.join(root, "harness.config.json");
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [engine, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });

  // Control positivo: docs, specs y tasks sucios no bloquean la consulta.
  await writeFile(
    path.join(root, "docs", "guia.md"),
    "---\ntype: guia\n---\n\n# Guía modificada\n",
    "utf8",
  );
  await writeFile(
    path.join(root, "docs", "nueva-guia.md"),
    "---\ntype: guia\n---\n\n# Nueva\n",
    "utf8",
  );
  await mkdir(path.join(root, "specs", "api"), { recursive: true });
  await writeFile(path.join(root, "specs", "api", "spec.md"), "# Spec\n", "utf8");
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");
  await writeFile(
    tasksPath,
    (await readFile(tasksPath, "utf8")).replace("- [ ] 1.2", "- [x] 1.2"),
    "utf8",
  );
  const allowed = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(JSON.parse(allowed.stdout).engine.mode, "canonical");
  runGit(["checkout", "--", "docs/guia.md", "openspec/changes/cambio-a/tasks.md"]);
  await rm(path.join(root, "docs", "nueva-guia.md"));
  await rm(path.join(root, "specs"), { recursive: true, force: true });

  // Motor con cambios unstaged.
  const engineSource = await readFile(engine, "utf8");
  await writeFile(engine, `${engineSource}\n// suciedad local\n`, "utf8");
  const unstaged = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(unstaged.status, 2, unstaged.stderr);
  assert.match(unstaged.stderr, /motor o configuración con cambios locales/);
  assert.equal(unstaged.stdout, "");
  runGit(["checkout", "--", "scripts/docs-sync.mjs"]);

  // Motor con cambios staged.
  await writeFile(engine, `${engineSource}\n// suciedad preparada\n`, "utf8");
  runGit(["add", "scripts/docs-sync.mjs"]);
  const staged = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(staged.status, 2, staged.stderr);
  assert.match(staged.stderr, /motor o configuración con cambios locales/);
  runGit(["reset", "--", "scripts/docs-sync.mjs"]);
  runGit(["checkout", "--", "scripts/docs-sync.mjs"]);

  // Configuración válida pero no versionada: también se rechaza.
  runGit(["rm", "harness.config.json"]);
  runGit(["commit", "-m", "config: retira configuración versionada"]);
  await writeFile(configPath, JSON.stringify({ docs: { mainBranch: "main" } }), "utf8");
  const untrackedConfig = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(untrackedConfig.status, 2, untrackedConfig.stderr);
  assert.match(untrackedConfig.stderr, /harness\.config\.json no está versionado/);
  runGit(["add", "harness.config.json"]);
  runGit(["commit", "-m", "config: recupera configuración"]);

  // Configuración versionada y después modificada.
  await writeFile(
    configPath,
    JSON.stringify({ docs: { mainBranch: "main", limits: { memoryMaxLines: 84 } } }),
    "utf8",
  );
  const modifiedConfig = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(modifiedConfig.status, 2, modifiedConfig.stderr);
  assert.match(modifiedConfig.stderr, /motor o configuración con cambios locales/);
  runGit(["checkout", "--", "harness.config.json"]);

  // Configuración versionada, válida y limpia: control positivo tras la guarda.
  const cleanConfig = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(cleanConfig.status, 0, cleanConfig.stderr);
  assert.equal(JSON.parse(cleanConfig.stdout).engine.mode, "canonical");

  // Configuración versionada borrada sin preparar: no se acepta con defaults.
  await rm(configPath);
  const deletedUnstaged = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(deletedUnstaged.status, 2, deletedUnstaged.stderr);
  assert.match(deletedUnstaged.stderr, /cambios locales: D harness\.config\.json/);
  assert.equal(deletedUnstaged.stdout, "");
  runGit(["checkout", "--", "harness.config.json"]);

  // Configuración versionada borrada y preparada (git rm): tampoco se acepta.
  runGit(["rm", "harness.config.json"]);
  const deletedStaged = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(deletedStaged.status, 2, deletedStaged.stderr);
  assert.match(deletedStaged.stderr, /cambios locales: D {2}harness\.config\.json/);
  assert.equal(deletedStaged.stdout, "");
  runGit(["reset", "--", "harness.config.json"]);
  runGit(["checkout", "--", "harness.config.json"]);

  // La validación falla antes de --fetch: una ref atrasada no se actualiza.
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-canonical-guard-remote-"));
  const remoteUrl = remoteDir.replace(/\\/g, "/");
  runGit(["init", "--bare", remoteUrl]);
  runGit(["remote", "add", "origin", remoteUrl]);
  runGit(["push", "origin", "main"]);
  const staleRef = runGit(["rev-parse", "refs/remotes/origin/main"]);
  await writeFile(path.join(root, "nota-main.md"), "main avanza\n", "utf8");
  runGit(["add", "."]);
  runGit(["commit", "-m", "docs: main avanza"]);
  runGit(["push", "origin", "main"]);
  runGit(["update-ref", "refs/remotes/origin/main", staleRef]);
  await writeFile(engine, `${await readFile(engine, "utf8")}\n// suciedad\n`, "utf8");
  const rejectedFetch = runDocs(laneDir, ["--estado", "--canonical-status", "--fetch"]);
  assert.equal(rejectedFetch.status, 2, rejectedFetch.stderr);
  assert.match(rejectedFetch.stderr, /motor o configuración con cambios locales/);
  assert.equal(rejectedFetch.stdout, "");
  assert.equal(runGit(["rev-parse", "refs/remotes/origin/main"]), staleRef);
});

test("E08 rechaza configuración inválida y motor enlazado fuera del repositorio; la ausencia usa defaults", async () => {
  const ghBin = await makeFixGh({ prs: [] });

  // Ausencia de configuración: defaults y consulta canónica válida.
  const absentProject = await makeCanonicalProject({ mainBranch: "main", config: null });
  const absent = spawnSync(
    process.execPath,
    [
      path.join(absentProject.root, "scripts", "docs-sync.mjs"),
      "--estado",
      "--canonical-status",
      "--json",
    ],
    {
      cwd: absentProject.laneDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    },
  );
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(JSON.parse(absent.stdout).engine.mode, "canonical");

  const { root, laneDir, runGit } = await makeCanonicalProject();
  const engine = path.join(root, "scripts", "docs-sync.mjs");
  const configPath = path.join(root, "harness.config.json");
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [engine, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });

  // JSON malformado, versionado y limpio para aislar la carga de configuración.
  await writeFile(configPath, "{ no es JSON", "utf8");
  runGit(["add", "harness.config.json"]);
  runGit(["commit", "-m", "config: JSON malformado"]);
  const badJson = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(badJson.status, 2, badJson.stderr);
  assert.match(badJson.stderr, /harness\.config\.json no es JSON válido/);
  assert.equal(badJson.stdout, "");

  // Tipo inválido: docs.mainBranch debe ser una cadena no vacía.
  await writeFile(configPath, JSON.stringify({ docs: { mainBranch: 123 } }), "utf8");
  runGit(["add", "harness.config.json"]);
  runGit(["commit", "-m", "config: tipo inválido"]);
  const badType = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(badType.status, 2, badType.stderr);
  assert.match(badType.stderr, /docs\.mainBranch debe ser una cadena no vacía/);
  assert.equal(badType.stdout, "");

  // Retira la configuración para probar la ruta real del motor.
  runGit(["rm", "harness.config.json"]);
  runGit(["commit", "-m", "config: retira configuración inválida"]);

  // Junction/symlink del directorio del motor hacia fuera del repositorio.
  // El contenido versionado coincide, así que solo la comprobación de ruta
  // real puede rechazarlo; no se sigue el enlace ni se usa un motor alternativo.
  const externalDir = await mkdtemp(path.join(tmpdir(), "docs-sync-motor-externo-"));
  await mkdir(path.join(externalDir, "scripts"), { recursive: true });
  await cp(engine, path.join(externalDir, "scripts", "docs-sync.mjs"));
  await rename(path.join(root, "scripts"), path.join(root, "scripts-real"));
  await symlink(
    path.join(externalDir, "scripts"),
    path.join(root, "scripts"),
    process.platform === "win32" ? "junction" : "dir",
  );
  // `--preserve-symlinks-main` evita que Node resuelva el módulo principal a su
  // ruta real antes de ejecutarlo; así la comprobación de ruta real del motor es
  // la que rechaza, no la ausencia de Git en el destino del enlace.
  const linked = spawnSync(
    process.execPath,
    ["--preserve-symlinks-main", engine, "--estado", "--canonical-status", "--json"],
    {
      cwd: laneDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    },
  );
  assert.equal(linked.status, 2, linked.stderr);
  assert.match(linked.stderr, /sale del árbol del repositorio/);
  assert.equal(linked.stdout, "");
  assert.equal(runGit(["symbolic-ref", "--short", "HEAD"]), "trunk");
});

test("E08 la configuración enlazada fuera del repositorio se rechaza por ruta real", async (t) => {
  const { root, laneDir, runGit } = await makeCanonicalProject();
  const engine = path.join(root, "scripts", "docs-sync.mjs");
  const configPath = path.join(root, "harness.config.json");
  const ghBin = await makeFixGh({ prs: [] });
  const externalDir = await mkdtemp(path.join(tmpdir(), "docs-sync-config-externa-"));
  const externalConfig = path.join(externalDir, "harness.config.json");
  await writeFile(externalConfig, JSON.stringify({ docs: { mainBranch: "trunk" } }), "utf8");
  await rm(configPath);
  try {
    await symlink(externalConfig, configPath, "file");
  } catch (error) {
    // Windows sin privilegio de enlaces simbólicos: el guard de ruta real solo
    // se ejecuta en POSIX/CI; no se sustituye por un caso más blando.
    if (process.platform === "win32" && (error.code === "EPERM" || error.code === "EACCES")) {
      t.skip(
        `Windows sin privilegio de enlace simbólico de fichero (${error.code}): el guard de ruta real de la configuración queda cubierto en POSIX/CI`,
      );
      return;
    }
    throw error;
  }

  // La configuración enlazada es válida, pero su ruta real sale del árbol: la
  // consulta canónica no la interpreta desde fuera del repositorio.
  const linked = spawnSync(process.execPath, [engine, "--estado", "--canonical-status", "--json"], {
    cwd: laneDir,
    encoding: "utf8",
    env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
  });
  assert.equal(linked.status, 2, linked.stderr);
  assert.match(linked.stderr, /la ruta real de la configuración .* sale del árbol del repositorio/);
  assert.equal(linked.stdout, "");
  assert.equal(runGit(["symbolic-ref", "--short", "HEAD"]), "trunk");
});

// ------------------------------------------- 2.1a lector canónico (H13)
test("H13 la entrada canónica verifica el lector antes de evaluarlo", async (t) => {
  const { root, laneDir, runGit } = await makeCanonicalProject();
  const engine = path.join(root, "scripts", "docs-sync.mjs");
  const readerPath = path.join(root, "scripts", "artifact-review.mjs");
  const laneReaderPath = path.join(laneDir, "scripts", "artifact-review.mjs");
  const marker = path.join(root, "lector-evaluado.txt");
  const laneMarker = path.join(root, "lector-carril-evaluado.txt");
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [engine, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const markerSeen = () => readFile(marker, "utf8").catch(() => null);
  const fakeReader = (target) =>
    [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(target)}, "evaluado", "utf8");`,
      'export function readArtifactGate() { return { state: "clear", findings: { status: "missing", blockIds: [], pendingIds: [], blockedFindings: [], pendingReviewFindings: [], problem: null }, review: { status: "approved", verdict: "APROBADO" } }; }',
      "",
    ].join("\n");

  // Copia distinta en el carril: un fallback a ella dejaría su propia señal.
  await writeFile(laneReaderPath, fakeReader(laneMarker), "utf8");

  // Control positivo: lector versionado y limpio. La señal prueba que la carga
  // dinámica ocurre después de la validación; la consulta sigue siendo canónica.
  await writeFile(readerPath, fakeReader(marker), "utf8");
  runGit(["add", "scripts/artifact-review.mjs"]);
  runGit(["commit", "-m", "test: lector canónico con señal"]);
  // Idempotencia: dos consultas limpias producen el mismo resultado.
  for (let run = 0; run < 2; run += 1) {
    await rm(marker, { force: true });
    const clean = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(JSON.parse(clean.stdout).engine.mode, "canonical");
    assert.equal(await markerSeen(), "evaluado", "el lector limpio se evalúa tras validar");
  }

  // Lector modificado sin preparar: se rechaza antes de evaluarlo.
  await writeFile(readerPath, `${fakeReader(marker)}\n// alterado sin preparar\n`, "utf8");
  await rm(marker, { force: true });
  await rm(laneMarker, { force: true });
  const unstaged = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(unstaged.status, 2, unstaged.stderr);
  assert.match(unstaged.stderr, /lector con cambios locales/);
  assert.equal(unstaged.stdout, "");
  assert.equal(await markerSeen(), null, "una copia alterada no llega a evaluarse");
  assert.equal(await readFile(laneMarker, "utf8").catch(() => null), null);
  runGit(["checkout", "--", "scripts/artifact-review.mjs"]);

  // Lector modificado y preparado: mismo rechazo sin señal.
  await writeFile(readerPath, `${fakeReader(marker)}\n// alterado preparado\n`, "utf8");
  runGit(["add", "scripts/artifact-review.mjs"]);
  await rm(marker, { force: true });
  const staged = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(staged.status, 2, staged.stderr);
  assert.match(staged.stderr, /lector con cambios locales/);
  assert.equal(staged.stdout, "");
  assert.equal(await markerSeen(), null, "una copia preparada no llega a evaluarse");
  runGit(["reset", "--", "scripts/artifact-review.mjs"]);
  runGit(["checkout", "--", "scripts/artifact-review.mjs"]);

  // Lector ausente: falla cerrado y no carga la copia del carril.
  await rm(readerPath);
  await rm(marker, { force: true });
  const missing = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(missing.status, 2, missing.stderr);
  assert.match(missing.stderr, /falta el lector canónico/);
  assert.equal(missing.stdout, "");
  assert.equal(await markerSeen(), null);
  assert.equal(await readFile(laneMarker, "utf8").catch(() => null), null);
  runGit(["checkout", "--", "scripts/artifact-review.mjs"]);

  // Lector presente pero no versionado: se rechaza por la variante del índice.
  // Se usa un proyecto donde el lector nunca estuvo en HEAD (git rm --cached no
  // basta: HEAD conserva la versión y el guard la considera versionada).
  const loose = await makeCanonicalProject({ includeReader: false });
  await writeFile(path.join(loose.root, "scripts", "artifact-review.mjs"), fakeReader(marker), "utf8");
  await rm(marker, { force: true });
  const untracked = spawnSync(
    process.execPath,
    [path.join(loose.root, "scripts", "docs-sync.mjs"), "--estado", "--canonical-status", "--json"],
    {
      cwd: loose.laneDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    },
  );
  assert.equal(untracked.status, 2, untracked.stderr);
  assert.match(untracked.stderr, /scripts\/artifact-review\.mjs no está versionado en el árbol principal/);
  assert.equal(untracked.stdout, "");
  assert.equal(await markerSeen(), null, "una copia no versionada no llega a evaluarse");

  // Lector enlazado fuera de la raíz permitida: no se sigue el enlace. En
  // Windows sin privilegio de enlace de fichero queda cubierto en POSIX/CI.
  await t.test("lector enlazado fuera del árbol", async (sub) => {
    const externalDir = await mkdtemp(path.join(tmpdir(), "docs-sync-lector-externo-"));
    const externalReader = path.join(externalDir, "artifact-review.mjs");
    await writeFile(externalReader, fakeReader(marker), "utf8");
    await rm(readerPath);
    try {
      await symlink(externalReader, readerPath, "file");
    } catch (error) {
      if (process.platform === "win32" && (error.code === "EPERM" || error.code === "EACCES")) {
        sub.skip(
          `Windows sin privilegio de enlace simbólico de fichero (${error.code}): el guard de ruta real del lector queda cubierto en POSIX/CI`,
        );
        runGit(["checkout", "--", "scripts/artifact-review.mjs"]);
        return;
      }
      throw error;
    }
    await rm(marker, { force: true });
    const linked = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
    assert.equal(linked.status, 2, linked.stderr);
    assert.match(linked.stderr, /la ruta real del lector .* sale del árbol del repositorio/);
    assert.equal(linked.stdout, "");
    assert.equal(await markerSeen(), null, "no se sigue el enlace ni se evalúa la copia externa");
    await rm(readerPath, { force: true });
    runGit(["checkout", "--", "scripts/artifact-review.mjs"]);
  });
});

// --- Lector puro de la puerta de artefactos (scripts/artifact-review.mjs) ---

const FINDINGS_HEADER = `| ID | Alcance | Severidad | Dónde | Disposición | Dueño | Ronda |
|---|---|---|---|---|---|---|`;
const REVIEWS_HEADER = `| Alcance | Veredicto | Agente | Coste | Fecha y hora |
|---|---|---|---|---|`;

const APPROVED_REVIEW = `| artefactos | APROBADO · 0 C · 0 W · 1 S | Test/Modelo (high) | ~1k tok | 2026-12-11 18:00 |`;
const CHANGES_REVIEW = `| artefactos | CAMBIOS NECESARIOS · causa: alcance | Test/Modelo (high) | ~1k tok | 2026-12-11 18:00 |`;
const DELTA_APPROVED_REVIEW = `| artefactos (delta) | APROBADO · 0 C · 0 W · 0 S | Test/Modelo (high) | ~1k tok | 2026-12-11 19:00 |`;
const DELTA_CHANGES_REVIEW = `| artefactos (delta) | CAMBIOS NECESARIOS · causa: test | Test/Modelo (high) | ~1k tok | 2026-12-11 19:00 |`;

function tasksForGate({ findings = null, reviews = null } = {}) {
  const parts = ["# Tareas", ""];
  if (findings !== null) {
    parts.push("## Hallazgos", "", FINDINGS_HEADER, ...findings, "");
  }
  if (reviews !== null) {
    parts.push("## Revisiones", "", REVIEWS_HEADER, ...reviews, "");
  }
  return parts.join("\n");
}

function tasksWithFindings(section, reviews = [APPROVED_REVIEW]) {
  return `# Tareas

## Hallazgos

${section}

## Revisiones

${REVIEWS_HEADER}
${reviews.join("\n")}
`;
}

const VALID_AHORA_FINDINGS = `| ID | Alcance | Disposición |
|---|---|---|
| W1 | artefactos | Ahora: pendiente |`;
const VALID_NON_BLOCKING_FINDINGS = `| ID | Alcance | Disposición |
|---|---|---|
| S1 | artefactos | corregido (ronda 1) |`;
const ILLEGIBLE_FINDINGS = `| ID | Alcance | Severidad | Dónde | Dueño | Ronda |
|---|---|---|---|---|---|
| W9 | artefactos | WARNING | tasks.md:10 | coordinador | 1 |`;

// Cinco «Ahora» de alcance exacto y un hallazgo diferido al bloque 2, todos
// con filas legibles.
const AHORA_FINDINGS = [
  "| W1 | artefactos | WARNING | tasks.md:14-16 | Ahora: declarar la cobertura escenario → tarea. | coordinador | 1 |",
  "| W2 | artefactos | WARNING | tasks.md:14 | Ahora: comprobar los criterios de tamaño de la tarea. | coordinador | 1 |",
  "| W3 | artefactos | WARNING | specs/ejemplo/spec.md, design.md | Ahora: precisar el escenario de carga. | coordinador | 1 |",
  "| S1 | artefactos | SUGGESTION | specs/ejemplo/spec.md | Ahora: precisar el aviso en el texto normativo. | coordinador | 1 |",
  "| S2 | artefactos | SUGGESTION | design.md, tasks.md:7 | Ahora: fijar el inventario vacío válido. | coordinador | 1 |",
  "| W5 | artefactos | WARNING | specs/ejemplo/spec.md:7-20 | Bloque 2 | implementer bloque 2 | 1 |",
];

test("artifact-review H01: un «Ahora» bloquea aunque la revisión exacta esté aprobada", () => {
  const gate = readArtifactGate(tasksForGate({ findings: AHORA_FINDINGS, reviews: [APPROVED_REVIEW] }));

  assert.equal(gate.review.status, "approved");
  assert.equal(gate.findings.status, "blocked");
  assert.deepEqual(gate.findings.blockIds, ["W1", "W2", "W3", "S1", "S2"]);
  assert.deepEqual(gate.findings.pendingIds, []);
  assert.equal(gate.state, "blocked");
});

test("artifact-review H02: una corrección pendiente exige re-revisión", () => {
  const gate = readArtifactGate(
    tasksForGate({
      findings: [
        "| W1 | artefactos | WARNING | design.md:15 | corregido (pendiente de revisión) | coordinador | 1 |",
        "| W2 | artefactos | WARNING | tasks.md:16 | Corregido (Pendiente de Revisión): queda la re-revisión | coordinador | 1 |",
        "| W3 | artefactos | WARNING | tasks.md:17 | corregido (revisión aprobada): ya cerrado | coordinador | 2 |",
      ],
      reviews: [APPROVED_REVIEW],
    }),
  );

  assert.equal(gate.findings.status, "pending-review");
  assert.deepEqual(gate.findings.pendingIds, ["W1", "W2"]);
  assert.deepEqual(gate.findings.blockIds, []);
  assert.equal(gate.state, "pending-review");
});

test("artifact-review H03: la corrección aprobada y cerrada deja la puerta clara", () => {
  const gate = readArtifactGate(
    tasksForGate({
      findings: [
        "| W1 | artefactos | WARNING | design.md:15 | corregido (revisión aprobada): fila conservada | coordinador | 2 |",
        "| W2 | artefactos | WARNING | tasks.md:16 | CORREGIDO (REVISIÓN APROBADA): sin pendientes | coordinador | 2 |",
      ],
      reviews: [CHANGES_REVIEW, APPROVED_REVIEW],
    }),
  );

  assert.equal(gate.findings.status, "clear");
  assert.equal(gate.review.status, "approved");
  assert.deepEqual(gate.findings.blockIds, []);
  assert.deepEqual(gate.findings.pendingIds, []);
  assert.equal(gate.state, "clear");
});

test("artifact-review H04: revisión ausente o CAMBIOS NECESARIOS conserva su puerta", () => {
  const absent = readArtifactGate(tasksForGate());
  assert.equal(absent.review.status, "missing");
  assert.equal(absent.findings.status, "missing");
  assert.equal(absent.state, "review-required");

  const changes = readArtifactGate(tasksForGate({ findings: [], reviews: [CHANGES_REVIEW] }));
  assert.equal(changes.review.status, "changes");
  assert.equal(changes.findings.status, "empty");
  assert.equal(changes.state, "review-required");
});

test("artifact-review H05/H17: otros alcances y disposiciones no bloqueantes no inventan bloqueo", () => {
  const gate = readArtifactGate(
    tasksForGate({
      findings: [
        "| W1 | artefactos | WARNING | tasks.md:18 | corregido (ronda 1) | coordinador | 1 |",
        "| W2 | artefactos | WARNING | tasks.md:18 | corregido (ronda 12): explicación posterior | coordinador | 2 |",
        "| W3 | artefactos | WARNING | tasks.md:10-17 | Bloque 2 | implementer bloque 2 | 1 |",
        "| W4 | artefactos | WARNING | tasks.md:11 | Después | coordinador | 1 |",
        "| W5 | artefactos | WARNING | tasks.md:12 | Fuera (sin riesgo demostrado) | coordinador | 1 |",
        "| W6 | artefactos | WARNING | tasks.md:13 | en curso | coordinador | 1 |",
        "| W7 | artefactos | WARNING | tasks.md:14 | desconocida | coordinador | 1 |",
        "| S1 | 1.1 | SUGGESTION | x | Ahora: de otro alcance | coordinador | 1 |",
        "| S2 | implementación | SUGGESTION | tasks.md:20 | Ahora: de otro alcance | coordinador | 1 |",
        "| S3 | artefactos (delta) | SUGGESTION | tasks.md:21 | Ahora: no es alcance exacto | coordinador | 1 |",
        "| S4 | 1.2 | SUGGESTION | tasks.md:22 |  | coordinador | 1 |",
      ],
      reviews: [APPROVED_REVIEW],
    }),
  );

  assert.equal(gate.findings.status, "clear");
  assert.deepEqual(gate.findings.blockIds, []);
  assert.deepEqual(gate.findings.pendingIds, []);
  assert.equal(gate.state, "clear");
});

test("artifact-review H06: la revisión exacta aprobada manda frente a un delta posterior", () => {
  const approvedThenDelta = readArtifactGate(
    tasksForGate({ reviews: [APPROVED_REVIEW, DELTA_CHANGES_REVIEW] }),
  );
  assert.equal(approvedThenDelta.review.status, "approved");
  assert.equal(approvedThenDelta.state, "clear");

  const changesThenDelta = readArtifactGate(
    tasksForGate({ reviews: [CHANGES_REVIEW, DELTA_APPROVED_REVIEW] }),
  );
  assert.equal(changesThenDelta.review.status, "changes");
  assert.equal(changesThenDelta.state, "review-required");

  const onlyDelta = readArtifactGate(tasksForGate({ reviews: [DELTA_APPROVED_REVIEW] }));
  assert.equal(onlyDelta.review.status, "missing");
  assert.equal(onlyDelta.state, "review-required");
});

test("artifact-review H06: una traza histórica sin tabla de hallazgos conserva su criterio", () => {
  const gate = readArtifactGate(tasksForGate({ reviews: [APPROVED_REVIEW] }));
  assert.equal(gate.findings.status, "missing");
  assert.equal(gate.state, "clear");
});

test("artifact-review H11: un «Ahora» prevalece sobre revisión ausente o CAMBIOS NECESARIOS", () => {
  const absent = readArtifactGate(tasksForGate({ findings: AHORA_FINDINGS }));
  assert.equal(absent.state, "blocked");
  assert.equal(absent.review.status, "missing");

  const changes = readArtifactGate(
    tasksForGate({ findings: AHORA_FINDINGS, reviews: [CHANGES_REVIEW] }),
  );
  assert.equal(changes.state, "blocked");
  assert.equal(changes.review.status, "changes");
});

test("artifact-review H12: tabla ilegible o fila de artefactos sin disposición falla cerrada", () => {
  const unreadableHeader = `# Tareas

## Hallazgos

| ID | Alcance | Severidad | Dónde | Dueño | Ronda |
|---|---|---|---|---|---|
| W1 | artefactos | WARNING | tasks.md:10 | coordinador | 1 |

## Revisiones

${REVIEWS_HEADER}
${APPROVED_REVIEW}
`;
  const unreadable = readArtifactGate(unreadableHeader);
  assert.equal(unreadable.findings.status, "invalid");
  assert.match(unreadable.findings.problem, /no permite identificar alcance y disposición/);
  assert.equal(unreadable.state, "invalid");

  const emptyDisposition = readArtifactGate(
    tasksForGate({
      findings: ["| W1 | artefactos | WARNING | tasks.md:10 |  | coordinador | 1 |"],
      reviews: [APPROVED_REVIEW],
    }),
  );
  assert.equal(emptyDisposition.findings.status, "invalid");
  assert.match(emptyDisposition.findings.problem, /fila W1 de artefactos no declara disposición/);
  assert.equal(emptyDisposition.state, "invalid");
});

test("artifact-review H12: ausencia de tabla y tabla válida sin filas no bloquean", () => {
  const absent = readArtifactGate(tasksForGate({ reviews: [APPROVED_REVIEW] }));
  assert.equal(absent.findings.status, "missing");
  assert.equal(absent.state, "clear");

  const empty = readArtifactGate(tasksForGate({ findings: [], reviews: [APPROVED_REVIEW] }));
  assert.equal(empty.findings.status, "empty");
  assert.equal(empty.state, "clear");
});

test("artifact-review W1: una tabla aislada sin separador válido falla cerrada", () => {
  const noSeparator = readArtifactGate(
    tasksWithFindings(`| ID | Alcance | Disposición |
| W1 | artefactos | Ahora: pendiente |`),
  );
  assert.equal(noSeparator.findings.status, "invalid");
  assert.notEqual(noSeparator.findings.status, "missing");
  assert.notEqual(noSeparator.findings.status, "clear");
  assert.match(noSeparator.findings.problem, /no permite identificar alcance y disposición/);
  assert.equal(noSeparator.state, "invalid");

  const invalidSeparator = readArtifactGate(
    tasksWithFindings(`| ID | Alcance | Disposición |
| --- | nope | --- |
| W1 | artefactos | Ahora: pendiente |`),
  );
  assert.equal(invalidSeparator.findings.status, "invalid");
  assert.notEqual(invalidSeparator.findings.status, "missing");
  assert.notEqual(invalidSeparator.findings.status, "clear");
  assert.equal(invalidSeparator.state, "invalid");
});

test("artifact-review D2: «Ahora» se reconoce al inicio, como palabra completa y sin distinguir mayúsculas", () => {
  const gate = readArtifactGate(
    tasksForGate({
      findings: [
        "| S1 | artefactos | SUGGESTION | x | AHORA: mayúsculas | coordinador | 1 |",
        "| S2 | artefactos | SUGGESTION | x | Ahoras: prefijo de otra palabra | coordinador | 1 |",
        "| S3 | artefactos | SUGGESTION | x | corregido (Pendiente de Revisión): re-revisión | coordinador | 1 |",
        "| S4 | artefactos | SUGGESTION | x | pendiente Ahora: no está al inicio | coordinador | 1 |",
      ],
      reviews: [APPROVED_REVIEW],
    }),
  );

  assert.deepEqual(gate.findings.blockIds, ["S1"]);
  assert.deepEqual(gate.findings.pendingIds, ["S3"]);
  assert.equal(gate.state, "blocked");
});

test("artifact-review D3: una revisión histórica sin cabecera reconocible conserva su veredicto", () => {
  const legacy = `# Tareas

## Revisiones

| artefactos | APROBADO · 0 C · 0 W · 1 S | Test/Modelo (high) | ~1k tok | 2026-12-01 23:30 |
`;
  const gate = readArtifactGate(legacy);
  assert.equal(gate.review.status, "approved");
  assert.equal(gate.state, "clear");
});

test("artifact-review W1: reconoce la revisión en una segunda tabla con cabecera", () => {
  const text = `# Tareas

## Revisiones

| Alcance | Veredicto | Agente |
|---|---|---|
| 1.1 | CAMBIOS NECESARIOS · causa: test | Test/Modelo (high) |

| Alcance | Veredicto | Agente |
|---|---|---|
| artefactos (delta) | CAMBIOS NECESARIOS · causa: test | Test/Modelo (high) |
| artefactos | APROBADO · 0 C · 0 W · 1 S | Test/Modelo (high) |
`;
  const gate = readArtifactGate(text);

  assert.equal(gate.review.status, "approved");
  assert.equal(gate.review.verdict, "APROBADO · 0 C · 0 W · 1 S");
  assert.equal(gate.state, "clear");
});

test("artifact-review W1: reconoce filas de artefactos en una segunda tabla sin cabecera", () => {
  const text = `# Tareas

## Revisiones

| Alcance | Veredicto | Agente |
|---|---|---|
| 1.1 | APROBADO · 0 C · 0 W · 1 S | Test/Modelo (high) |

| artefactos | CAMBIOS NECESARIOS · causa: alcance |
`;
  const gate = readArtifactGate(text);

  assert.equal(gate.review.status, "changes");
  assert.equal(gate.review.verdict, "CAMBIOS NECESARIOS · causa: alcance");
  assert.equal(gate.state, "review-required");
});

test("artifact-review W1: un delta en una tabla posterior no sustituye la revisión exacta", () => {
  const approvedThenDelta = readArtifactGate(`# Tareas

## Revisiones

| Alcance | Veredicto |
|---|---|
| artefactos | APROBADO · 0 C · 0 W · 1 S |

| Alteración | Valor |
|---|---|
| artefactos (delta) | APROBADO · 0 C · 0 W · 0 S |
`);
  assert.equal(approvedThenDelta.review.status, "approved");
  assert.equal(approvedThenDelta.state, "clear");

  const changesThenDelta = readArtifactGate(`# Tareas

## Revisiones

| Alcance | Veredicto |
|---|---|
| artefactos | CAMBIOS NECESARIOS · causa: alcance |

| Alteración | Valor |
|---|---|
| artefactos (delta) | APROBADO · 0 C · 0 W · 0 S |
`);
  assert.equal(changesThenDelta.review.status, "changes");
  assert.equal(changesThenDelta.state, "review-required");
});

test("artifact-review S1: IDs repetidos en distintas rondas conservan ronda y posición", () => {
  const gate = readArtifactGate(
    tasksForGate({
      findings: [
        "| W1 | artefactos | WARNING | x | Ahora: ronda 1 | coordinador | 1 |",
        "| S1 | artefactos | SUGGESTION | x | corregido (pendiente de revisión) | coordinador | 1 |",
        "| W1 | artefactos | WARNING | x | Ahora: ronda 2 | coordinador | 2 |",
        "| S1 | artefactos | SUGGESTION | x | corregido (pendiente de revisión): ronda 2 | coordinador | 2 |",
      ],
      reviews: [APPROVED_REVIEW],
    }),
  );

  assert.deepEqual(gate.findings.blockIds, ["W1", "W1"]);
  assert.deepEqual(gate.findings.blockedFindings, [
    { id: "W1", round: "1", position: 1 },
    { id: "W1", round: "2", position: 3 },
  ]);
  assert.deepEqual(gate.findings.pendingIds, ["S1", "S1"]);
  assert.deepEqual(gate.findings.pendingReviewFindings, [
    { id: "S1", round: "1", position: 2 },
    { id: "S1", round: "2", position: 4 },
  ]);
});

test("artifact-review S1: los IDs únicos conservan su comportamiento", () => {
  const gate = readArtifactGate(
    tasksForGate({
      findings: ["| W1 | artefactos | WARNING | x | Ahora: única | coordinador | 1 |"],
      reviews: [APPROVED_REVIEW],
    }),
  );

  assert.deepEqual(gate.findings.blockIds, ["W1"]);
  assert.deepEqual(gate.findings.blockedFindings, [
    { id: "W1", round: "1", position: 1 },
  ]);
  assert.deepEqual(gate.findings.pendingIds, []);
  assert.deepEqual(gate.findings.pendingReviewFindings, []);
  assert.equal(gate.state, "blocked");
});

test("artifact-review C1-A: una tabla válida con Ahora bloquea (control)", () => {
  const gate = readArtifactGate(
    tasksWithFindings(`| Disposición | Alcance | ID |
|---|---|---|
| Ahora: pendiente | artefactos | W1 |`),
  );

  assert.equal(gate.findings.status, "blocked");
  assert.deepEqual(gate.findings.blockIds, ["W1"]);
  assert.deepEqual(gate.findings.blockedFindings, [{ id: "W1", round: null, position: 1 }]);
  assert.equal(gate.state, "blocked");
});

test("artifact-review C1-B: una segunda tabla válida con Ahora bloquea y agrega IDs y rondas", () => {
  const section = `| ID | Alcance | Disposición | Ronda |
|---|---|---|---|
| S1 | artefactos | corregido (pendiente de revisión) | 1 |

| Disposición | Ronda | ID | Alcance |
|---|---|---|---|
| Ahora: pendiente | 2 | W1 | artefactos |`;
  const gate = readArtifactGate(tasksWithFindings(section));

  assert.equal(gate.findings.status, "blocked");
  assert.deepEqual(gate.findings.blockIds, ["W1"]);
  assert.deepEqual(gate.findings.pendingIds, ["S1"]);
  assert.deepEqual(gate.findings.blockedFindings, [{ id: "W1", round: "2", position: 2 }]);
  assert.deepEqual(gate.findings.pendingReviewFindings, [{ id: "S1", round: "1", position: 1 }]);
  assert.equal(gate.state, "blocked");
});

test("artifact-review C1-C/D/E/F: cualquier tabla de hallazgos ilegible falla cerrada", () => {
  const illegibleThenAhora = readArtifactGate(
    tasksWithFindings(`${ILLEGIBLE_FINDINGS}\n\n${VALID_AHORA_FINDINGS}`),
  );
  assert.equal(illegibleThenAhora.findings.status, "invalid");
  assert.match(illegibleThenAhora.findings.problem, /no permite identificar alcance y disposición/);
  assert.equal(illegibleThenAhora.state, "invalid");

  const illegibleThenClear = readArtifactGate(
    tasksWithFindings(`${ILLEGIBLE_FINDINGS}\n\n${VALID_NON_BLOCKING_FINDINGS}`),
  );
  assert.equal(illegibleThenClear.findings.status, "invalid");
  assert.equal(illegibleThenClear.state, "invalid");

  const clearThenIllegible = readArtifactGate(
    tasksWithFindings(`${VALID_NON_BLOCKING_FINDINGS}\n\n${ILLEGIBLE_FINDINGS}`),
  );
  assert.equal(clearThenIllegible.findings.status, "invalid");
  assert.equal(clearThenIllegible.state, "invalid");

  const onlyIllegible = readArtifactGate(tasksWithFindings(ILLEGIBLE_FINDINGS));
  assert.equal(onlyIllegible.findings.status, "invalid");
  assert.equal(onlyIllegible.state, "invalid");

  const malformedThenClear = readArtifactGate(
    tasksWithFindings(`| ID | Alcance | Disposición |
| W1 | artefactos | Ahora: sin separador |

${VALID_NON_BLOCKING_FINDINGS}`),
  );
  assert.equal(malformedThenClear.findings.status, "invalid");
  assert.equal(malformedThenClear.state, "invalid");
});

test("artifact-review C1: agrega tablas con cabeceras reordenadas y sin filas", () => {
  const emptyThenAhora = readArtifactGate(
    tasksWithFindings(`| Disposición | ID | Alcance |
|---|---|---|

| ID | Alcance | Disposición |
|---|---|---|
| W1 | artefactos | Ahora: segunda tabla |`),
  );
  assert.equal(emptyThenAhora.findings.status, "blocked");
  assert.deepEqual(emptyThenAhora.findings.blockIds, ["W1"]);
  assert.equal(emptyThenAhora.state, "blocked");

  const allEmpty = readArtifactGate(
    tasksWithFindings(`| Disposición | ID | Alcance |
|---|---|---|

| Disposición | Ronda | Alcance | ID |
|---|---|---|---|`),
  );
  assert.equal(allEmpty.findings.status, "empty");
  assert.equal(allEmpty.state, "clear");

  const emptyDispositionInSecond = readArtifactGate(
    tasksWithFindings(`${VALID_NON_BLOCKING_FINDINGS}

| ID | Alcance | Disposición |
|---|---|---|
| W2 | artefactos |  |`),
  );
  assert.equal(emptyDispositionInSecond.findings.status, "invalid");
  assert.match(emptyDispositionInSecond.findings.problem, /fila W2 de artefactos no declara disposición/);
});

test("artifact-review W2: una segunda tabla de revisiones se lee por cabecera reordenada", () => {
  const text = `# Tareas

## Revisiones

| Alcance | Veredicto |
|---|---|
| 1.1 | APROBADO · 0 C · 0 W · 1 S |

| Fecha | Veredicto | Alcance |
|---|---|---|
| 2026-12-11 | APROBADO · 0 C · 1 W · 0 S | artefactos |
| 2026-12-11 | CAMBIOS NECESARIOS · causa: test | artefactos (delta) |
`;
  const gate = readArtifactGate(text);

  assert.equal(gate.review.status, "approved");
  assert.equal(gate.review.verdict, "APROBADO · 0 C · 1 W · 0 S");
  assert.equal(gate.state, "clear");
});

test("artifact-review D1: las columnas se leen por cabecera y no por posición", () => {
  const reordered = `# Tareas

## Hallazgos

| Disposición | Severidad | ID | Alcance |
|---|---|---|---|
| Ahora: pendiente | WARNING | W9 | artefactos |
| Fuera | SUGGESTION | S9 | 1.1 |

## Revisiones

| Fecha y hora | ALCANCE | Coste | Veredicto |
|---|---|---|---|
| 2026-12-11 18:00 | artefactos | ~1k tok | APROBADO · 0 C · 0 W · 0 S |
`;
  const gate = readArtifactGate(reordered);

  assert.deepEqual(gate.findings.blockIds, ["W9"]);
  assert.equal(gate.findings.status, "blocked");
  assert.equal(gate.review.status, "approved");
  assert.equal(gate.state, "blocked");
});


// --- Puerta de artefactos en la consulta y el decisor (tarea 2.2) ---
// Integración real del motor con el lector compartido: estado humano/JSON y
// `--decide` sobre trazas con `## Hallazgos` y `## Revisiones`. Los fixtures no
// son Git: el motor los trata como árbol principal y permite el alcance múltiple.

const GATE_FINDINGS_HEADER = `| ID | Alcance | Severidad | Dónde | Disposición | Dueño | Ronda |
|---|---|---|---|---|---|---|`;
const GATE_REVIEWS_HEADER = `| Alcance | Veredicto | Agente | Coste | Fecha y hora |
|---|---|---|---|---|`;
const GATE_APPROVED = "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-11 10:00 |";
const GATE_CHANGES = "| artefactos | CAMBIOS NECESARIOS · causa: test | Test/Modelo | ~1k tok | 2026-12-11 09:00 |";
const GATE_AHORA = "| H1 | artefactos | BLOCKER | tasks.md | Ahora: corrige la tabla | dueño | 1 |";
const GATE_PENDING = "| H1 | artefactos | BLOCKER | tasks.md | corregido (pendiente de revisión) | dueño | 1 |";

function gateTasks({ done = " ", findings = [], reviews = [] } = {}) {
  const lines = [
    "# Tareas",
    "",
    "## 1. Núcleo",
    "> Entrega: base · Dominios: api",
    "",
    `- [${done}] 1.1 Primera (test: unit)`,
    "- [ ] 1.2 Segunda (test: unit)",
  ];
  if (findings !== null) {
    lines.push("", "## Hallazgos", "", GATE_FINDINGS_HEADER, ...findings);
  }
  if (reviews !== null) {
    lines.push("", "## Revisiones", "", GATE_REVIEWS_HEADER, ...reviews);
  }
  return `${lines.join("\n")}\n`;
}

async function makeArtifactGateProject(changes) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-gate-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts", "docs-sync.mjs"));
  await cp(READER, path.join(root, "scripts", "artifact-review.mjs"));
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  const names = Object.keys(changes);
  await writeFile(
    path.join(root, "MEMORY.md"),
    [
      "# Memoria",
      "",
      "| Cambio | Hechas/Total | Estado |",
      "|---|---|---|",
      ...names.map((name) => `| \`${name}\` | 0/2 | en curso |`),
      "",
    ].join("\n"),
    "utf8",
  );
  for (const [name, tasks] of Object.entries(changes)) {
    const dir = path.join(root, "openspec", "changes", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "tasks.md"), tasks, "utf8");
  }
  return root;
}

function runGateDocs(root, args) {
  const env = { ...process.env };
  delete env.GITHUB_REF_NAME;
  return spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env,
  });
}

test("puerta de artefactos H01/H11: «Ahora» bloquea estado humano/JSON y detiene --decide", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings: [GATE_AHORA], reviews: [GATE_APPROVED] }),
  });

  const json = runGateDocs(root, ["--estado", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(json.stderr, "");
  const state = JSON.parse(json.stdout);
  assert.equal(state.rows[0].estado, "bloqueado");
  assert.equal(state.rows[0].command, "—");
  assert.match(state.rows[0].motivo, /«Ahora».*H1/);
  assert.equal(state.rows[0].artifacts.state, "blocked");
  assert.deepEqual(state.rows[0].artifacts.blockIds, ["H1"]);
  // Las claves y tipos existentes se conservan; `artifacts` es aditivo.
  for (const key of [
    "change",
    "done",
    "total",
    "block",
    "lane",
    "pr",
    "prUnknown",
    "ci",
    "estado",
    "motivo",
    "command",
    "reason",
    "sequence",
  ]) {
    assert.ok(Object.hasOwn(state.rows[0], key), `clave ${key} conservada`);
  }

  const human = runGateDocs(root, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  const out = normalizeEstado(human.stdout);
  assert.match(out, /^COMANDO: —$/m);
  assert.match(out, /^MOTIVO: .*«Ahora».*H1.*$/m);
  assert.ok(!/^\[siguiente\].*(\/coordinar|\/opsx-archive)/m.test(out));

  const decide = runGateDocs(root, ["--decide"]);
  assert.equal(decide.status, 0, decide.stderr);
  const decision = JSON.parse(decide.stdout);
  assert.equal(decision.state, "blocked");
  assert.equal(decision.action, "stop");
  assert.equal(decision.command, "—");
  assert.deepEqual(decision.tasks, []);
  assert.deepEqual(decision.artifacts.blockIds, ["H1"]);

  // H11: con revisión ausente o CAMBIOS NECESARIOS prevalece la corrección y
  // no se propone revisar antes de corregir.
  for (const reviews of [null, [GATE_CHANGES]]) {
    await writeFile(
      path.join(root, "openspec", "changes", "cambio-a", "tasks.md"),
      gateTasks({ findings: [GATE_AHORA], reviews }),
      "utf8",
    );
    const h11Human = runGateDocs(root, ["--estado"]);
    assert.equal(h11Human.status, 0, h11Human.stderr);
    const h11Out = normalizeEstado(h11Human.stdout);
    assert.match(h11Out, /^COMANDO: —$/m);
    assert.match(h11Out, /^MOTIVO: .*«Ahora».*H1.*$/m);
    assert.ok(!/^\[siguiente\].*\/openspec-review/m.test(h11Out));
    const h11Json = runGateDocs(root, ["--estado", "--json"]);
    assert.equal(JSON.parse(h11Json.stdout).rows[0].estado, "bloqueado");
    const h11Decide = runGateDocs(root, ["--decide"]);
    const h11Decision = JSON.parse(h11Decide.stdout);
    assert.equal(h11Decision.state, "blocked");
    assert.equal(h11Decision.action, "stop");
    assert.equal(h11Decision.command, "—");
  }
});

test("puerta de artefactos: los IDs repetidos se distinguen por ronda o posición", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({
      findings: [
        "| H1 | artefactos | BLOCKER | tasks.md | Ahora: primera | dueño | 1 |",
        "| H1 | artefactos | BLOCKER | tasks.md | Ahora: segunda | dueño | 2 |",
      ],
      reviews: [GATE_APPROVED],
    }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");

  const human = runGateDocs(root, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(normalizeEstado(human.stdout), /H1 \(ronda 1\), H1 \(ronda 2\)/);
  const json = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.deepEqual(json.rows[0].artifacts.blockIds, ["H1", "H1"]);
  assert.equal(json.rows[0].estado, "bloqueado");

  // Sin columna de ronda, la posición de la fila desambigua.
  await writeFile(
    tasksPath,
    gateTasks({
      findings: [
        "| H1 | artefactos | BLOCKER | tasks.md | Ahora: primera | dueño |  |",
        "| H1 | artefactos | BLOCKER | tasks.md | Ahora: segunda | dueño |  |",
      ],
      reviews: [GATE_APPROVED],
    }),
    "utf8",
  );
  const byPosition = runGateDocs(root, ["--estado"]);
  assert.equal(byPosition.status, 0, byPosition.stderr);
  assert.match(normalizeEstado(byPosition.stdout), /H1 \(fila 1\), H1 \(fila 2\)/);
});

test("puerta de artefactos H02/H03: corrección pendiente exige re-revisión y la aprobada desbloquea", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings: [GATE_PENDING], reviews: [GATE_APPROVED] }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");

  const human = runGateDocs(root, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  const out = normalizeEstado(human.stdout);
  assert.match(out, /^COMANDO: \/openspec-review cambio-a$/m);
  assert.match(out, /^MOTIVO: hallazgos de artefactos corregidos: pendiente de re-revisión \(H1\)$/m);

  const json = runGateDocs(root, ["--estado", "--json"]);
  const row = JSON.parse(json.stdout).rows[0];
  assert.equal(row.command, "/openspec-review cambio-a");
  assert.equal(row.artifacts.state, "pending-review");
  assert.deepEqual(row.artifacts.pendingIds, ["H1"]);
  assert.ok(!row.command.includes("/opsx-archive"));

  const decide = runGateDocs(root, ["--decide"]);
  const decision = JSON.parse(decide.stdout);
  assert.equal(decision.state, "artifacts-pending");
  assert.equal(decision.action, "review-artifacts");
  assert.equal(decision.command, "/openspec-review cambio-a");
  assert.deepEqual(decision.tasks, []);

  // H03: la re-revisión aprobada cierra el hallazgo y devuelve la acción normal.
  await writeFile(
    tasksPath,
    gateTasks({
      findings: [GATE_PENDING.replace("pendiente de revisión", "revisión aprobada")],
      reviews: [GATE_APPROVED, GATE_APPROVED],
    }),
    "utf8",
  );
  const unlockedHuman = runGateDocs(root, ["--estado"]);
  assert.equal(unlockedHuman.status, 0, unlockedHuman.stderr);
  const unlockedOut = normalizeEstado(unlockedHuman.stdout);
  assert.match(unlockedOut, /^COMANDO: \/coordinar cambio-a 1$/m);
  assert.ok(!/^\[siguiente\].*\/openspec-review/m.test(unlockedOut));
  const unlockedDecide = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(unlockedDecide.state, "lane-missing");
  assert.equal(unlockedDecide.action, "open-lane");
  assert.equal(unlockedDecide.artifacts.state, "clear");
});

test("puerta de artefactos H04: sin aprobación y sin «Ahora» conserva la revisión", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings: null, reviews: null }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");

  for (const [reviews, expectedState] of [
    [null, "artifacts-pending"],
    [[GATE_CHANGES], "artifacts-changes"],
  ]) {
    await writeFile(tasksPath, gateTasks({ findings: [], reviews }), "utf8");
    const human = runGateDocs(root, ["--estado"]);
    assert.equal(human.status, 0, human.stderr);
    const out = normalizeEstado(human.stdout);
    assert.match(out, /^COMANDO: \/openspec-review cambio-a$/m);
    const json = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
    assert.equal(json.rows[0].artifacts.state, "review-required");
    const decision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
    assert.equal(decision.state, expectedState);
    assert.equal(decision.action, "review-artifacts");
    assert.equal(decision.command, "/openspec-review cambio-a");
  }
});

test("puerta de artefactos H05/H17: disposiciones no bloqueantes no inventan bloqueo", async () => {
  const findings = [
    "| B1 | artefactos | WARNING | tasks.md | Bloque 2 | dueño | 1 |",
    "| D1 | artefactos | SUGGESTION | tasks.md | Después | dueño | 1 |",
    "| F1 | artefactos | SUGGESTION | tasks.md | Fuera | dueño | 1 |",
    "| R1 | artefactos | SUGGESTION | tasks.md | corregido (ronda 3) | dueño | 3 |",
    "| X1 | artefactos | SUGGESTION | tasks.md | En curso | dueño | 1 |",
    "| A1 | api | BLOCKER | tasks.md | Ahora: otro alcance | dueño | 1 |",
  ];
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings, reviews: [GATE_APPROVED] }),
  });

  const human = runGateDocs(root, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  const out = normalizeEstado(human.stdout);
  assert.match(out, /^COMANDO: \/coordinar cambio-a 1$/m);
  assert.ok(!/^\[siguiente\].*\/openspec-review/m.test(out));
  const json = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(json.rows[0].artifacts.state, "clear");
  assert.deepEqual(json.rows[0].artifacts.blockIds, []);
  const decision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(decision.action, "open-lane");
  assert.notEqual(decision.action, "review-artifacts");
});

test("puerta de artefactos H06: la revisión exacta manda frente a un delta posterior", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({
      findings: [],
      reviews: [
        GATE_APPROVED,
        "| artefactos (delta) | CAMBIOS NECESARIOS · causa: test | Test/Modelo | ~1k tok | 2026-12-11 11:00 |",
      ],
    }),
  });

  const human = runGateDocs(root, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(normalizeEstado(human.stdout), /^COMANDO: \/coordinar cambio-a 1$/m);
  const json = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(json.rows[0].artifacts.state, "clear");
  assert.equal(json.rows[0].command, "/coordinar cambio-a 1");
  const decision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(decision.action, "open-lane");
});

test("puerta de artefactos H12: tabla ilegible falla cerrada y la ausencia no bloquea", async () => {
  const malformed = [
    "# Tareas",
    "",
    "## 1. Núcleo",
    "",
    "- [ ] 1.1 Primera (test: unit)",
    "",
    "## Hallazgos",
    "",
    "| ID | Alcance | Severidad |",
    "|---|---|---|",
    "| W1 | artefactos | BLOCKER |",
    "",
    "## Revisiones",
    "",
    GATE_REVIEWS_HEADER,
    GATE_APPROVED,
    "",
  ].join("\n");
  const root = await makeArtifactGateProject({ "cambio-a": malformed });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");

  const human = runGateDocs(root, ["--estado"]);
  assert.equal(human.status, 0, human.stderr);
  const out = normalizeEstado(human.stdout);
  assert.match(out, /^COMANDO: —$/m);
  assert.match(out, /^MOTIVO: tabla de hallazgos ilegible:/m);
  const json = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(json.rows[0].estado, "bloqueado");
  assert.equal(json.rows[0].artifacts.state, "invalid");
  assert.match(json.rows[0].artifacts.problem, /no permite identificar alcance y disposición/);
  const decision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(decision.state, "blocked");
  assert.equal(decision.action, "stop");
  assert.equal(decision.command, "—");

  // Una fila de artefactos con disposición vacía también falla cerrada.
  await writeFile(
    tasksPath,
    gateTasks({
      findings: ["| H2 | artefactos | BLOCKER | tasks.md |  | dueño | 1 |"],
      reviews: [GATE_APPROVED],
    }),
    "utf8",
  );
  const emptyDisposition = runGateDocs(root, ["--estado"]);
  assert.match(normalizeEstado(emptyDisposition.stdout), /^COMANDO: —$/m);
  assert.match(emptyDisposition.stdout, /H2.*no declara disposición/);
  assert.equal(JSON.parse(runGateDocs(root, ["--decide"]).stdout).state, "blocked");

  // Ausencia de tabla y tabla válida sin filas no bloquean por sí solas.
  for (const findings of [null, []]) {
    await writeFile(tasksPath, gateTasks({ findings, reviews: [GATE_APPROVED] }), "utf8");
    const clear = runGateDocs(root, ["--estado"]);
    assert.equal(clear.status, 0, clear.stderr);
    assert.match(normalizeEstado(clear.stdout), /^COMANDO: \/coordinar cambio-a 1$/m);
    assert.equal(JSON.parse(runGateDocs(root, ["--decide"]).stdout).state, "lane-missing");
  }
});

test("puerta de artefactos H09: el bloqueo de A no cruza al foco explícito en B", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings: [GATE_AHORA], reviews: [GATE_APPROVED] }),
    "cambio-b": gateTasks({ findings: [], reviews: [GATE_APPROVED] }),
  });

  const all = runGateDocs(root, ["--estado", "--all"]);
  assert.equal(all.status, 0, all.stderr);
  const allOut = normalizeEstado(all.stdout);
  assert.match(allOut, /^COMANDO: \/coordinar cambio-b 1$/m);
  assert.match(allOut, /^MOTIVO: siguiente tarea lista del bloque 1 \(abrirá el carril\)$/m);
  assert.ok(!/^MOTIVO: .*H1/m.test(allOut), "el motivo elegido no es el de A");
  assert.match(allOut, /\| `cambio-a`\s+\|\s+0\/2\s+\|\s+1\s+\|\s+—\s+\|\s+—\s+\|\s+—\s+\|\s+bloqueado\s+\|\s+.*H1/);

  const laneB = runGateDocs(root, ["--estado", "--lane", "cambio-b"]);
  assert.equal(laneB.status, 0, laneB.stderr);
  const laneOut = normalizeEstado(laneB.stdout);
  assert.match(laneOut, /^COMANDO: \/coordinar cambio-b 1$/m);
  assert.ok(!/^MOTIVO: .*H1/m.test(laneOut), "el foco en B no hereda el motivo de A");
  assert.match(laneOut, /^OTROS CARRILES$/m);
  assert.match(laneOut, /- cambio-a .*bloqueado .*H1/);

  const decideB = JSON.parse(runGateDocs(root, ["--decide", "--lane", "cambio-b"]).stdout);
  assert.equal(decideB.change, "cambio-b");
  assert.equal(decideB.action, "open-lane");
  assert.equal(decideB.artifacts.state, "clear");

  // El alcance múltiple conserva la ambigüedad existente y no mezcla motivos.
  const decideAll = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(decideAll.state, "ambiguous");
  assert.deepEqual(decideAll.candidates, ["cambio-a", "cambio-b"]);
  assert.equal(decideAll.action, "stop");
});

// --- Puerta de artefactos en el siguiente paso y su registro (tarea 2.2a) ---
// `--siguiente` y `--cierre` consumen la misma señal que la vista y el decisor:
// un cambio completo no se archiva sin la puerta clara y `--cierre` no anota
// como `pendiente` una recomendación bloqueada.

const gateDelta = (cause) =>
  `| artefactos (delta) | CAMBIOS NECESARIOS · causa: ${cause} · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-11 12:00 |`;

function gateCompleteTasks(options = {}) {
  return gateTasks({ ...options, done: "x" }).replace("- [ ] 1.2", "- [x] 1.2");
}

const gateMalformedComplete = [
  "# Tareas",
  "",
  "## 1. Núcleo",
  "> Entrega: base · Dominios: api",
  "",
  "- [x] 1.1 Primera (test: unit)",
  "- [x] 1.2 Segunda (test: unit)",
  "",
  "## Hallazgos",
  "",
  "| ID | Alcance | Severidad |",
  "|---|---|---|",
  "| W1 | artefactos | BLOCKER |",
  "",
  "## Revisiones",
  "",
  GATE_REVIEWS_HEADER,
  GATE_APPROVED,
  "",
].join("\n");

const trailingSiguiente = (stdout) => stdout.trimEnd().split("\n").slice(-2);

const readGateCommandLog = (root, change = "cambio-a") =>
  readFile(path.join(root, "openspec", "changes", change, "comandos.md"), "utf8").catch(() => "");

test("puerta de artefactos H01/H11/H12/2.2a: --siguiente y --cierre no proponen archivo con el cambio completo", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateCompleteTasks({ findings: [GATE_AHORA], reviews: [GATE_APPROVED] }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");
  const bloqueoAhora = "hallazgos de artefactos «Ahora» pendientes de corrección (H1)";

  const siguiente = runGateDocs(root, ["--siguiente"]);
  assert.equal(siguiente.status, 0, siguiente.stderr);
  assert.equal(siguiente.stdout, `SIGUIENTE: —\nMOTIVO: ${bloqueoAhora}\n`);
  assert.ok(!/SIGUIENTE: .*(\/opsx-archive|\/coordinar)/.test(siguiente.stdout));

  const cierre = runGateDocs(root, [
    "--cierre", "cambio-a", "--comando", "coordinar cambio-a 1",
    "--estado-registro", "bloqueado", "--autor", "Test", "--nota", "puerta: Ahora",
  ]);
  assert.equal(cierre.status, 0, cierre.stderr);
  assert.deepEqual(trailingSiguiente(cierre.stdout), ["SIGUIENTE: —", `MOTIVO: ${bloqueoAhora}`]);
  let log = await readGateCommandLog(root);
  assert.match(
    log,
    /^\| C1 \| .* \| \/coordinar cambio-a 1 \| bloqueado \| usuario \| Test \| puerta: Ahora \|$/m,
  );
  assert.ok(!/\| pendiente \|/.test(log), "no registra recomendación bloqueada");
  assert.ok(!/\/opsx-archive/.test(log), "no propone archivo pese a estar completo");

  // H11: «Ahora» prevalece sobre una revisión con CAMBIOS NECESARIOS.
  await writeFile(
    tasksPath,
    gateCompleteTasks({ findings: [GATE_AHORA], reviews: [GATE_CHANGES] }),
    "utf8",
  );
  const h11 = runGateDocs(root, ["--siguiente"]);
  assert.equal(h11.status, 0, h11.stderr);
  assert.deepEqual(trailingSiguiente(h11.stdout), ["SIGUIENTE: —", `MOTIVO: ${bloqueoAhora}`]);
  assert.ok(!/SIGUIENTE: .*\/openspec-review/.test(h11.stdout), "no propone revisar antes de corregir");

  // H12: una tabla ilegible falla cerrada también en el siguiente paso y su registro.
  await writeFile(tasksPath, gateMalformedComplete, "utf8");
  const h12 = runGateDocs(root, ["--siguiente"]);
  assert.equal(h12.status, 0, h12.stderr);
  const [h12Command, h12Reason] = trailingSiguiente(h12.stdout);
  assert.equal(h12Command, "SIGUIENTE: —");
  assert.match(h12Reason, /^MOTIVO: tabla de hallazgos ilegible: /);
  const h12Cierre = runGateDocs(root, [
    "--cierre", "cambio-a", "--comando", "openspec-review cambio-a",
    "--estado-registro", "bloqueado", "--autor", "Test", "--nota", "tabla ilegible",
  ]);
  assert.equal(h12Cierre.status, 0, h12Cierre.stderr);
  assert.deepEqual(trailingSiguiente(h12Cierre.stdout), [h12Command, h12Reason]);
  log = await readGateCommandLog(root);
  assert.ok(!/\| pendiente \|/.test(log), "la tabla ilegible no registra recomendación");
  assert.ok(!/\/opsx-archive/.test(log));
});

test("puerta de artefactos H04/H02/H03/2.2a: sin aprobación o corrección pendiente no archivan; la aprobación desbloquea", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateCompleteTasks({ findings: null, reviews: null }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");
  const revisar = "SIGUIENTE: /openspec-review cambio-a";

  // H04: cambio completo sin revisión de artefactos: revisa, no archiva.
  const sinAprobar = runGateDocs(root, ["--siguiente"]);
  assert.equal(sinAprobar.status, 0, sinAprobar.stderr);
  assert.deepEqual(trailingSiguiente(sinAprobar.stdout), [revisar, "MOTIVO: artefactos sin revisar"]);
  const cierreSinAprobar = runGateDocs(root, [
    "--cierre", "cambio-a", "--comando", "coordinar cambio-a 1",
    "--estado-registro", "bloqueado", "--autor", "Test", "--nota", "sin aprobación",
  ]);
  assert.equal(cierreSinAprobar.status, 0, cierreSinAprobar.stderr);
  assert.deepEqual(trailingSiguiente(cierreSinAprobar.stdout), [revisar, "MOTIVO: artefactos sin revisar"]);
  let log = await readGateCommandLog(root);
  assert.match(
    log,
    /^\| C\d+ \| .* \| \/openspec-review cambio-a \| pendiente \| propuesto \| Test \| artefactos sin revisar \|$/m,
  );
  assert.ok(!/\/opsx-archive/.test(log), "no propone archivo sin aprobación");

  // H02: corrección pendiente de re-revisión: revisa, no archiva.
  await writeFile(
    tasksPath,
    gateCompleteTasks({ findings: [GATE_PENDING], reviews: [GATE_APPROVED] }),
    "utf8",
  );
  const pendiente = runGateDocs(root, ["--siguiente"]);
  assert.equal(pendiente.status, 0, pendiente.stderr);
  assert.deepEqual(trailingSiguiente(pendiente.stdout), [
    revisar,
    "MOTIVO: hallazgos de artefactos corregidos: pendiente de re-revisión (H1)",
  ]);
  const cierrePendiente = runGateDocs(root, [
    "--cierre", "cambio-a", "--comando", "openspec-review cambio-a",
    "--estado-registro", "ejecutado", "--autor", "Test", "--nota", "pendiente de re-revisión",
  ]);
  assert.equal(cierrePendiente.status, 0, cierrePendiente.stderr);
  assert.deepEqual(trailingSiguiente(cierrePendiente.stdout), [
    revisar,
    "MOTIVO: hallazgos de artefactos corregidos: pendiente de re-revisión (H1)",
  ]);
  log = await readGateCommandLog(root);
  assert.ok(!/\/opsx-archive/.test(log), "no propone archivo con corrección pendiente");

  // H03: la re-revisión aprobada devuelve la acción válida (archivar).
  await writeFile(
    tasksPath,
    gateCompleteTasks({
      findings: [GATE_PENDING.replace("pendiente de revisión", "revisión aprobada")],
      reviews: [GATE_APPROVED, GATE_APPROVED],
    }),
    "utf8",
  );
  const aprobada = runGateDocs(root, ["--siguiente"]);
  assert.equal(aprobada.status, 0, aprobada.stderr);
  assert.deepEqual(trailingSiguiente(aprobada.stdout), [
    "SIGUIENTE: /opsx-archive cambio-a",
    "MOTIVO: todas las tareas están hechas",
  ]);
  const cierreAprobada = runGateDocs(root, [
    "--cierre", "cambio-a", "--comando", "openspec-review cambio-a",
    "--estado-registro", "ejecutado", "--autor", "Test", "--nota", "APROBADO",
  ]);
  assert.equal(cierreAprobada.status, 0, cierreAprobada.stderr);
  assert.deepEqual(trailingSiguiente(cierreAprobada.stdout), [
    "SIGUIENTE: /opsx-archive cambio-a",
    "MOTIVO: todas las tareas están hechas",
  ]);
  log = await readGateCommandLog(root);
  assert.match(
    log,
    /^\| C\d+ \| .* \| \/opsx-archive cambio-a \| pendiente \| propuesto \| Test \| todas las tareas están hechas \|$/m,
  );
});

test("puerta de artefactos H02/H07/2.2a: re-revisión pendiente con límite de rondas para siguiente y cierre", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateCompleteTasks({
      findings: [GATE_PENDING],
      reviews: [GATE_APPROVED, gateDelta("test"), gateDelta("test")],
    }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");
  const causaRepetida = "misma Review-Causa (test) en 2 rondas de artefactos";

  const siguiente = runGateDocs(root, ["--siguiente"]);
  assert.equal(siguiente.status, 0, siguiente.stderr);
  assert.equal(siguiente.stdout, `SIGUIENTE: —\nMOTIVO: ${causaRepetida}\n`);

  const cierre = runGateDocs(root, [
    "--cierre", "cambio-a", "--comando", "openspec-review cambio-a",
    "--estado-registro", "bloqueado", "--autor", "Test", "--nota", "tope de rondas",
  ]);
  assert.equal(cierre.status, 0, cierre.stderr);
  assert.deepEqual(trailingSiguiente(cierre.stdout), ["SIGUIENTE: —", `MOTIVO: ${causaRepetida}`]);
  let log = await readGateCommandLog(root);
  assert.match(
    log,
    /^\| C1 \| .* \| \/openspec-review cambio-a \| bloqueado \| usuario \| Test \| tope de rondas \|$/m,
  );
  assert.ok(!/\| pendiente \|/.test(log), "no registra la revisión recomendada mientras para");
  assert.ok(!/\/opsx-archive/.test(log), "tampoco propone archivo");

  // La tercera ronda produce la misma parada compartida.
  await writeFile(
    tasksPath,
    gateCompleteTasks({
      findings: [GATE_PENDING],
      reviews: [GATE_APPROVED, gateDelta("brief"), gateDelta("test"), gateDelta("alcance")],
    }),
    "utf8",
  );
  const tercera = runGateDocs(root, ["--siguiente"]);
  assert.equal(tercera.status, 0, tercera.stderr);
  assert.deepEqual(trailingSiguiente(tercera.stdout), [
    "SIGUIENTE: —",
    "MOTIVO: tope de 3 rondas en revisión de artefactos",
  ]);
  const cierreTercera = runGateDocs(root, [
    "--cierre", "cambio-a", "--comando", "openspec-review cambio-a",
    "--estado-registro", "bloqueado", "--autor", "Test", "--nota", "tope de 3 rondas",
  ]);
  assert.equal(cierreTercera.status, 0, cierreTercera.stderr);
  assert.deepEqual(trailingSiguiente(cierreTercera.stdout), [
    "SIGUIENTE: —",
    "MOTIVO: tope de 3 rondas en revisión de artefactos",
  ]);
  log = await readGateCommandLog(root);
  assert.ok(!/\| pendiente \|/.test(log), "tampoco registra recomendación con tope de rondas");
});

test("puerta de artefactos: la consulta canónica consume el lector cargado tras la guarda", async () => {
  const { root, laneDir, runGit } = await makeCanonicalProject();
  const readerPath = path.join(root, "scripts", "artifact-review.mjs");
  const fakeReader = `export function readArtifactGate() {
  return {
    state: "blocked",
    findings: {
      status: "blocked",
      blockIds: ["R1"],
      pendingIds: [],
      blockedFindings: [{ id: "R1", round: "1", position: 1 }],
      pendingReviewFindings: [],
      problem: null,
    },
    review: { status: "approved", verdict: "APROBADO" },
  };
}
`;
  await writeFile(readerPath, fakeReader, "utf8");
  runGit(["add", "scripts/artifact-review.mjs"]);
  runGit(["commit", "-m", "test: lector canónico bloqueante"]);
  // La copia del carril conserva el lector real: si el motor no consumiera el
  // lector canónico cargado, la consulta saldría clara y el test sería rojo.
  const runDocs = makeFixDocsRunner(root, await makeFixGh({ prs: [] }));

  const json = runDocs(laneDir, ["--estado", "--canonical-status", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  const row = JSON.parse(json.stdout).rows[0];
  assert.equal(row.estado, "bloqueado");
  assert.equal(row.command, "—");
  assert.match(row.motivo, /R1/);
  assert.deepEqual(row.artifacts.blockIds, ["R1"]);
  const human = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(normalizeEstado(human.stdout), /^COMANDO: —$/m);
  assert.match(human.stdout, /^MOTIVO: .*R1.*$/m);
});

test("puerta de artefactos W1: el JSON de estado y decisión conserva claves y tipos", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings: [GATE_AHORA], reviews: [GATE_APPROVED] }),
    "cambio-b": gateTasks({ findings: [], reviews: [GATE_APPROVED] }),
  });
  const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

  const stateRun = runGateDocs(root, ["--estado", "--lane", "cambio-b", "--json"]);
  assert.equal(stateRun.status, 0, stateRun.stderr);
  assert.equal(stateRun.stderr, "", "el JSON de estado no mezcla diagnósticos");
  const state = JSON.parse(stateRun.stdout);
  assert.deepEqual(
    Object.keys(state).sort(),
    [
      "scope",
      "current",
      "engine",
      "contextStatus",
      "warnings",
      "automation",
      "rows",
      "others",
      "command",
      "reason",
      "hint",
      "curation",
    ].sort(),
  );
  assert.deepEqual(
    Object.keys(state.current).sort(),
    ["kind", "change", "block", "branch", "worktree"].sort(),
  );
  assert.equal(typeof state.current.kind, "string");
  assert.equal(state.current.change, "cambio-b");
  assert.equal(state.current.block, 1);
  assert.equal(state.current.branch, null);
  assert.equal(state.current.worktree, null);
  assert.deepEqual(Object.keys(state.engine).sort(), ["mode", "root"].sort());
  assert.equal(state.engine.mode, "local");
  assert.equal(typeof state.engine.root, "string");
  assert.equal(state.contextStatus, null);
  assert.ok(Array.isArray(state.warnings));
  assert.ok(isObject(state.automation));
  assert.deepEqual(
    Object.keys(state.automation).sort(),
    ["openPr", "merge", "pauseAfterHard", "ambiguity", "domainCollision"].sort(),
  );
  assert.equal(state.hint, null);
  assert.equal(state.curation, null);
  assert.equal(typeof state.command, "string");
  assert.equal(typeof state.reason, "string");

  assert.ok(Array.isArray(state.rows));
  assert.equal(state.rows.length, 1);
  const row = state.rows[0];
  assert.deepEqual(
    Object.keys(row).sort(),
    [
      "change",
      "done",
      "total",
      "block",
      "lane",
      "pr",
      "prUnknown",
      "ci",
      "estado",
      "motivo",
      "command",
      "reason",
      "sequence",
      "artifacts",
    ].sort(),
  );
  assert.equal(typeof row.change, "string");
  assert.ok(Number.isInteger(row.done));
  assert.ok(Number.isInteger(row.total));
  assert.equal(typeof row.block, "string");
  assert.equal(row.lane, null);
  assert.equal(row.pr, null);
  assert.equal(typeof row.prUnknown, "boolean");
  assert.equal(typeof row.ci, "string");
  assert.equal(typeof row.estado, "string");
  assert.equal(typeof row.motivo, "string");
  assert.equal(typeof row.command, "string");
  assert.equal(typeof row.reason, "string");
  assert.ok(Array.isArray(row.sequence) && row.sequence.length > 0);
  for (const step of row.sequence) {
    assert.deepEqual(Object.keys(step).sort(), ["command", "done", "status"].sort());
    assert.equal(typeof step.command, "string");
    assert.equal(typeof step.done, "boolean");
    assert.equal(typeof step.status, "string");
  }
  assert.deepEqual(
    Object.keys(row.artifacts).sort(),
    ["state", "blockIds", "pendingIds", "problem"].sort(),
  );
  assert.equal(row.artifacts.state, "clear");
  assert.ok(Array.isArray(row.artifacts.blockIds));
  assert.ok(Array.isArray(row.artifacts.pendingIds));

  assert.ok(Array.isArray(state.others));
  assert.equal(state.others.length, 1);
  assert.deepEqual(
    Object.keys(state.others[0]).sort(),
    ["change", "block", "lane", "pr", "estado", "motivo", "remoteOnly"].sort(),
  );
  assert.equal(state.others[0].change, "cambio-a");
  assert.equal(state.others[0].lane, null);
  assert.equal(state.others[0].pr, null);
  assert.equal(typeof state.others[0].remoteOnly, "boolean");

  const decisionRun = runGateDocs(root, ["--decide", "--lane", "cambio-b"]);
  assert.equal(decisionRun.status, 0, decisionRun.stderr);
  assert.equal(decisionRun.stderr, "", "el JSON de decisión no mezcla diagnósticos");
  const decision = JSON.parse(decisionRun.stdout);
  assert.deepEqual(
    Object.keys(decision).sort(),
    [
      "scope",
      "change",
      "block",
      "state",
      "action",
      "tasks",
      "reviewScope",
      "level",
      "model",
      "prompt",
      "candidates",
      "reason",
      "command",
      "automation",
      "artifacts",
    ].sort(),
  );
  assert.equal(decision.scope, "lane");
  assert.equal(decision.change, "cambio-b");
  assert.equal(decision.block, 1);
  assert.equal(typeof decision.state, "string");
  assert.equal(typeof decision.action, "string");
  assert.ok(Array.isArray(decision.tasks));
  assert.equal(decision.reviewScope, null);
  assert.equal(decision.level, null);
  assert.equal(decision.model, null);
  assert.equal(decision.prompt, null);
  assert.ok(Array.isArray(decision.candidates));
  assert.equal(typeof decision.reason, "string");
  assert.equal(typeof decision.command, "string");
  assert.ok(isObject(decision.automation));
  assert.ok(isObject(decision.artifacts));

  // `artifacts` es el único añadido a las claves previas de fila y decisión.
  const previousRowKeys = [
    "change",
    "done",
    "total",
    "block",
    "lane",
    "pr",
    "prUnknown",
    "ci",
    "estado",
    "motivo",
    "command",
    "reason",
    "sequence",
  ];
  const previousDecisionKeys = [
    "scope",
    "change",
    "block",
    "state",
    "action",
    "tasks",
    "reviewScope",
    "level",
    "model",
    "prompt",
    "candidates",
    "reason",
    "command",
    "automation",
  ];
  assert.deepEqual(Object.keys(row).sort(), [...previousRowKeys, "artifacts"].sort());
  assert.deepEqual(Object.keys(decision).sort(), [...previousDecisionKeys, "artifacts"].sort());

  // La salida humana no es JSON y el JSON no contiene la ficha humana.
  const human = runGateDocs(root, ["--estado", "--lane", "cambio-b"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /^COMANDO: /m);
  assert.throws(() => JSON.parse(human.stdout));
  assert.ok(!stateRun.stdout.includes("COMANDO:"));
  assert.ok(!decisionRun.stdout.includes("| CAMBIO |"));
});

test("puerta de artefactos W2: los delta alimentan el contador y las revisiones exactas no", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings: [], reviews: [GATE_APPROVED] }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");
  const delta = (cause) =>
    `| artefactos (delta) | CAMBIOS NECESARIOS · causa: ${cause} · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-11 12:00 |`;
  const exact = (cause) =>
    `| artefactos | CAMBIOS NECESARIOS · causa: ${cause} · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-11 12:00 |`;

  // Dos delta con la misma causa: el contador existente detiene estado y decisor.
  await writeFile(
    tasksPath,
    gateTasks({ findings: [], reviews: [GATE_APPROVED, delta("test"), delta("test")] }),
    "utf8",
  );
  const twoHuman = runGateDocs(root, ["--estado"]);
  assert.equal(twoHuman.status, 0, twoHuman.stderr);
  const twoOut = normalizeEstado(twoHuman.stdout);
  assert.match(twoOut, /^COMANDO: —$/m);
  assert.match(twoOut, /^MOTIVO: misma Review-Causa \(test\) en 2 rondas de artefactos$/m);
  const twoJson = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(twoJson.rows[0].estado, "bloqueado");
  assert.equal(twoJson.rows[0].command, "—");
  const twoDecision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(twoDecision.state, "blocked");
  assert.equal(twoDecision.action, "stop");
  assert.equal(twoDecision.command, "—");
  assert.match(twoDecision.reason, /misma Review-Causa \(test\) en 2 rondas de artefactos/);

  // Tres delta con causas distintas: tope de 3 rondas.
  await writeFile(
    tasksPath,
    gateTasks({
      findings: [],
      reviews: [GATE_APPROVED, delta("brief"), delta("test"), delta("alcance")],
    }),
    "utf8",
  );
  const threeHuman = runGateDocs(root, ["--estado"]);
  assert.equal(threeHuman.status, 0, threeHuman.stderr);
  const threeOut = normalizeEstado(threeHuman.stdout);
  assert.match(threeOut, /^COMANDO: —$/m);
  assert.match(threeOut, /^MOTIVO: tope de 3 rondas en revisión de artefactos$/m);
  const threeJson = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(threeJson.rows[0].estado, "bloqueado");
  assert.match(threeJson.rows[0].motivo, /tope de 3 rondas en revisión de artefactos/);
  const threeDecision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(threeDecision.state, "blocked");
  assert.equal(threeDecision.action, "stop");
  assert.match(threeDecision.reason, /tope de 3 rondas en revisión de artefactos/);

  // Revisiones `artefactos` exactas repetidas no entran al contador: su puerta normal.
  await writeFile(
    tasksPath,
    gateTasks({ findings: [], reviews: [GATE_APPROVED, exact("test"), exact("test")] }),
    "utf8",
  );
  const exactHuman = runGateDocs(root, ["--estado"]);
  assert.equal(exactHuman.status, 0, exactHuman.stderr);
  const exactOut = normalizeEstado(exactHuman.stdout);
  assert.match(exactOut, /^COMANDO: \/openspec-review cambio-a$/m);
  assert.match(
    exactOut,
    /^MOTIVO: revisión con CAMBIOS NECESARIOS: corrige los artefactos y repite \/openspec-review$/m,
  );
  assert.ok(!/^MOTIVO: .*Review-Causa/m.test(exactOut));
  const exactJson = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(exactJson.rows[0].estado, "listo");
  assert.equal(exactJson.rows[0].command, "/openspec-review cambio-a");
  assert.equal(exactJson.rows[0].artifacts.state, "review-required");
  const exactDecision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(exactDecision.state, "artifacts-changes");
  assert.equal(exactDecision.action, "review-artifacts");
});

test("puerta de artefactos W2: precedencia de «Ahora» y parada por límite con re-revisión pendiente", async () => {
  const root = await makeArtifactGateProject({
    "cambio-a": gateTasks({ findings: [GATE_AHORA], reviews: [GATE_APPROVED] }),
  });
  const tasksPath = path.join(root, "openspec", "changes", "cambio-a", "tasks.md");
  const delta = (cause) =>
    `| artefactos (delta) | CAMBIOS NECESARIOS · causa: ${cause} · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-11 12:00 |`;

  // `Ahora` + contador bloqueado: prevalece la corrección (H11) con sus IDs.
  await writeFile(
    tasksPath,
    gateTasks({
      findings: [GATE_AHORA],
      reviews: [GATE_APPROVED, delta("test"), delta("test")],
    }),
    "utf8",
  );
  const ahoraHuman = runGateDocs(root, ["--estado"]);
  assert.equal(ahoraHuman.status, 0, ahoraHuman.stderr);
  const ahoraOut = normalizeEstado(ahoraHuman.stdout);
  assert.match(ahoraOut, /^COMANDO: —$/m);
  assert.match(
    ahoraOut,
    /^MOTIVO: hallazgos de artefactos «Ahora» pendientes de corrección \(H1\)$/m,
  );
  assert.ok(!/Review-Causa/.test(ahoraOut), "el motivo visible es la corrección, no el contador");
  const ahoraJson = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(ahoraJson.rows[0].estado, "bloqueado");
  assert.equal(ahoraJson.rows[0].artifacts.state, "blocked");
  const ahoraDecision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(ahoraDecision.state, "blocked");
  assert.equal(ahoraDecision.action, "stop");
  assert.match(ahoraDecision.reason, /«Ahora».*H1/);
  assert.ok(!/Review-Causa/.test(ahoraDecision.reason));

  // Corrección pendiente + contador: H02 exige parada compartida en las tres
  // vistas, con el motivo del límite y sin recomendar la revisión.
  await writeFile(
    tasksPath,
    gateTasks({
      findings: [GATE_PENDING],
      reviews: [GATE_APPROVED, delta("test"), delta("test")],
    }),
    "utf8",
  );
  const pendHuman = runGateDocs(root, ["--estado"]);
  assert.equal(pendHuman.status, 0, pendHuman.stderr);
  const pendOut = normalizeEstado(pendHuman.stdout);
  assert.match(pendOut, /^COMANDO: —$/m);
  assert.match(pendOut, /^MOTIVO: misma Review-Causa \(test\) en 2 rondas de artefactos$/m);
  assert.ok(!/^\[siguiente\].*\/openspec-review/m.test(pendOut));
  assert.ok(!/^\[siguiente\].*(\/coordinar|\/opsx-archive)/m.test(pendOut));
  const pendJson = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(pendJson.rows[0].estado, "bloqueado");
  assert.equal(pendJson.rows[0].artifacts.state, "pending-review");
  assert.equal(pendJson.rows[0].command, "—");
  assert.match(pendJson.rows[0].motivo, /misma Review-Causa \(test\) en 2 rondas de artefactos/);
  const pendDecision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(pendDecision.state, "blocked");
  assert.equal(pendDecision.action, "stop");
  assert.equal(pendDecision.command, "—");
  assert.deepEqual(pendDecision.tasks, []);
  assert.match(pendDecision.reason, /misma Review-Causa \(test\) en 2 rondas de artefactos/);

  // La otra forma del límite (tercera ronda) produce la misma parada.
  await writeFile(
    tasksPath,
    gateTasks({
      findings: [GATE_PENDING],
      reviews: [GATE_APPROVED, delta("brief"), delta("test"), delta("alcance")],
    }),
    "utf8",
  );
  const thirdOut = normalizeEstado(runGateDocs(root, ["--estado"]).stdout);
  assert.match(thirdOut, /^COMANDO: —$/m);
  assert.match(thirdOut, /^MOTIVO: tope de 3 rondas en revisión de artefactos$/m);
  assert.ok(!/^\[siguiente\].*\/openspec-review/m.test(thirdOut));
  const thirdJson = JSON.parse(runGateDocs(root, ["--estado", "--json"]).stdout);
  assert.equal(thirdJson.rows[0].command, "—");
  assert.equal(thirdJson.rows[0].artifacts.state, "pending-review");
  assert.match(thirdJson.rows[0].motivo, /tope de 3 rondas/);
  const thirdDecision = JSON.parse(runGateDocs(root, ["--decide"]).stdout);
  assert.equal(thirdDecision.state, "blocked");
  assert.equal(thirdDecision.command, "—");
  assert.match(thirdDecision.reason, /tope de 3 rondas/);
});
