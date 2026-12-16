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

test("los módulos del motor se importan sin ejecutar el CLI ni lanzar git", () => {
  const decisionUrl = new URL("./docs-sync-decision.mjs", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `await import(${JSON.stringify(decisionUrl)});`],
    { cwd: tmpdir(), encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("rechaza docs.commandLog que no sea booleano", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  await writeFile(
    path.join(project.root, "harness.config.json"),
    JSON.stringify({ docs: { commandLog: "sí" } }),
    "utf8",
  );
  const res = runSync(project.root);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /docs\.commandLog debe ser un booleano/);
});
