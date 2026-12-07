import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "worktree-deps.mjs");
const DOCS_SYNC = path.join(HERE, "docs-sync.mjs");

function runScript(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
  });
}

// Identidad fija: los runners de CI no tienen user.name/user.email y \git merge
// --no-ff\ (que crea un commit) fallaría con código 128.
const GIT_IDENTITY = ["-c", "user.email=test@example.test", "-c", "user.name=Test"];

function git(cwd, args) {
  return spawnSync("git", [...GIT_IDENTITY, ...args], { cwd, encoding: "utf8" });
}

function commit(cwd, message) {
  return git(cwd, [
    "-c",
    "user.email=test@example.test",
    "-c",
    "user.name=Test",
    "commit",
    "-m",
    message,
  ]);
}

async function setupLaneFixture(t, { sharedDirs = [], tasks } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "worktree-deps-lane-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const root = path.join(base, "root");
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes", "demo"), { recursive: true });
  await cp(DOCS_SYNC, path.join(root, "scripts", "docs-sync.mjs"));
  await writeFile(
    path.join(root, "harness.config.json"),
    JSON.stringify(
      {
        worktree: { sharedDirs },
        docs: { mainBranch: "main", changesDir: "openspec/changes" },
      },
      null,
      2,
    ) + "\n",
  );
  await writeFile(
    path.join(root, "openspec", "changes", "demo", "tasks.md"),
    tasks ??
      [
        "# Tareas",
        "",
        "## 1. A",
        "",
        "- [ ] 1.1 Pendiente",
        "",
        "## Revisiones",
        "",
        "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
        "|---|---|---|---|---|",
        "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-02 12:00 |",
        "",
      ].join("\n"),
  );
  await writeFile(path.join(root, "MEMORY.md"), "# Memoria\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(path.join(root, ".gitignore"), "paralelo/\n", "utf8");

  assert.equal(git(root, ["init", "-b", "main"]).status, 0);
  assert.equal(git(root, ["add", "-A"]).status, 0);
  const initial = commit(root, "init");
  assert.equal(initial.status, 0, initial.stderr);

  return { root, lane: path.join(root, "paralelo", "demo-1") };
}

async function setupFixture(t, { rootLock = '{\n  "lock": 1\n}\n', wtLock = '{\r\n  "lock": 1\r\n}\r\n' } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "worktree-deps-test-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const root = path.join(base, "root");
  const wt = path.join(base, "wt");

  await mkdir(path.join(root, "app", "node_modules", "pkg"), { recursive: true });
  await writeFile(
    path.join(root, "app", "node_modules", "pkg", "index.js"),
    "export default 42;\n",
  );
  await writeFile(
    path.join(root, "harness.config.json"),
    JSON.stringify({
      worktree: {
        sharedDirs: [
          {
            dir: "app/node_modules",
            lockfile: "app/package-lock.json",
          },
        ],
      },
    }),
  );
  if (rootLock !== null) {
    await writeFile(path.join(root, "app", "package-lock.json"), rootLock);
  }

  await mkdir(path.join(wt, "app"), { recursive: true });
  if (wtLock !== null) {
    await writeFile(path.join(wt, "app", "package-lock.json"), wtLock);
  }

  return { root, wt };
}

test("link enlaza con lockfile equivalente (CRLF vs LF), es idempotente y unlink preserva el origen", async (t) => {
  const { root, wt } = await setupFixture(t);
  const wtNodeModules = path.join(wt, "app", "node_modules");
  const rootMarker = path.join(root, "app", "node_modules", "pkg", "index.js");

  const first = runScript(["link", wt, "--root", root]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /LINK app\/node_modules/);
  assert.equal(fs.lstatSync(wtNodeModules).isSymbolicLink(), true);
  assert.equal(
    fs.existsSync(path.join(wtNodeModules, "pkg", "index.js")),
    true,
  );

  const second = runScript(["link", wt, "--root", root]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /OK app\/node_modules \(ya enlazado\)/);

  const unlinked = runScript(["unlink", wt, "--root", root]);
  assert.equal(unlinked.status, 0, unlinked.stderr);
  assert.match(unlinked.stdout, /UNLINK app\/node_modules/);
  assert.equal(fs.existsSync(wtNodeModules), false);
  assert.equal(fs.existsSync(rootMarker), true);
});

test("link omite el enlace cuando el lockfile del worktree difiere del árbol principal", async (t) => {
  const { root, wt } = await setupFixture(t, {
    rootLock: '{"lock":1}\n',
    wtLock: '{"lock":2}\n',
  });

  const res = runScript(["link", wt, "--root", root]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /SKIP app\/node_modules .*difiere/);
  assert.equal(fs.existsSync(path.join(wt, "app", "node_modules")), false);
});

test("link y unlink respetan un directorio real preexistente en el worktree", async (t) => {
  const { root, wt } = await setupFixture(t);
  const localPkg = path.join(wt, "app", "node_modules", "local-only", "a.js");
  await mkdir(path.dirname(localPkg), { recursive: true });
  await writeFile(localPkg, "1;\n");

  const linked = runScript(["link", wt, "--root", root]);
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /SKIP app\/node_modules \(ya existe directorio propio/);
  assert.equal(fs.existsSync(localPkg), true);

  const unlinked = runScript(["unlink", wt, "--root", root]);
  assert.equal(unlinked.status, 0, unlinked.stderr);
  assert.match(unlinked.stdout, /KEEP app\/node_modules/);
  assert.equal(fs.existsSync(localPkg), true);
});

test("rechaza usar el árbol principal como ruta de worktree", async (t) => {
  const { root } = await setupFixture(t);
  const res = runScript(["link", root, "--root", root]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /no puede ser el árbol principal/);
});

test("open crea el carril y close lo retira tras merge", async (t) => {
  const { root, lane } = await setupLaneFixture(t);

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.match(opened.stdout, /OPEN feat\/demo-1/);
  assert.equal(fs.existsSync(lane), true);

  await writeFile(path.join(lane, "work.txt"), "x\n", "utf8");
  assert.equal(git(lane, ["add", "work.txt"]).status, 0);
  assert.equal(commit(lane, "work").status, 0);
  const merged = git(root, ["merge", "--no-ff", "feat/demo-1", "-m", "merge"]);
  assert.equal(merged.status, 0, merged.stderr);

  const closed = runScript(["close", "demo", "1", "--root", root, "--no-fetch"]);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /CLOSE feat\/demo-1/);
  assert.equal(fs.existsSync(lane), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
});

test("close rechaza una rama sin mergear", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  assert.equal(
    runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]).status,
    0,
  );
  await writeFile(path.join(lane, "work.txt"), "x\n", "utf8");
  assert.equal(git(lane, ["add", "work.txt"]).status, 0);
  assert.equal(commit(lane, "work").status, 0);

  const closed = runScript(["close", "demo", "1", "--root", root, "--no-fetch"]);
  assert.notEqual(closed.status, 0);
  assert.match(closed.stderr, /no es ancestro/);
  assert.equal(fs.existsSync(lane), true);
});

