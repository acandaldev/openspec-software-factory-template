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

test("cambio sin comandos.md pasa --check y --cierre no ensucia el worktree", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  const runGit = (args) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: prepara cambio sin comandos"]);
  const logPath = path.join(root, "openspec", "changes", "nuevo", "comandos.md");

  const check = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--check"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(check.status, 0, check.stderr);
  assert.doesNotMatch(check.stderr, /comandos\.md no existe/);

  const cierre = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "docs-sync.mjs"),
      "--cierre", "nuevo",
      "--comando", "openspec-review nuevo",
      "--autor", "Test",
      "--nota", "APROBADO",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(cierre.status, 0, cierre.stderr);
  assert.match(cierre.stdout, /^SIGUIENTE: /m);
  assert.match(cierre.stdout, /^MOTIVO: /m);
  await assert.rejects(readFile(logPath, "utf8"));
  assert.equal(runGit(["status", "--porcelain"]), "", "no crea ficheros nuevos en el árbol");
});

test("docs.commandLog true hace que --cierre cree y actualice comandos.md", async () => {
  const root = await makeEstadoProjectRevisado("APROBADO");
  const logPath = path.join(root, "openspec", "changes", "nuevo", "comandos.md");
  await writeFile(
    path.join(root, "harness.config.json"),
    JSON.stringify({ docs: { commandLog: true } }),
    "utf8",
  );

  const cierre = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts", "docs-sync.mjs"),
      "--cierre", "nuevo",
      "--comando", "openspec-review nuevo",
      "--autor", "Test",
      "--nota", "APROBADO",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(cierre.status, 0, cierre.stderr);
  const log = await readFile(logPath, "utf8");
  assert.match(log, /^\| C1 \| .* \| \/openspec-review nuevo \| ejecutado \| usuario \| Test \| APROBADO \|$/m);
  assert.match(log, /^\| C2 \| .* \| \/coordinar nuevo 1 \| pendiente \| propuesto \| Test \|/m);
});
