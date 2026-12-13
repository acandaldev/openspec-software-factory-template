import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, cp, mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Copia solo lo que el bootstrap necesita. Así el test no depende de que el
// repositorio tenga un harness.config.json generado.
const COPY = [
  "AGENTS.md",
  "MEMORY.md",
  "bootstrap.mjs",
  ".opencode",
  "scripts",
  "docs",
  "data",
];

const BASE_FLAGS = [
  "--yes",
  "--name",
  "Acme Notes",
  "--description",
  "Notas internas del equipo",
  "--stack",
  "stack de ejemplo",
  "--source-dirs",
  "source/",
  "--build",
  "build-command",
  "--test",
  "test-command",
  "--format",
  "format-command",
  "--implement-hard",
  "provider/model-hard#high",
  "--implement-normal",
  "provider/model-normal",
  "--implement-fast",
  "provider/model-fast",
  "--review-hard",
  "provider/model-review-hard#high",
  "--review-normal",
  "provider/model-review-normal",
  "--review-fast",
  "provider/model-review-fast",
  "--review-copy-dir",
  ".review",
  "--main-branch",
  "main",
];

const FLAGS = [...BASE_FLAGS, "--skip-model-check"];

async function makeProject() {
  const dir = await mkdtemp(path.join(tmpdir(), "osf-bootstrap-"));
  for (const entry of COPY) {
    await cp(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
  }
  return dir;
}

async function makeFakeOpenCodeBin(dir, models) {
  const scriptJs = path.join(dir, "fake-opencode.mjs");
  await writeFile(
    scriptJs,
    `#!/usr/bin/env node\nif (process.argv[2] === "models") {\n  process.stdout.write(${JSON.stringify(`${models.join("\n")}\n`)});\n  process.exit(0);\n}\nprocess.exit(1);\n`,
    "utf8",
  );
  if (process.platform === "win32") {
    const cmdFile = path.join(dir, "fake-opencode.cmd");
    await writeFile(cmdFile, `@echo off\r\n"${process.execPath}" "${scriptJs}" %*\r\n`, "utf8");
    return cmdFile;
  }
  await chmod(scriptJs, 0o755);
  return scriptJs;
}

function runBootstrap(dir, args = FLAGS, envExtra = {}) {
  return spawnSync(process.execPath, ["bootstrap.mjs", ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
  });
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

test("bootstrap sustituye placeholders, escribe configuración y valida", async () => {
  const dir = await makeProject();
  try {
    const result = runBootstrap(dir);
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const config = JSON.parse(await readFile(path.join(dir, "harness.config.json"), "utf8"));
    assert.equal(config.project.slug, "acme-notes");
    assert.equal(config.project.displayName, "Acme Notes");
    assert.equal(config.stack.buildCommand, "build-command");
    assert.equal(config.models.implementHard, "provider/model-hard#high");
    assert.equal(config.reviewCopyDir, ".review");
    assert.equal(config.docs.mainBranch, "main");

    const agents = await readFile(path.join(dir, "AGENTS.md"), "utf8");
    assert.ok(!agents.includes("{{"), "AGENTS.md conserva placeholders");
    assert.ok(agents.includes("Acme Notes"));
    assert.ok(agents.includes("provider/model-hard#high"));
    assert.ok(agents.includes("provider/model-review-normal"));

    const agentsDir = path.join(dir, ".opencode/agents");
    for (const file of await readdir(agentsDir)) {
      const text = await readFile(path.join(agentsDir, file), "utf8");
      assert.ok(!text.includes("{{"), `${file} conserva placeholders`);
    }

    const reviewer = await readFile(path.join(agentsDir, "reviewer.md"), "utf8");
    assert.ok(reviewer.includes(".review"));

    const revisar = await readFile(path.join(dir, ".opencode/commands/revisar.md"), "utf8");
    assert.ok(!revisar.includes("{{"), "revisar.md conserva placeholders");
    assert.ok(revisar.includes("AGENTS.md"), "revisar.md delega la matriz en AGENTS.md");

    const coordinar = await readFile(path.join(dir, ".opencode/commands/coordinar.md"), "utf8");
    assert.ok(!coordinar.includes("{{"), "coordinar.md conserva placeholders");
    assert.ok(coordinar.includes("`main`"), "coordinar.md resuelve {{mainBranch}}");

    assert.ok(await exists(path.join(dir, "docs/index.md")));
    assert.ok(await exists(path.join(dir, "openspec/changes")));
    assert.ok(await exists(path.join(dir, "openspec/specs")));

    const harness = await readFile(path.join(dir, "docs/harness.md"), "utf8");
    assert.match(harness, /## 2\. Registro de refinamientos/);
    assert.match(harness, /\| Fecha \| Origen \| Hueco \| Decisión \| Dónde \| Commit \|/);
    assert.match(harness, /## 3\. Métricas/);
    assert.ok(!harness.includes("AvailabilityResponse"), "bootstrap no debe heredar incidentes del proyecto de origen");
    assert.ok(!harness.includes("| 24-nov |"), "bootstrap debe iniciar la tabla §2 limpia");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function assertSchema(example, generated, at = "harness.config") {
  if (typeof example === "string" && /^\{\{[^}]+\}\}$/.test(example)) return;

  if (Array.isArray(example)) {
    assert.ok(Array.isArray(generated), `${at}: se esperaba un array`);
    assert.equal(generated.length, example.length, `${at}: longitud`);
    example.forEach((value, index) => assertSchema(value, generated[index], `${at}[${index}]`));
    return;
  }

  if (example && typeof example === "object") {
    assert.ok(
      generated && typeof generated === "object" && !Array.isArray(generated),
      `${at}: se esperaba un objeto`,
    );
    assert.deepEqual(Object.keys(example).sort(), Object.keys(generated).sort(), `${at}: claves`);
    for (const key of Object.keys(example)) {
      assertSchema(example[key], generated[key], `${at}.${key}`);
    }
    return;
  }

  assert.deepEqual(generated, example, `${at}: valor por defecto`);
}

test("harness.config.example.json mantiene el esquema del bootstrap", async () => {
  const dir = await makeProject();
  try {
    const result = runBootstrap(dir);
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const generated = JSON.parse(await readFile(path.join(dir, "harness.config.json"), "utf8"));
    const example = JSON.parse(
      await readFile(path.join(ROOT, "harness.config.example.json"), "utf8"),
    );
    assertSchema(example, generated);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("bootstrap rechaza sobrescribir harness.config.json sin --force", async () => {
  const dir = await makeProject();
  try {
    const first = runBootstrap(dir);
    assert.equal(first.status, 0, first.stderr || first.stdout);

    const second = runBootstrap(dir);
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /ya existe/);

    const forced = runBootstrap(dir, [...FLAGS, "--force"]);
    assert.equal(forced.status, 0, forced.stderr || forced.stdout);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("bootstrap con --yes falla si faltan valores obligatorios", async () => {
  const dir = await makeProject();
  try {
    const result = runBootstrap(dir, ["--yes", "--name", "Acme Notes"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Faltan valores/);
    assert.match(result.stderr, /Stack del proyecto/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("bootstrap valida los seis modelos (con y sin #variante) contra opencode models", async () => {
  const dir = await makeProject();
  try {
    const fakeBin = await makeFakeOpenCodeBin(dir, [
      "github-copilot/claude-sonnet-5.5",
      "github-copilot/claude-haiku-5.5",
      "github-copilot/gpt-5.3-codex",
    ]);
    const args = [
      "--yes",
      "--name",
      "Acme Notes",
      "--stack",
      "Node + TS",
      "--source-dirs",
      "src/",
      "--build",
      "npm run build",
      "--test",
      "npm test",
      "--format",
      "npm run format",
      "--implement-hard",
      "github-copilot/claude-sonnet-5.5#high",
      "--implement-normal",
      "github-copilot/gpt-5.3-codex",
      "--implement-fast",
      "github-copilot/claude-haiku-5.5",
      "--review-hard",
      "github-copilot/claude-sonnet-5.5#high",
      "--review-normal",
      "github-copilot/claude-haiku-5.5",
      "--review-fast",
      "github-copilot/claude-haiku-5.5",
    ];
    const ok = runBootstrap(dir, args, { OPENCODE_BIN: fakeBin });
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);

    const badArgs = [...args.slice(0, -1), "github-copilot/modelo-inexistente", "--force"];
    const bad = runBootstrap(dir, badArgs, { OPENCODE_BIN: fakeBin });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /no figura en 'opencode models'/);
    assert.match(bad.stderr, /\/connect/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("bootstrap rechaza IDs de modelo sin proveedor o con espacios incluso con --skip-model-check", async () => {
  const dir = await makeProject();
  try {
    const badNoSlash = [
      ...BASE_FLAGS.filter((x) => x !== "provider/model-fast"),
    ];
    const idx = badNoSlash.indexOf("--implement-fast");
    badNoSlash.splice(idx + 1, 0, "solo-modelo");
    badNoSlash.push("--skip-model-check");

    const r1 = runBootstrap(dir, badNoSlash);
    assert.notEqual(r1.status, 0);
    assert.match(r1.stderr, /Formato de modelo inválido/);

    const badSpace = [...FLAGS];
    badSpace[badSpace.indexOf("provider/model-hard#high")] = "provider/model-hard #high";
    const r2 = runBootstrap(dir, badSpace);
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /sin espacios/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------------------
// P01: proyecto generado con rama principal configurable. El bootstrap produce
// su propia configuración y su motor real; un worktree con un motor anterior
// consulta /estado canónico y conserva el foco sin ejecutar la copia local.

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr || result.stdout}`);
  return result.stdout;
}

function gitStatus(cwd) {
  return spawnSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).stdout;
}

async function snapshot(files) {
  return Promise.all(files.map((file) => readFile(file, "utf8").catch(() => null)));
}

function runEstado(enginePath, cwd, extraEnv = {}) {
  return spawnSync(process.execPath, [enginePath, "--estado", "--canonical-status", "--json"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
}

test("worktree canónico con trunk consulta el motor principal y conserva el foco", async () => {
  const dir = await makeProject();
  const worktreeParent = await mkdtemp(path.join(tmpdir(), "osf-worktree-"));
  const worktree = path.join(worktreeParent, "wt");
  const trunkFlags = [...FLAGS];
  trunkFlags[trunkFlags.indexOf("--main-branch") + 1] = "trunk";
  try {
    const bootstrap = runBootstrap(dir, trunkFlags);
    assert.equal(bootstrap.status, 0, bootstrap.stderr || bootstrap.stdout);

    const config = JSON.parse(await readFile(path.join(dir, "harness.config.json"), "utf8"));
    assert.equal(config.docs.mainBranch, "trunk", "el bootstrap debe usar la rama configurada");
    for (const rel of ["AGENTS.md", ".opencode/commands/estado.md", ".opencode/commands/coordinar.md"]) {
      const text = await readFile(path.join(dir, rel), "utf8");
      assert.ok(!text.includes("{{"), `${rel} conserva placeholders sin sustituir`);
    }

    // Git real: la principal nace en `trunk` y contiene un cambio OpenSpec para
    // que el worktree en `feat/demo-1` resuelva un carril con foco propio.
    git(["init", "-b", "trunk"], dir);
    git(["config", "user.name", "Test"], dir);
    git(["config", "user.email", "test@example.com"], dir);
    const changeDir = path.join(dir, "openspec/changes/demo");
    await mkdir(changeDir, { recursive: true });
    await writeFile(
      path.join(changeDir, "tasks.md"),
      "# Demo\n\n## 1. Bloque de prueba\n\n> Entrega: demo · Dominios: harness\n\n- [ ] 1.1 Tarea pendiente `(test: none)` `(dep: none)`\n",
      "utf8",
    );
    git(["add", "-A"], dir);
    git(["commit", "-m", "base"], dir);

    git(["worktree", "add", "-b", "feat/demo-1", worktree, "trunk"], dir);

    // Motor claramente anterior en el worktree, commiteado para dejarlo limpio.
    await writeFile(
      path.join(worktree, "scripts/docs-sync.mjs"),
      'console.log("OLD_ENGINE_SENTINEL");\nprocess.exit(0);\n',
      "utf8",
    );
    git(["add", "scripts/docs-sync.mjs"], worktree);
    git(["commit", "-m", "motor anterior"], worktree);

    assert.equal(gitStatus(dir), "", "el árbol principal debe estar limpio antes");
    assert.equal(gitStatus(worktree), "", "el worktree debe estar limpio antes");

    // El motor del árbol principal es el real generado; el del worktree, el
    // centinela anterior. La invocación canónica debe usar el primero.
    const enginePath = path.join(dir, "scripts/docs-sync.mjs");
    const tracked = [
      path.join(dir, "docs/index.md"),
      path.join(dir, "MEMORY.md"),
      path.join(changeDir, "tasks.md"),
      path.join(worktree, "docs/index.md"),
      path.join(worktree, "MEMORY.md"),
      path.join(worktree, "openspec/changes/demo/tasks.md"),
    ];
    const before = await snapshot(tracked);

    // Desde un subdirectorio del worktree, sin `cd`, con `cwd` explícito.
    const runDir = path.join(worktree, "docs");
    const noGh = path.join(dir, "sin-gh-binario");
    const run = runEstado(enginePath, runDir, { OPENSPEC_GH_BIN: noGh });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.ok(!run.stdout.includes("OLD_ENGINE_SENTINEL"), "se ejecutó el motor del worktree");
    assert.ok(!run.stderr.includes("OLD_ENGINE_SENTINEL"), "se ejecutó el motor del worktree");

    const state = JSON.parse(run.stdout);
    assert.equal(state.engine.mode, "canonical");
    assert.equal(await realpath(state.engine.root), await realpath(dir));
    assert.equal(state.scope, "self", "el foco no puede ser la vista global de la principal");
    assert.equal(state.current.kind, "lane");
    assert.equal(state.current.change, "demo");
    assert.equal(state.current.block, 1);
    assert.equal(state.current.branch, "feat/demo-1");
    assert.equal(await realpath(state.current.worktree), await realpath(worktree));

    // La rama configurada (trunk) se usa en la entrada canónica: si el generado
    // ignorase `docs.mainBranch`, `--canonical-status` rechazaría la principal.
    assert.equal(git(["symbolic-ref", "--short", "HEAD"], dir).trim(), "trunk");

    // Pasada humana: mismo motor, misma identidad, sin centinela.
    const human = spawnSync(process.execPath, [enginePath, "--estado", "--canonical-status"], {
      cwd: runDir,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: noGh },
    });
    assert.equal(human.status, 0, human.stderr || human.stdout);
    assert.ok(human.stdout.includes("feat/demo-1"), "la vista humana debe conservar el foco");
    assert.ok(!human.stdout.includes("OLD_ENGINE_SENTINEL"), "se ejecutó el motor del worktree");

    // Consulta de solo lectura: sin cambios ni ficheros escritos.
    assert.equal(gitStatus(dir), "", "el árbol principal no debe cambiar");
    assert.equal(gitStatus(worktree), "", "el worktree no debe cambiar");
    assert.deepEqual(await snapshot(tracked), before, "--estado no debe escribir docs ni memoria");
    assert.equal(await exists(path.join(dir, ".git", "FETCH_HEAD")), false, "no debe hacer fetch");
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: dir });
    await rm(worktreeParent, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------------------
// H10: proyecto generado desde el Template con principal distinta de `main`.
// El motor, la configuración y el lector viajan en la copia del proyecto: la
// misma traza bloqueante (`APROBADO` + hallazgo «Ahora») detiene la consulta y
// la apertura de carril, y una re-revisión aprobada la desbloquea sin depender
// de rutas ni nombres del Proyecto.

function h10Tasks({ blocked }) {
  const findings = blocked
    ? "| H1 | artefactos | 1 | Ahora |"
    : "| H1 | artefactos | 1 | corregido (revisión aprobada) |";
  const reviews = ["| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-12 12:00 |"];
  if (!blocked) {
    reviews.push("| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-13 09:00 |");
  }
  return [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "> Entrega: demo · Dominios: harness",
    "",
    "- [ ] 1.1 Pendiente",
    "",
    "## Hallazgos",
    "",
    "| ID | Alcance | Ronda | Disposición |",
    "|---|---|---|---|",
    findings,
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    ...reviews,
    "",
  ].join("\n");
}

test("H10: proyecto generado con trunk bloquea consulta y apertura hasta la re-revisión", async () => {
  const dir = await makeProject();
  const trunkFlags = [...FLAGS];
  trunkFlags[trunkFlags.indexOf("--main-branch") + 1] = "trunk";
  try {
    const bootstrap = runBootstrap(dir, trunkFlags);
    assert.equal(bootstrap.status, 0, bootstrap.stderr || bootstrap.stdout);

    const config = JSON.parse(await readFile(path.join(dir, "harness.config.json"), "utf8"));
    assert.equal(config.docs.mainBranch, "trunk", "el bootstrap debe fijar docs.mainBranch en trunk");
    for (const rel of ["scripts/docs-sync.mjs", "scripts/worktree-deps.mjs", "scripts/artifact-review.mjs"]) {
      assert.ok(await exists(path.join(dir, rel)), `la copia generada debe incluir ${rel}`);
    }

    git(["init", "-b", "trunk"], dir);
    git(["config", "user.name", "Test"], dir);
    git(["config", "user.email", "test@example.com"], dir);

    const changeDir = path.join(dir, "openspec/changes/demo");
    await mkdir(changeDir, { recursive: true });
    const tasksPath = path.join(changeDir, "tasks.md");
    await writeFile(tasksPath, h10Tasks({ blocked: true }), "utf8");
    git(["add", "-A"], dir);
    git(["commit", "-m", "traza bloqueante"], dir);

    const engine = path.join(dir, "scripts/docs-sync.mjs");
    const worktreeDeps = path.join(dir, "scripts/worktree-deps.mjs");
    const estadoArgs = ["--estado", "--lane", "demo", "--canonical-status", "--json"];

    // Consulta: el motor canónico del proyecto generado evalúa la puerta con su
    // propio lector, respeta `trunk` y se detiene explicando los hallazgos.
    const blocked = spawnSync(process.execPath, [engine, ...estadoArgs], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(blocked.status, 0, blocked.stderr || blocked.stdout);
    const blockedState = JSON.parse(blocked.stdout);
    assert.equal(blockedState.engine.mode, "canonical", "la consulta debe validar la entrada canónica");
    assert.equal(await realpath(blockedState.engine.root), await realpath(dir));
    assert.equal(blockedState.scope, "lane");
    assert.equal(blockedState.command, "—");
    const blockedRow = blockedState.rows.find((row) => row.change === "demo");
    assert.ok(blockedRow, "la consulta debe incluir el cambio bloqueado");
    assert.equal(blockedRow.estado, "bloqueado");
    assert.equal(blockedRow.artifacts.state, "blocked");
    assert.deepEqual(blockedRow.artifacts.blockIds, ["H1"]);
    assert.match(blockedRow.motivo, /hallazgos de artefactos «Ahora» pendientes de corrección \(H1\)/);

    // Apertura: rechazo local antes de crear rama o worktree, sin depender de main.
    assert.equal(git(["symbolic-ref", "--short", "HEAD"], dir).trim(), "trunk");
    const rejected = spawnSync(
      process.execPath,
      [worktreeDeps, "open", "demo", "1", "--root", dir, "--no-fetch", "--no-codegraph"],
      { cwd: dir, encoding: "utf8" },
    );
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /hallazgos «Ahora» pendientes de corrección \(H1\)/);
    assert.doesNotMatch(rejected.stdout, /OPEN/);
    assert.equal(await exists(path.join(dir, "paralelo", "demo-1")), false);
    assert.equal(git(["branch", "--list", "feat/demo-1"], dir).trim(), "");

    // Corrección revisada: se conserva la fila previa y se añade una nueva
    // re-revisión `APROBADO`; el hallazgo pasa a `corregido (revisión aprobada)`.
    await writeFile(tasksPath, h10Tasks({ blocked: false }), "utf8");
    git(["add", "-A"], dir);
    git(["commit", "-m", "re-revisión aprobada"], dir);
    const preserved = await readFile(tasksPath, "utf8");
    assert.match(preserved, /\| artefactos \| APROBADO \| Test\/Modelo \| ~1k tok \| 2026-12-12 12:00 \|/);
    assert.equal((preserved.match(/^\| artefactos \| APROBADO /gm) ?? []).length, 2);

    const unlocked = spawnSync(process.execPath, [engine, ...estadoArgs], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(unlocked.status, 0, unlocked.stderr || unlocked.stdout);
    const unlockedState = JSON.parse(unlocked.stdout);
    const unlockedRow = unlockedState.rows.find((row) => row.change === "demo");
    assert.ok(unlockedRow);
    assert.notEqual(unlockedRow.estado, "bloqueado", "la corrección aprobada debe desbloquear la consulta");
    assert.notEqual(unlockedState.command, "—", "la consulta debe proponer la siguiente acción");
    assert.equal(unlockedRow.artifacts.state, "clear");

    const opened = spawnSync(
      process.execPath,
      [worktreeDeps, "open", "demo", "1", "--root", dir, "--no-fetch", "--no-codegraph"],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(opened.status, 0, opened.stderr || opened.stdout);
    assert.match(opened.stdout, /OPEN feat\/demo-1/);
    assert.equal(await exists(path.join(dir, "paralelo", "demo-1")), true);
    const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", "trunk", "feat/demo-1"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(ancestor.status, 0, "el carril debe nacer de la rama configurada trunk");
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", path.join(dir, "paralelo", "demo-1")], {
      cwd: dir,
    });
    await rm(dir, { recursive: true, force: true });
  }
});