test("close rechaza un worktree sucio", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  assert.equal(
    runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]).status,
    0,
  );
  await writeFile(path.join(lane, "sin-commit.txt"), "x\n", "utf8");

  const closed = runScript(["close", "demo", "1", "--root", root, "--no-fetch"]);
  assert.notEqual(closed.status, 0);
  assert.match(closed.stderr, /cambios sin commitear/);
  assert.equal(fs.existsSync(lane), true);
});

test("open hace rollback si falla el enlace estricto", async (t) => {
  const { root, lane } = await setupLaneFixture(t, {
    sharedDirs: [{ dir: "app/node_modules", lockfile: "app/package-lock.json" }],
  });

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(opened.status, 0);
  assert.match(opened.stderr, /Apertura abortada/);
  assert.equal(fs.existsSync(lane), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
});

test("close borra la rama aunque la sesión esté en otra rama", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  assert.equal(
    runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]).status,
    0,
  );
  await writeFile(path.join(lane, "work.txt"), "x\n", "utf8");
  assert.equal(git(lane, ["add", "work.txt"]).status, 0);
  assert.equal(commit(lane, "work").status, 0);
  assert.equal(git(root, ["merge", "--no-ff", "feat/demo-1", "-m", "merge"]).status, 0);
  assert.equal(git(root, ["switch", "-c", "otra"]).status, 0);

  const closed = runScript(["close", "demo", "1", "--root", root, "--no-fetch"]);
  assert.equal(closed.status, 0, closed.stderr);
  assert.equal(fs.existsSync(lane), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
});

