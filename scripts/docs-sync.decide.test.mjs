import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readArtifactGate } from "./artifact-review.mjs";
import { DECISION_ACTIONS, DECISION_PROMPTS, DECISION_STATES, validateDecision } from "./docs-sync-decision.mjs";
import { HERE, SCRIPT, READER, CHANGE, LONG_RESULT, TASKS_MD, CANONICAL_HISTORY, DUPLICATED_HISTORY, makeProject, runSync, PLAN_TASKS, runPlan, normalizeEstado, ESTADO_MEMORY, makeEstadoProject, makeEstadoProjectSoloCura, makeEstadoProjectNuevo, makeEstadoProjectRevisado, makeEstadoProjectVacio, makeEstadoProjectBloque2, makeCommandLogProject, runRegistra, makeEstadoProjectCompleto, makeParallelLanesProject, makeFakeGh, makeFixGh, makeFixDocsRunner, makeFixWorktree, EXTERNAL_PLAN_TASKS, makeEstadoProjectExterna, makeEstadoProjectExternaMerged, makeEstadoProjectSoloExterna, makeCanonicalProject, normalizeRealPath, makeCanonicalProjectRemote, FINDINGS_HEADER, REVIEWS_HEADER, APPROVED_REVIEW, CHANGES_REVIEW, DELTA_APPROVED_REVIEW, DELTA_CHANGES_REVIEW, tasksForGate, tasksWithFindings, VALID_AHORA_FINDINGS, VALID_NON_BLOCKING_FINDINGS, ILLEGIBLE_FINDINGS, AHORA_FINDINGS, GATE_FINDINGS_HEADER, GATE_REVIEWS_HEADER, GATE_APPROVED, GATE_CHANGES, GATE_AHORA, GATE_PENDING, gateTasks, makeArtifactGateProject, runGateDocs, gateDelta, gateCompleteTasks, gateMalformedComplete, trailingSiguiente, readGateCommandLog } from "./docs-sync.test-helpers.mjs";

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

