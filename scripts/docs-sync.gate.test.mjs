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
      "testLayers",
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
  assert.deepEqual(
    Object.keys(decision).sort(),
    [...previousDecisionKeys, "artifacts", "testLayers"].sort(),
  );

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
