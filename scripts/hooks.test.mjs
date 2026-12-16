import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateCommitMessage } from "./run-hook.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN_HOOK = path.join(HERE, "run-hook.mjs");
const INSTALL_HOOKS = path.join(HERE, "install-hooks.mjs");

const COMPLETE_BRIEF = `feat(x): añade algo

Brief-Cambio: x
Brief-Tareas: 1.1
Brief-Nivel: NORMAL
Brief-Modelo: prov/model
Brief-Aceptacion: el test pasa
`;

const COMPLETE_REVIEW = `chore: registra revisión

Review-Veredicto: APROBADO · 0 C · 0 W · 0 S
Review-Modelo: prov/model
Review-Ronda: 1
Review-Hallazgos: ninguno
`;

test("commit-msg acepta commits normales y merge commits", () => {
  assert.deepEqual(validateCommitMessage("docs: actualiza guía\n"), []);
  assert.deepEqual(validateCommitMessage("Merge branch 'main'\n"), []);
  assert.deepEqual(validateCommitMessage("fixup! algo\n"), []);
});

test("commit-msg exige los trailers Brief-* cuando hay alguno", () => {
  assert.deepEqual(validateCommitMessage(COMPLETE_BRIEF), []);
  const errors = validateCommitMessage("feat(x): algo\n\nBrief-Cambio: x\n");
  assert.ok(errors.some((error) => error.includes("Brief-Tareas")));
  assert.ok(errors.some((error) => error.includes("Brief-Aceptacion")));
});

test("commit-msg solo acepta trailers en el último párrafo", () => {
  const noBlank = validateCommitMessage("feat(x): algo\nBrief-Cambio: x\n");
  assert.ok(noBlank.some((error) => error.includes("fuera del último párrafo")));
  const middle = validateCommitMessage("feat(x): algo\n\nReview-Nota: x\n\nCuerpo final\n");
  assert.ok(middle.some((error) => error.includes("Review-Nota")));
  const withBody = `feat(x): algo\n\nCuerpo intermedio\n\n${COMPLETE_BRIEF.split("\n\n")[1]}`;
  assert.deepEqual(validateCommitMessage(withBody), []);
});

test("commit-msg exige los trailers Review-* y Review-Causa en CAMBIOS NECESARIOS", () => {
  assert.deepEqual(validateCommitMessage(COMPLETE_REVIEW), []);
  const missing = validateCommitMessage("chore: registra revisión\n\nReview-Veredicto: APROBADO\n");
  assert.ok(missing.some((error) => error.includes("Review-Hallazgos")));

  const changes = validateCommitMessage(`chore: registra revisión

Review-Veredicto: CAMBIOS NECESARIOS · causa: test
Review-Modelo: prov/model
Review-Ronda: 2
Review-Hallazgos: 1
`);
  assert.deepEqual(changes, ["Review-Veredicto CAMBIOS NECESARIOS exige Review-Causa"]);

  const withCause = validateCommitMessage(`${COMPLETE_REVIEW.replace("APROBADO · 0 C · 0 W · 0 S", "CAMBIOS NECESARIOS · causa: test")}Review-Causa: test\n`);
  assert.deepEqual(withCause, []);
});

test("run-hook commit-msg lee el fichero y devuelve código 1 si falta un trailer", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "osf-hook-msg-"));
  const file = path.join(dir, "msg.txt");
  try {
    await writeFile(file, "feat(x): algo\n\nBrief-Cambio: x\n", "utf8");
    const bad = spawnSync(process.execPath, [RUN_HOOK, "commit-msg", file], { encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Brief-Tareas/);

    await writeFile(file, COMPLETE_BRIEF, "utf8");
    const good = spawnSync(process.execPath, [RUN_HOOK, "commit-msg", file], { encoding: "utf8" });
    assert.equal(good.status, 0, good.stderr);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("install-hooks instala shims gestionados, respeta hooks ajenos y permite retirarlos", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "osf-hooks-"));
  try {
    assert.equal(spawnSync("git", ["init", "-b", "main"], { cwd: root }).status, 0);
    await mkdir(path.join(root, "scripts"), { recursive: true });
    await cp(INSTALL_HOOKS, path.join(root, "scripts", "install-hooks.mjs"));
    const run = (args = []) =>
      spawnSync(process.execPath, [path.join(root, "scripts", "install-hooks.mjs"), ...args], {
        cwd: root,
        encoding: "utf8",
      });

    const installed = run();
    assert.equal(installed.status, 0, installed.stderr);
    const preCommit = path.join(root, ".git", "hooks", "pre-commit");
    const commitMsg = path.join(root, ".git", "hooks", "commit-msg");
    assert.ok(existsSync(preCommit));
    assert.ok(existsSync(commitMsg));
    const shim = await readFile(preCommit, "utf8");
    assert.match(shim, /^#!\/bin\/sh/);
    assert.match(shim, /openspec-software-factory managed hook/);
    assert.match(shim, /run-hook\.mjs" pre-commit/);
    assert.match(shim, /scripts\/run-hook\.mjs" \]; then/);
    assert.match(shim, /exec "/);

    // Un hook ajeno no se sobrescribe sin --force.
    await writeFile(preCommit, "#!/bin/sh\necho ajeno\n", "utf8");
    const blocked = run();
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /hooks ajenos/);
    assert.equal(await readFile(preCommit, "utf8"), "#!/bin/sh\necho ajeno\n");

    const forced = run(["--force"]);
    assert.equal(forced.status, 0, forced.stderr);
    assert.match(await readFile(preCommit, "utf8"), /managed hook/);

    const removed = run(["--remove"]);
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(existsSync(preCommit), false);
    assert.equal(existsSync(commitMsg), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