test("--decide devuelve external-pending/verify-external cuando solo queda una verificación externa", async () => {
  const root = await makeEstadoProjectExterna();
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--decide"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const decision = JSON.parse(result.stdout);

  assert.equal(decision.state, "external-pending");
  assert.equal(decision.action, "verify-external");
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

test("--decide distingue external-pending/verify-external y fix/stop", async () => {
  const externaRoot = await makeEstadoProjectExterna();
  const ext = spawnSync(
    process.execPath,
    [path.join(externaRoot, "scripts", "docs-sync.mjs"), "--decide"],
    { cwd: externaRoot, encoding: "utf8" },
  );
  assert.equal(ext.status, 0, ext.stderr);
  const extDec = JSON.parse(ext.stdout);
  assert.equal(extDec.state, "external-pending");
  assert.equal(extDec.action, "verify-external");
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

test("--decide --task acota la decisión a una tarea suelta", async () => {
  const root = await makeEstadoProjectNuevo();
  const tasksPath = path.join(root, "openspec", "changes", "nuevo", "tasks.md");
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "> Entrega: base · Dominios: api",
    "",
    "- [ ] 1.1 [HARD] Base (test: unit)",
    "- [ ] 1.2 [FAST] Siguiente (test: unit)",
    "- [ ] 1.3 Verificar (test: none) (externa)",
    "",
    "## 2. Siguiente",
    "> Entrega: extra · Dominios: api",
    "",
    "- [ ] 2.1 Después (test: unit)",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-10 10:00 |",
    "",
  ].join("\n");
  await writeFile(tasksPath, tasks, "utf8");
  const runGit = (args, cwd = root) => {
    const result = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: prepara tareas"]);

  const decide = (cwd, extra = []) => {
    const result = spawnSync(
      process.execPath,
      [path.join(root, "scripts", "docs-sync.mjs"), "--decide", ...extra],
      { cwd, encoding: "utf8" },
    );
    return result;
  };

  // Sin carril, la tarea pide apertura de carril y conserva el alcance.
  const noLane = decide(root, ["--task", "1.1"]);
  assert.equal(noLane.status, 0, noLane.stderr);
  const dOpen = JSON.parse(noLane.stdout);
  assert.equal(dOpen.state, "lane-missing");
  assert.equal(dOpen.action, "open-lane");
  assert.equal(dOpen.task, "1.1");
  assert.deepEqual(dOpen.tasks, ["1.1"]);

  const wt = path.join(root, "paralelo", "nuevo-1");
  runGit(["worktree", "add", "-b", "feat/nuevo-1", wt]);
  const wtTasks = path.join(wt, "openspec", "changes", "nuevo", "tasks.md");

  const ready = decide(wt, ["--task", "1.1"]);
  assert.equal(ready.status, 0, ready.stderr);
  const dReady = JSON.parse(ready.stdout);
  assert.equal(dReady.state, "task-ready");
  assert.equal(dReady.action, "implement");
  assert.equal(dReady.task, "1.1");
  assert.deepEqual(dReady.tasks, ["1.1"]);
  assert.equal(dReady.level, "HARD");
  assert.deepEqual(dReady.testLayers, ["unit"]);
  assert.equal(dReady.command, "/coordinar nuevo 1.1");

  // Desde el carril del bloque 1 no se puede proponer una tarea del bloque 2.
  const wrongLane = decide(wt, ["--task", "2.1"]);
  assert.equal(wrongLane.status, 0, wrongLane.stderr);
  const dWrongLane = JSON.parse(wrongLane.stdout);
  assert.equal(dWrongLane.state, "wrong-lane");
  assert.equal(dWrongLane.action, "stop");
  assert.equal(dWrongLane.command, "—");

  // Desde main, con el bloque 1 abierto sin mergear, el bloque 2 queda bloqueado.
  const blockedByBlock = decide(root, ["--task", "2.1"]);
  assert.equal(blockedByBlock.status, 0, blockedByBlock.stderr);
  const dBlockedByBlock = JSON.parse(blockedByBlock.stdout);
  assert.equal(dBlockedByBlock.state, "task-blocked");
  assert.equal(dBlockedByBlock.action, "stop");
  assert.match(dBlockedByBlock.reason, /el bloque 1 no está cerrado/);

  // 1.2 depende implícitamente de 1.1: no se propone hasta hacerla.
  const blocked = decide(wt, ["--task", "1.2"]);
  assert.equal(blocked.status, 0, blocked.stderr);
  const dBlocked = JSON.parse(blocked.stdout);
  assert.equal(dBlocked.state, "task-blocked");
  assert.equal(dBlocked.action, "stop");
  assert.deepEqual(dBlocked.tasks, ["1.2"]);
  assert.match(dBlocked.reason, /dependencias pendientes \(1\.1\)/);

  // Con 1.1 hecha y revisada, 1.2 se propone sola y 1.1 ya no.
  const doneTasks = tasks
    .replace("- [ ] 1.1", "- [x] 1.1")
    .replace(
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-10 10:00 |",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-10 10:00 |\n| 1.1 | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-10 10:15 |",
    );
  await writeFile(wtTasks, doneTasks, "utf8");
  runGit(["add", "."], wt);
  runGit(["commit", "-m", "feat: 1.1"], wt);

  const next = decide(wt, ["--task", "1.2"]);
  assert.equal(next.status, 0, next.stderr);
  const dNext = JSON.parse(next.stdout);
  assert.equal(dNext.state, "task-ready");
  assert.equal(dNext.action, "implement");
  assert.equal(dNext.task, "1.2");
  assert.deepEqual(dNext.tasks, ["1.2"]);
  assert.equal(dNext.level, "FAST");
  assert.deepEqual(dNext.testLayers, ["unit"]);
  assert.equal(dNext.command, "/coordinar nuevo 1.2");

  const done = decide(wt, ["--task", "1.1"]);
  assert.equal(done.status, 0, done.stderr);
  const dDone = JSON.parse(done.stdout);
  assert.equal(dDone.state, "task-done");
  assert.equal(dDone.action, "noop");
  assert.equal(dDone.command, "—");

  const external = decide(wt, ["--task", "1.3"]);
  assert.equal(external.status, 0, external.stderr);
  const dExternal = JSON.parse(external.stdout);
  assert.equal(dExternal.state, "external-pending");
  assert.equal(dExternal.action, "verify-external");
  assert.deepEqual(dExternal.tasks, ["1.3"]);

  // Una (externa) ya verificada y marcada [x] es task-done, no verify-external.
  await writeFile(wtTasks, doneTasks.replace("- [ ] 1.3", "- [x] 1.3"), "utf8");
  runGit(["add", "."], wt);
  runGit(["commit", "-m", "chore: verifica externa"], wt);
  const externalDone = decide(wt, ["--task", "1.3"]);
  assert.equal(externalDone.status, 0, externalDone.stderr);
  const dExternalDone = JSON.parse(externalDone.stdout);
  assert.equal(dExternalDone.state, "task-done");
  assert.equal(dExternalDone.action, "noop");

  // Errores de entrada: tarea inexistente, valor ausente y fuera de --decide.
  const missing = decide(wt, ["--task", "9.9"]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /no existe en el plan/);
  const noValue = decide(wt, ["--task"]);
  assert.equal(noValue.status, 2);
  assert.match(noValue.stderr, /falta el valor de --task/);
  const wrongMode = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--estado", "--task", "1.1"],
    { cwd: wt, encoding: "utf8" },
  );
  assert.equal(wrongMode.status, 2);
  assert.match(wrongMode.stderr, /--task solo es válido junto con --decide/);
});

// ------------------------------------------------------------ Marcha rápida

test("--decide --fix exige rama fix/<tema> y decide estados, revisión y PR", async () => {
  const root = await makeEstadoProjectNuevo();
  const config = {
    models: {
      implementHard: "prov/impl-hard",
      implementNormal: "prov/impl-normal",
      implementFast: "prov/impl-fast",
      reviewHard: "prov/rev-hard",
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
  };
  await writeFile(path.join(root, "harness.config.json"), `${JSON.stringify(config, null, 2)}\n`, "utf8");
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `git ${args.join(" ")}: ${res.stderr}`);
    return res.stdout.trim();
  };
  const commit = (cwd, message) => runGit(["commit", "--allow-empty", "-m", message], cwd);
  runGit(["add", "."]);
  commit(root, "chore: configura modelos");

  const decideFix = (cwd, ghBin = null, extra = []) => {
    const env = ghBin ? { ...process.env, OPENSPEC_GH_BIN: ghBin } : process.env;
    return spawnSync(
      process.execPath,
      [path.join(root, "scripts", "docs-sync.mjs"), "--decide", "--fix", ...extra],
      { cwd, encoding: "utf8", env },
    );
  };

  // Fuera de una rama fix/<tema> falla con código 2.
  const outside = decideFix(root, await makeFixGh({ prs: [] }));
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /fix\/<tema>/);

  const fixDir = path.join(root, "paralelo", "fix-login");
  runGit(["worktree", "add", "-b", "fix/login", fixDir]);
  const noPrGh = await makeFixGh({ prs: [] });

  // Sin commits propios: fix-ready con implementNormal.
  const fresh = decideFix(fixDir, noPrGh);
  assert.equal(fresh.status, 0, fresh.stderr);
  const dFresh = JSON.parse(fresh.stdout);
  assert.equal(dFresh.state, "fix-ready");
  assert.equal(dFresh.action, "implement");
  assert.deepEqual(dFresh.tasks, ["fix"]);
  assert.equal(dFresh.level, "NORMAL");
  assert.equal(dFresh.model, "prov/impl-normal");
  assert.equal(dFresh.command, "/coordinar --fix login");
  assert.deepEqual(validateDecision(dFresh), []);

  // Árbol sucio: blocked/stop.
  await writeFile(path.join(fixDir, "sucio.txt"), "x\n", "utf8");
  const dirty = JSON.parse(decideFix(fixDir, noPrGh).stdout);
  assert.equal(dirty.state, "blocked");
  assert.equal(dirty.action, "stop");
  await rm(path.join(fixDir, "sucio.txt"));

  // Commit de código sin revisión: review-pending con reviewNormal.
  await writeFile(path.join(fixDir, "login.txt"), "ok\n", "utf8");
  runGit(["add", "."], fixDir);
  commit(fixDir, "fix: valida login");
  const pendingReview = JSON.parse(decideFix(fixDir, noPrGh).stdout);
  assert.equal(pendingReview.state, "review-pending");
  assert.equal(pendingReview.action, "review");
  assert.equal(pendingReview.reviewScope, "fix/login");
  assert.equal(pendingReview.level, "NORMAL");
  assert.equal(pendingReview.model, "prov/rev-normal");
  assert.deepEqual(validateDecision(pendingReview), []);

  // Revisión con CAMBIOS NECESARIOS en ronda 1: vuelve a implement.
  const reviewCommit = (verdict, round, cause = null) => {
    const trailers = [
      "Review-Veredicto: " + verdict,
      "Review-Modelo: prov/rev-normal",
      "Review-Ronda: " + round,
      "Review-Hallazgos: 1",
      ...(cause ? [`Review-Causa: ${cause}`] : []),
    ].join("\n");
    commit(fixDir, `chore: registra revisión\n\n${trailers}`);
  };
  reviewCommit("CAMBIOS NECESARIOS · causa: test", 1, "test");
  const changes1 = JSON.parse(decideFix(fixDir, noPrGh).stdout);
  assert.equal(changes1.state, "fix-ready");
  assert.equal(changes1.action, "implement");
  assert.equal(changes1.model, "prov/impl-normal");
  assert.deepEqual(validateDecision(changes1), []);

  // Dos rondas seguidas con la misma Review-Causa: blocked/stop.
  reviewCommit("CAMBIOS NECESARIOS · causa: test", 2, "test");
  const repeated = JSON.parse(decideFix(fixDir, noPrGh).stdout);
  assert.equal(repeated.state, "blocked");
  assert.equal(repeated.action, "stop");
  assert.match(repeated.reason, /misma Review-Causa \(test\)/);

  // Nueva revisión en ronda 3: tope de 3 rondas -> blocked/stop.
  await writeFile(path.join(fixDir, "login.txt"), "ok2\n", "utf8");
  runGit(["add", "."], fixDir);
  commit(fixDir, "fix: segunda corrección");
  reviewCommit("CAMBIOS NECESARIOS · causa: regla", 3, "regla");
  const capped = JSON.parse(decideFix(fixDir, noPrGh).stdout);
  assert.equal(capped.state, "blocked");
  assert.equal(capped.action, "stop");
  assert.match(capped.reason, /tope de 3 rondas/);

  // Corrección tras tope y revisión APROBADA sin PR: block-complete/close-block.
  await writeFile(path.join(fixDir, "login.txt"), "ok3\n", "utf8");
  runGit(["add", "."], fixDir);
  commit(fixDir, "fix: tercera corrección");
  reviewCommit("APROBADO · 0 C · 0 W · 0 S", 1);
  const noPr = JSON.parse(decideFix(fixDir, noPrGh).stdout);
  assert.equal(noPr.state, "block-complete");
  assert.equal(noPr.action, "close-block");
  assert.equal(noPr.prompt, "confirm-open-pr");
  assert.deepEqual(validateDecision(noPr), []);

  const tip = runGit(["rev-parse", "HEAD"], fixDir);
  const openPr = {
    number: 12,
    state: "OPEN",
    headRefName: "fix/login",
    headRefOid: tip,
    baseRefName: "main",
    mergedAt: null,
    mergeCommit: null,
  };
  const prGh = (rollup) => makeFixGh({ prs: [openPr], rollup });

  // PR abierta con CI en curso: ci-pending/wait-ci.
  const pendingCi = JSON.parse(
    decideFix(fixDir, await prGh([{ status: "IN_PROGRESS", conclusion: null }])).stdout,
  );
  assert.equal(pendingCi.state, "ci-pending");
  assert.equal(pendingCi.action, "wait-ci");
  assert.deepEqual(validateDecision(pendingCi), []);

  // PR abierta con CI rojo: blocked/stop.
  const redCi = JSON.parse(decideFix(fixDir, await prGh([{ conclusion: "FAILURE" }])).stdout);
  assert.equal(redCi.state, "blocked");
  assert.equal(redCi.action, "stop");
  assert.equal(redCi.reason, "CI rojo");

  // PR abierta con CI verde: ready-to-merge/merge con prompt confirm-merge.
  const greenCi = JSON.parse(decideFix(fixDir, await prGh([{ conclusion: "SUCCESS" }])).stdout);
  assert.equal(greenCi.state, "ready-to-merge");
  assert.equal(greenCi.action, "merge");
  assert.equal(greenCi.prompt, "confirm-merge");
  assert.deepEqual(validateDecision(greenCi), []);

  // Sin checks también es CI verde/no checks -> ready-to-merge.
  const noChecks = JSON.parse(decideFix(fixDir, await prGh([])).stdout);
  assert.equal(noChecks.state, "ready-to-merge");
  assert.equal(noChecks.action, "merge");

  // Rama integrada en main: lane-merged/cleanup-lane con close --fix.
  runGit(["merge", "--no-ff", "fix/login", "-m", "merge: fix"], root);
  const merged = JSON.parse(decideFix(fixDir, noPrGh).stdout);
  assert.equal(merged.state, "lane-merged", JSON.stringify(merged));
  assert.equal(merged.action, "cleanup-lane");
  assert.equal(merged.command, "node scripts/worktree-deps.mjs close --fix login");
  assert.deepEqual(validateDecision(merged), []);

  // --task y --fix no se combinan.
  const combined = decideFix(fixDir, noPrGh, ["--task", "1.1"]);
  assert.equal(combined.status, 2);
  assert.match(combined.stderr, /no se pueden combinar/);
});

test("validateDecision falla cerrado y los enums son conjuntos cerrados", () => {
  assert.equal(Object.isFrozen(DECISION_STATES), true);
  assert.equal(Object.isFrozen(DECISION_ACTIONS), true);
  assert.equal(Object.isFrozen(DECISION_PROMPTS), true);
  assert.ok(DECISION_STATES.has("fix-ready"));
  assert.ok(DECISION_ACTIONS.has("implement"));
  assert.ok(DECISION_PROMPTS.has(null));

  const valid = {
    state: "noop",
    action: "noop",
    prompt: null,
    tasks: [],
    reviewScope: null,
  };
  assert.deepEqual(validateDecision(valid), []);
  assert.ok(validateDecision({ ...valid, state: "inventado" }).some((e) => e.includes("state inválido")));
  assert.ok(validateDecision({ ...valid, action: "inventada" }).some((e) => e.includes("action inválida")));
  assert.ok(validateDecision({ ...valid, prompt: "inventado" }).some((e) => e.includes("prompt inválido")));
  assert.ok(
    validateDecision({ ...valid, action: "implement", tasks: [] }).some((e) => e.includes("tasks no vacío")),
  );
  assert.ok(
    validateDecision({ ...valid, action: "review", reviewScope: null }).some((e) =>
      e.includes("reviewScope"),
    ),
  );
});

test("contrato: todas las actions del enum se documentan en coordinar.md y referencia-tecnica.md", async () => {
  const root = path.resolve(HERE, "..");
  const coordinar = await readFile(path.join(root, ".opencode", "commands", "coordinar.md"), "utf8");
  const referencia = await readFile(path.join(root, "docs", "referencia-tecnica.md"), "utf8");
  for (const action of DECISION_ACTIONS) {
    assert.ok(coordinar.includes(action), `coordinar.md no menciona la action ${action}`);
    assert.ok(referencia.includes(action), `referencia-tecnica.md no menciona la action ${action}`);
  }
});

test("--decide --fix con automation auto deja prompt null para PR y merge", async () => {
  const root = await makeEstadoProjectNuevo();
  await writeFile(
    path.join(root, "harness.config.json"),
    JSON.stringify({
      models: {
        implementHard: "prov/impl-hard",
        implementNormal: "prov/impl-normal",
        implementFast: "prov/impl-fast",
        reviewHard: "prov/rev-hard",
        reviewNormal: "prov/rev-normal",
        reviewFast: "prov/rev-fast",
      },
      automation: {
        openPr: "auto",
        merge: "auto",
        pauseAfterHard: true,
        ambiguity: "fail",
        domainCollision: "stop",
      },
    }),
    "utf8",
  );
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `${args.join(" ")}: ${res.stderr}`);
    return res.stdout.trim();
  };
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: config auto"]);
  const fixDir = path.join(root, "paralelo", "fix-auto");
  runGit(["worktree", "add", "-b", "fix/auto", fixDir]);
  await writeFile(path.join(fixDir, "auto.txt"), "ok\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: auto"], fixDir);
  runGit(
    [
      "commit",
      "--allow-empty",
      "-m",
      "chore: registra revisión\n\nReview-Veredicto: APROBADO · 0 C · 0 W · 0 S\nReview-Modelo: prov/rev-normal\nReview-Ronda: 1\nReview-Hallazgos: 0",
    ],
    fixDir,
  );
  const run = (ghBin) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), "--decide", "--fix"], {
      cwd: fixDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const noPr = JSON.parse(run(await makeFixGh({ prs: [] })).stdout);
  assert.equal(noPr.state, "block-complete");
  assert.equal(noPr.action, "close-block");
  assert.equal(noPr.prompt, null);

  const tip = runGit(["rev-parse", "HEAD"], fixDir);
  const ghBin = await makeFixGh({
    prs: [
      {
        number: 21,
        state: "OPEN",
        headRefName: "fix/auto",
        headRefOid: tip,
        baseRefName: "main",
        mergedAt: null,
        mergeCommit: null,
      },
    ],
    rollup: [{ conclusion: "SUCCESS" }],
  });
  const withPr = JSON.parse(run(ghBin).stdout);
  assert.equal(withPr.state, "ready-to-merge");
  assert.equal(withPr.action, "merge");
  assert.equal(withPr.prompt, null);
});

