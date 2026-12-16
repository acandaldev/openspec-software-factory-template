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

test("--check trata comandos.md como opcional y lo valida si existe o commandLog está activo", async () => {
  const project = await makeProject(CANONICAL_HISTORY);
  assert.equal(runSync(project.root).status, 0);
  const logPath = path.join(project.root, "openspec", "changes", CHANGE, "comandos.md");
  await rm(logPath);
  const runCheck = () =>
    spawnSync(process.execPath, [path.join(project.root, "scripts", "docs-sync.mjs"), "--check"], {
      cwd: project.root,
      encoding: "utf8",
    });

  // Por defecto (docs.commandLog: false) la ausencia de comandos.md no es error.
  const missingOptional = runCheck();
  assert.equal(missingOptional.status, 0, missingOptional.stderr);
  assert.doesNotMatch(missingOptional.stderr, /comandos\.md no existe/);

  // Si el fichero existe, se sigue validando su formato.
  await writeFile(logPath, "# Comandos\n\nsin tabla\n", "utf8");
  const malformed = runCheck();
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /no tiene la tabla de comandos/);
  await rm(logPath);

  // Con docs.commandLog: true vuelve a exigirse.
  await writeFile(
    path.join(project.root, "harness.config.json"),
    JSON.stringify({ docs: { commandLog: true } }),
    "utf8",
  );
  const missingRequired = runCheck();
  assert.equal(missingRequired.status, 1);
  assert.match(missingRequired.stderr, /comandos\.md no existe: todo cambio activo registra sus comandos/);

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
  assert.equal(present.status, 0, present.stderr);
  assert.doesNotMatch(present.stderr, /comandos\.md no existe/);
  assert.doesNotMatch(present.stderr, /no tiene la tabla de comandos/);
});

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
