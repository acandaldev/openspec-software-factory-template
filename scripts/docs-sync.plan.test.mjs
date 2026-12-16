import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readArtifactGate } from "./artifact-review.mjs";
import { HERE, SCRIPT, READER, CHANGE, LONG_RESULT, TASKS_MD, CANONICAL_HISTORY, DUPLICATED_HISTORY, makeProject, runSync, PLAN_TASKS, runPlan, normalizeEstado, ESTADO_MEMORY, makeEstadoProject, makeEstadoProjectSoloCura, makeEstadoProjectNuevo, makeEstadoProjectRevisado, makeEstadoProjectVacio, makeEstadoProjectBloque2, makeCommandLogProject, runRegistra, makeEstadoProjectCompleto, makeParallelLanesProject, makeFakeGh, makeFixGh, makeFixDocsRunner, makeFixWorktree, EXTERNAL_PLAN_TASKS, makeEstadoProjectExterna, makeEstadoProjectExternaMerged, makeEstadoProjectSoloExterna, makeCanonicalProject, normalizeRealPath, makeCanonicalProjectRemote, FINDINGS_HEADER, REVIEWS_HEADER, APPROVED_REVIEW, CHANGES_REVIEW, DELTA_APPROVED_REVIEW, DELTA_CHANGES_REVIEW, tasksForGate, tasksWithFindings, VALID_AHORA_FINDINGS, VALID_NON_BLOCKING_FINDINGS, ILLEGIBLE_FINDINGS, AHORA_FINDINGS, GATE_FINDINGS_HEADER, GATE_REVIEWS_HEADER, GATE_APPROVED, GATE_CHANGES, GATE_AHORA, GATE_PENDING, gateTasks, makeArtifactGateProject, runGateDocs, gateDelta, gateCompleteTasks, gateMalformedComplete, trailingSiguiente, readGateCommandLog } from "./docs-sync.test-helpers.mjs";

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
    "- [ ] 1.5 Pasar `npm run test:ci` (test: e2e)",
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
  assert.deepEqual(plan.tareas[4].test, ["e2e"], "test:ci dentro de backticks no es etiqueta");
  assert.ok(plan.tareas[4].texto.includes("npm run test:ci"));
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
