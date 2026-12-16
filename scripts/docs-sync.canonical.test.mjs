import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readArtifactGate } from "./artifact-review.mjs";
import { HERE, SCRIPT, READER, CHANGE, copyEngineTo, LONG_RESULT, TASKS_MD, CANONICAL_HISTORY, DUPLICATED_HISTORY, makeProject, runSync, PLAN_TASKS, runPlan, normalizeEstado, ESTADO_MEMORY, makeEstadoProject, makeEstadoProjectSoloCura, makeEstadoProjectNuevo, makeEstadoProjectRevisado, makeEstadoProjectVacio, makeEstadoProjectBloque2, makeCommandLogProject, runRegistra, makeEstadoProjectCompleto, makeParallelLanesProject, makeFakeGh, makeFixGh, makeFixDocsRunner, makeFixWorktree, EXTERNAL_PLAN_TASKS, makeEstadoProjectExterna, makeEstadoProjectExternaMerged, makeEstadoProjectSoloExterna, makeCanonicalProject, normalizeRealPath, makeCanonicalProjectRemote, FINDINGS_HEADER, REVIEWS_HEADER, APPROVED_REVIEW, CHANGES_REVIEW, DELTA_APPROVED_REVIEW, DELTA_CHANGES_REVIEW, tasksForGate, tasksWithFindings, VALID_AHORA_FINDINGS, VALID_NON_BLOCKING_FINDINGS, ILLEGIBLE_FINDINGS, AHORA_FINDINGS, GATE_FINDINGS_HEADER, GATE_REVIEWS_HEADER, GATE_APPROVED, GATE_CHANGES, GATE_AHORA, GATE_PENDING, gateTasks, makeArtifactGateProject, runGateDocs, gateDelta, gateCompleteTasks, gateMalformedComplete, trailingSiguiente, readGateCommandLog } from "./docs-sync.test-helpers.mjs";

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
  await copyEngineTo(outside);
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
  await copyEngineTo(path.join(root, "tools"));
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

  // Un módulo interno sucio también invalida la consulta canónica.
  const runtimePath = path.join(root, "scripts", "docs-sync-runtime.mjs");
  const runtimeSource = await readFile(runtimePath, "utf8");
  await writeFile(runtimePath, `${runtimeSource}\n// suciedad en módulo\n`, "utf8");
  const dirtyModule = runDocs(laneDir, ["--estado", "--canonical-status"]);
  assert.equal(dirtyModule.status, 2, dirtyModule.stderr);
  assert.match(dirtyModule.stderr, /docs-sync-runtime\.mjs/);
  assert.equal(dirtyModule.stdout, "");
  runGit(["checkout", "--", "scripts/docs-sync-runtime.mjs"]);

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
  await copyEngineTo(path.join(externalDir, "scripts"));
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

test("H13 un módulo interno alterado no llega a evaluarse en la consulta canónica", async () => {
  const { root, laneDir } = await makeCanonicalProject();
  const engine = path.join(root, "scripts", "docs-sync.mjs");
  const modulePath = path.join(root, "scripts", "docs-sync-state.mjs");
  const sentinel = path.join(root, "modulo-interno-evaluado.txt");
  const original = await readFile(modulePath, "utf8");
  await writeFile(
    modulePath,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(sentinel)}, "x", "utf8");\n${original}`,
    "utf8",
  );
  const ghBin = await makeFixGh({ prs: [] });
  const run = spawnSync(
    process.execPath,
    [engine, "--estado", "--canonical-status", "--json"],
    {
      cwd: laneDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    },
  );
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /docs-sync-state\.mjs/);
  assert.equal(run.stdout, "");
  assert.equal(await readFile(sentinel, "utf8").catch(() => null), null);
});
