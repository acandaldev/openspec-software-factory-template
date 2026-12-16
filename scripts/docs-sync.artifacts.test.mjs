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