test("--decide --fix no confunde ramas sin commits, fast-forward con PR mergeada ni racha tras APROBADO", async () => {
  const root = await makeEstadoProjectNuevo();
  await writeFile(
    path.join(root, "harness.config.json"),
    JSON.stringify({
      models: {
        implementHard: "prov/impl-hard",
        implementNormal: "prov/impl-normal",
        implementFast: "prov/impl-fast",
        reviewHard: "prov/rev-hard",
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
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `${args.join(" ")}: ${res.stderr}`);
    return res.stdout.trim();
  };
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: config"]);
  const decideFix = (cwd, ghBin) =>
    spawnSync(
      process.execPath,
      [path.join(root, "scripts", "docs-sync.mjs"), "--decide", "--fix"],
      { cwd, encoding: "utf8", env: { ...process.env, OPENSPEC_GH_BIN: ghBin } },
    );
  const noPrGh = await makeFixGh({ prs: [] });

  // Rama fix/ sin commits y main avanzada con otro merge: no es lane-merged.
  const avanzadoDir = path.join(root, "paralelo", "fix-avanzado");
  runGit(["worktree", "add", "-b", "fix/avanzado", avanzadoDir]);
  runGit(["switch", "-c", "otro-trabajo"]);
  await writeFile(path.join(root, "otro.txt"), "otro\n", "utf8");
  runGit(["add", "otro.txt"]);
  runGit(["commit", "-m", "feat: otro trabajo"]);
  runGit(["switch", "main"]);
  runGit(["merge", "--no-ff", "otro-trabajo", "-m", "merge: otro trabajo"]);
  const avance = JSON.parse(decideFix(avanzadoDir, noPrGh).stdout);
  assert.equal(avance.state, "fix-ready", JSON.stringify(avance));
  assert.equal(avance.action, "implement");

  // Fast-forward de la rama fix a main con PR mergeada: sí es lane-merged.
  const ffDir = path.join(root, "paralelo", "fix-ff");
  runGit(["worktree", "add", "-b", "fix/ff", ffDir]);
  await writeFile(path.join(ffDir, "ff.txt"), "ff\n", "utf8");
  runGit(["add", "ff.txt"], ffDir);
  runGit(["commit", "-m", "fix: ff"], ffDir);
  const ffTip = runGit(["rev-parse", "HEAD"], ffDir);
  runGit(["merge", "--ff-only", "fix/ff"]);
  const ffGh = await makeFixGh({
    prs: [
      {
        number: 31,
        state: "MERGED",
        headRefName: "fix/ff",
        headRefOid: ffTip,
        baseRefName: "main",
        mergedAt: "2026-12-16T12:00:00Z",
        mergeCommit: { oid: ffTip },
      },
    ],
  });
  const ff = JSON.parse(decideFix(ffDir, ffGh).stdout);
  assert.equal(ff.state, "lane-merged", JSON.stringify(ff));
  assert.equal(ff.action, "cleanup-lane");
  assert.equal(ff.command, "node scripts/worktree-deps.mjs close --fix ff");

  // Un APROBADO intermedio reinicia la racha de CAMBIOS NECESARIOS.
  const resetDir = path.join(root, "paralelo", "fix-reset");
  runGit(["worktree", "add", "-b", "fix/reset", resetDir]);
  const review = (verdict, round, cause = null) => {
    const trailers = [
      "Review-Veredicto: " + verdict,
      "Review-Modelo: prov/rev-normal",
      "Review-Ronda: " + round,
      "Review-Hallazgos: 1",
      ...(cause ? [`Review-Causa: ${cause}`] : []),
    ].join("\n");
    runGit(["commit", "--allow-empty", "-m", `chore: registra revisión\n\n${trailers}`], resetDir);
  };
  await writeFile(path.join(resetDir, "reset.txt"), "1\n", "utf8");
  runGit(["add", "."], resetDir);
  runGit(["commit", "-m", "fix: primera"], resetDir);
  review("CAMBIOS NECESARIOS · causa: test", 1, "test");
  const firstChanges = JSON.parse(decideFix(resetDir, noPrGh).stdout);
  assert.equal(firstChanges.state, "fix-ready");

  await writeFile(path.join(resetDir, "reset.txt"), "2\n", "utf8");
  runGit(["add", "."], resetDir);
  runGit(["commit", "-m", "fix: segunda"], resetDir);
  review("APROBADO · 0 C · 0 W · 0 S", 2);
  const approved = JSON.parse(decideFix(resetDir, noPrGh).stdout);
  assert.equal(approved.state, "block-complete");

  await writeFile(path.join(resetDir, "reset.txt"), "3\n", "utf8");
  runGit(["add", "."], resetDir);
  runGit(["commit", "-m", "fix: tercera"], resetDir);
  review("CAMBIOS NECESARIOS · causa: test", 1, "test");
  const afterApproved = JSON.parse(decideFix(resetDir, noPrGh).stdout);
  assert.equal(afterApproved.state, "fix-ready", JSON.stringify(afterApproved));
  assert.equal(afterApproved.action, "implement");
});