test("open rechaza una rama que ya existe en origin", async (t) => {
  const { root } = await setupLaneFixture(t);
  const bare = path.join(path.dirname(root), "origin.git");
  assert.equal(git(path.dirname(root), ["init", "--bare", bare]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", bare]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);
  assert.equal(git(root, ["push", "origin", "main:feat/demo-1"]).status, 0);

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(opened.status, 0);
  assert.match(opened.stderr, /ya existe en origin/);
});

test("open cierra automáticamente el carril anterior mergeado y limpio al abrir el siguiente bloque", async (t) => {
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
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-02 12:00 |",
    "",
  ].join("\n");
  const { root } = await setupLaneFixture(t, { tasks });
  const previousLane = path.join(root, "paralelo", "demo-1");
  const nextLane = path.join(root, "paralelo", "demo-2");
  assert.equal(git(root, ["branch", "feat/demo-1"]).status, 0);
  assert.equal(git(root, ["worktree", "add", previousLane, "feat/demo-1"]).status, 0);

  const opened = runScript(["open", "demo", "2", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.match(opened.stdout, /CLOSE feat\/demo-1/);
  assert.match(opened.stdout, /OPEN feat\/demo-2/);
  assert.equal(fs.existsSync(previousLane), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
  assert.equal(fs.existsSync(nextLane), true);
});

// Windows mantiene el handle del directorio de trabajo de un proceso vivo: un
// watcher rezagado (o el daemon de CodeGraph, que deja `.codegraph`) impide
// borrar la carpeta del carril ya mergeado. El flujo debe avisar y abrir el
// siguiente carril; en Linux el escenario no aplica (rmdir funciona con procesos
// vivos) y el test se omite.
test(
  "open continúa si la carpeta huérfana del carril mergeado solo tiene .codegraph bloqueado",
  { skip: process.platform !== "win32" },
  async (t) => {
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
      "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-02 12:00 |",
      "",
    ].join("\n");
    const { root } = await setupLaneFixture(t, { tasks });
    const previousLane = path.join(root, "paralelo", "demo-1");
    const nextLane = path.join(root, "paralelo", "demo-2");
    assert.equal(git(root, ["branch", "feat/demo-1"]).status, 0);
    await mkdir(path.join(previousLane, ".codegraph"), { recursive: true });
    await writeFile(path.join(previousLane, ".codegraph", "daemon.pid"), "999999\n", "utf8");

    const holder = spawn(
      process.execPath,
      ["-e", "process.stdout.write('ready');setTimeout(() => {}, 60000)"],
      { cwd: previousLane, stdio: ["ignore", "pipe", "ignore"] },
    );
    const stopHolder = () =>
      new Promise((resolve) => {
        if (holder.exitCode !== null || holder.signalCode !== null) return resolve();
        holder.once("exit", resolve);
        holder.kill();
      });
    t.after(() => {
      if (holder.exitCode === null && holder.signalCode === null) holder.kill();
    });
    try {
      await new Promise((resolve, reject) => {
        holder.stdout.once("data", resolve);
        holder.once("error", reject);
      });

      const opened = runScript(["open", "demo", "2", "--root", root, "--no-fetch", "--no-codegraph"]);
      assert.equal(opened.status, 0, opened.stderr);
      assert.match(opened.stdout, /WARN no se pudo borrar/);
      assert.match(opened.stdout, /OPEN feat\/demo-2/);
      assert.equal(fs.existsSync(nextLane), true);
    } finally {
      await stopHolder();
    }
  },
);

test("open rechaza abrir el bloque siguiente si el carril anterior mergeado está sucio", async (t) => {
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
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-02 12:00 |",
    "",
  ].join("\n");
  const { root } = await setupLaneFixture(t, { tasks });
  const previousLane = path.join(root, "paralelo", "demo-1");
  const nextLane = path.join(root, "paralelo", "demo-2");
  assert.equal(git(root, ["branch", "feat/demo-1"]).status, 0);
  assert.equal(git(root, ["worktree", "add", previousLane, "feat/demo-1"]).status, 0);
  await writeFile(path.join(previousLane, "sucio.txt"), "x\n", "utf8");

  const opened = runScript(["open", "demo", "2", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(opened.status, 0);
  assert.match(opened.stderr, /cambios sin commitear/);
  assert.equal(fs.existsSync(previousLane), true);
  assert.equal(fs.existsSync(nextLane), false);
});

test("open sincroniza main con ff-only cuando está detrás de origin antes de abrir el bloque", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  const baseDir = path.dirname(root);
  const bare = path.join(baseDir, "origin-ff.git");
  const peer = path.join(baseDir, "peer");
  assert.equal(git(baseDir, ["init", "--bare", "-b", "main", bare]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", bare]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);

  assert.equal(git(baseDir, ["clone", bare, peer]).status, 0);
  await writeFile(path.join(peer, "remoto.txt"), "ok\n", "utf8");
  assert.equal(git(peer, ["add", "remoto.txt"]).status, 0);
  assert.equal(commit(peer, "remoto").status, 0);
  assert.equal(git(peer, ["push", "origin", "HEAD:main"]).status, 0);

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.match(opened.stdout, /PULL main \(ff-only\)/);
  assert.match(opened.stdout, /OPEN feat\/demo-1/);
  assert.equal(fs.existsSync(path.join(lane, "remoto.txt")), true);
});

test("close sin bloque cierra todos los carriles mergeados y es idempotente si no hay ninguno", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  const noopBefore = runScript(["close", "demo", "--root", root, "--no-fetch"]);
  assert.equal(noopBefore.status, 0, noopBefore.stderr);
  assert.match(noopBefore.stdout, /NOOP sin carriles abiertos para demo/);

  assert.equal(
    runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]).status,
    0,
  );
  await writeFile(path.join(lane, "work.txt"), "x\n", "utf8");
  assert.equal(git(lane, ["add", "work.txt"]).status, 0);
  assert.equal(commit(lane, "work").status, 0);
  assert.equal(git(root, ["merge", "--no-ff", "feat/demo-1", "-m", "merge"]).status, 0);

  const closedAll = runScript(["close", "demo", "--root", root, "--no-fetch"]);
  assert.equal(closedAll.status, 0, closedAll.stderr);
  assert.match(closedAll.stdout, /CLOSE feat\/demo-1/);
  assert.equal(fs.existsSync(lane), false);

  const noopAfter = runScript(["close", "demo", "--root", root, "--no-fetch"]);
  assert.equal(noopAfter.status, 0, noopAfter.stderr);
  assert.match(noopAfter.stdout, /NOOP sin carriles abiertos para demo/);
});

test("unlink limpia .codegraph del worktree antes de retirarlo", async (t) => {
  const { root, wt } = await setupFixture(t);
  const cgFile = path.join(wt, ".codegraph", "dummy.db");
  await mkdir(path.dirname(cgFile), { recursive: true });
  await writeFile(cgFile, "index");

  const res = runScript(["unlink", wt, "--root", root]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /(UNINIT|CLEAN) \.codegraph/);
  assert.equal(fs.existsSync(path.join(wt, ".codegraph")), false);
});

test("open empuja main automáticamente si solo lleva commits de openspec/changes/<cambio>/ y rechaza otros", async (t) => {
  const { root } = await setupLaneFixture(t);
  const remote = path.join(path.dirname(root), "origin.git");
  assert.equal(git(path.dirname(root), ["init", "--bare", remote]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", remote]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);

  // Commit local en main SOLO dentro de openspec/changes/demo/ -> open empuja automáticamente.
  await writeFile(path.join(root, "openspec", "changes", "demo", "nota.md"), "aprobado\n", "utf8");
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "docs(openspec): aprueba demo").status, 0);

  const okOpen = runScript(["open", "demo", "1", "--root", root, "--no-codegraph"]);
  assert.equal(okOpen.status, 0, okOpen.stderr || okOpen.stdout);
  assert.match(okOpen.stdout, /PUSH main \(solo openspec\/changes\/demo\/\)/);
  assert.match(okOpen.stdout, /OPEN feat\/demo-1/);

  // Si main tiene un commit fuera de openspec/changes/demo/, open sigue rechazando.
  await writeFile(path.join(root, "fuera.txt"), "x\n", "utf8");
  assert.equal(git(root, ["add", "fuera.txt"]).status, 0);
  assert.equal(commit(root, "chore: cambio fuera").status, 0);
  const badOpen = runScript(["open", "demo", "1", "--root", root, "--no-codegraph"]);
  assert.notEqual(badOpen.status, 0);
  assert.match(badOpen.stderr, /main no está en 0 0 respecto a origin\/main/);
});

test("open detecta colisiones de Dominios contra otro carril abierto (stop y warn)", async (t) => {
  const { root } = await setupLaneFixture(t, {
    tasks: [
      "# Tareas demo",
      "",
      "## 1. Base",
      "> Entrega: esquema · Dominios: migraciones, Program.cs",
      "",
      "- [ ] 1.1 Esquema",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-07 10:00 |",
      "",
    ].join("\n"),
  });
  // Segundo cambio que comparte el dominio `migraciones`.
  await mkdir(path.join(root, "openspec", "changes", "otro"), { recursive: true });
  await writeFile(
    path.join(root, "openspec", "changes", "otro", "tasks.md"),
    [
      "# Tareas otro",
      "",
      "## 1. Otro",
      "> Entrega: catálogo · Dominios: Migraciones, front-ui",
      "",
      "- [ ] 1.1 Catálogo",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-07 10:00 |",
      "",
    ].join("\n"),
    "utf8",
  );
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "docs: añade cambio otro").status, 0);

  // Abre demo 1 y crea un commit para que no sea ancestro de main.
  assert.equal(
    runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]).status,
    0,
  );
  const demoLane = path.join(root, "paralelo", "demo-1");
  await writeFile(path.join(demoLane, "mig.txt"), "1\n", "utf8");
  assert.equal(git(demoLane, ["add", "mig.txt"]).status, 0);
  assert.equal(commit(demoLane, "feat: migracion").status, 0);

  // Por defecto (`domainCollision: "stop"`), abrir `otro 1` falla por colisión en `Migraciones`.
  const blocked = runScript(["open", "otro", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /Colisión de dominios con demo bloque 1 .*Migraciones/i);

  // Con `domainCollision: "warn"`, avisa y abre el carril.
  const cfgPath = path.join(root, "harness.config.json");
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  cfg.automation = { domainCollision: "warn" };
  await writeFile(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
  assert.equal(git(root, ["add", "harness.config.json"]).status, 0);
  assert.equal(commit(root, "chore: domainCollision warn").status, 0);

  const warned = runScript(["open", "otro", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.equal(warned.status, 0, warned.stderr || warned.stdout);
  assert.match(warned.stdout, /WARN colisión de dominios con demo bloque 1/i);
  assert.match(warned.stdout, /OPEN feat\/otro-1/);
});
