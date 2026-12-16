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

test("check-range valida trailers en feat/fix y exige Brief-* fuera de openspec/", async () => {
  const base = await mkdtemp(path.join(tmpdir(), "osf-hook-range-"));
  try {
    const git = (cwd, args, input) => {
      const res = spawnSync(
        "git",
        ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
        { cwd, encoding: "utf8", input },
      );
      assert.equal(res.status, 0, `git ${args.join(" ")}: ${res.stderr}`);
      return res.stdout.trim();
    };
    const commit = (cwd, message, { empty = false } = {}) =>
      git(cwd, ["commit", ...(empty ? ["--allow-empty"] : []), "-F", "-"], message);
    const check = (cwd, range, branch) =>
      spawnSync(process.execPath, [RUN_HOOK, "check-range", range, "--branch", branch], {
        cwd,
        encoding: "utf8",
      });

    const makeRepo = async (name) => {
      const root = path.join(base, name);
      await mkdir(path.join(root, "src"), { recursive: true });
      await writeFile(path.join(root, "README.md"), "# Base\n", "utf8");
      git(root, ["init", "-b", "main"]);
      git(root, ["add", "."]);
      commit(root, "chore: base\n");
      return root;
    };

    // Rama feat con commit de código sin Brief-*: falla.
    const badRoot = await makeRepo("bad");
    git(badRoot, ["switch", "-c", "feat/x-1"]);
    await writeFile(path.join(badRoot, "src", "app.js"), "export const a = 1;\n", "utf8");
    git(badRoot, ["add", "."]);
    commit(badRoot, "feat: cambia sin trazabilidad\n");
    const bad = check(badRoot, "main..HEAD", "feat/x-1");
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Brief-\* completo/);

    // Con Brief-* completo + chore: registra revisión válido: pasa.
    const goodRoot = await makeRepo("good");
    git(goodRoot, ["switch", "-c", "feat/x-2"]);
    await writeFile(path.join(goodRoot, "src", "app.js"), "export const b = 2;\n", "utf8");
    git(goodRoot, ["add", "."]);
    commit(goodRoot, COMPLETE_BRIEF);
    commit(goodRoot, COMPLETE_REVIEW, { empty: true });
    const good = check(goodRoot, "main..HEAD", "feat/x-2");
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /2 commit\(s\) válidos/);

    // Rama docs/* sin Brief-*: pasa (solo valida trailers si existen).
    const docsRoot = await makeRepo("docs");
    git(docsRoot, ["switch", "-c", "docs/guia"]);
    await writeFile(path.join(docsRoot, "README.md"), "# Guía\n", "utf8");
    git(docsRoot, ["add", "."]);
    commit(docsRoot, "docs: actualiza guía\n");
    const docs = check(docsRoot, "main..HEAD", "docs/guia");
    assert.equal(docs.status, 0, docs.stderr);

    // docs(openspec): solo exime si no toca código fuera de openspec/.
    const openspecRoot = await makeRepo("openspec-subject");
    git(openspecRoot, ["switch", "-c", "feat/x-3"]);
    await mkdir(path.join(openspecRoot, "openspec", "changes", "x"), { recursive: true });
    await writeFile(path.join(openspecRoot, "openspec", "changes", "x", "tasks.md"), "# Tareas\n", "utf8");
    git(openspecRoot, ["add", "."]);
    commit(openspecRoot, "docs(openspec): aprueba x\n");
    const onlySpec = check(openspecRoot, "main..HEAD", "feat/x-3");
    assert.equal(onlySpec.status, 0, onlySpec.stderr);

    await writeFile(path.join(openspecRoot, "src", "app.js"), "export const c = 3;\n", "utf8");
    git(openspecRoot, ["add", "."]);
    commit(openspecRoot, "docs(openspec): toca código\n");
    const specAndCode = check(openspecRoot, "main..HEAD", "feat/x-3");
    assert.notEqual(specAndCode.status, 0);
    assert.match(specAndCode.stderr, /Brief-\* completo/);

    // Trailer fuera del último párrafo: falla aunque la rama no sea feat/fix.
    const malformedRoot = await makeRepo("malformed");
    git(malformedRoot, ["switch", "-c", "docs/mal"]);
    await writeFile(path.join(malformedRoot, "README.md"), "# Mal\n", "utf8");
    git(malformedRoot, ["add", "."]);
    commit(malformedRoot, "docs: mal\nBrief-Cambio: x\n");
    const malformed = check(malformedRoot, "main..HEAD", "docs/mal");
    assert.notEqual(malformed.status, 0);
    assert.match(malformed.stderr, /fuera del último párrafo/);
  } finally {
    await rm(base, { recursive: true, force: true });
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
