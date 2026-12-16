import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  findDaemonPids,
  parseCodegraphDaemons,
  removeLanePathWithRetry,
  rollbackLaneWorktree,
  stopCodegraphDaemonForPath,
} from "./worktree-deps.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "worktree-deps.mjs");
const DOCS_SYNC = path.join(HERE, "docs-sync.mjs");
const DOCS_SYNC_MODULES = (await readdir(HERE))
  .filter((file) => /^docs-sync(?:-[a-z]+)?\.mjs$/.test(file))
  .sort();

function runScript(args, { env } = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    ...(env ? { env } : {}),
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
  for (const file of DOCS_SYNC_MODULES) {
    await cp(path.join(HERE, file), path.join(root, "scripts", file));
  }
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

// --- Puerta de artefactos en `open` -------------------------------------------------

const APPROVED_REVIEWS = [
  "## Revisiones",
  "",
  "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
  "|---|---|---|---|---|",
  "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-12-12 12:00 |",
  "",
].join("\n");

function blockedTasks({ blockOneDone = false, findings = ["| H1 | artefactos | 1 | Ahora |"] } = {}) {
  const lines = ["# Tareas", ""];
  if (blockOneDone) {
    lines.push("## 1. A", "", "- [x] 1.1 Hecha", "", "## 2. B", "", "- [ ] 2.1 Pendiente", "");
  } else {
    lines.push("## 1. A", "", "- [ ] 1.1 Pendiente", "");
  }
  lines.push(
    "## Hallazgos",
    "",
    "| ID | Alcance | Ronda | Disposición |",
    "|---|---|---|---|",
    ...findings,
    "",
    APPROVED_REVIEWS,
  );
  return lines.join("\n");
}

function aptTasks() {
  return ["# Tareas otro", "", "## 1. Otro", "", "- [ ] 1.1 Pendiente", "", APPROVED_REVIEWS].join("\n");
}

function illegibleTasks() {
  return blockedTasks({ findings: ["| H1 | artefactos | 1 | Ahora |"] }).replace(
    "| ID | Alcance | Ronda | Disposición |\n|---|---|---|---|",
    "| ID | Alcance | Ronda |\n|---|---|---|",
  );
}

async function setupOrigin(root) {
  const baseDir = path.dirname(root);
  const bare = path.join(baseDir, "origin.git");
  assert.equal(git(baseDir, ["init", "--bare", "-b", "main", bare]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", bare]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);
  return bare;
}

async function peerPush(root, write) {
  const baseDir = path.dirname(root);
  const bare = path.join(baseDir, "origin.git");
  const peer = path.join(baseDir, "peer");
  assert.equal(git(baseDir, ["clone", bare, peer]).status, 0);
  await write(peer);
  assert.equal(git(peer, ["add", "-A"]).status, 0);
  assert.equal(commit(peer, "remoto").status, 0);
  assert.equal(git(peer, ["push", "origin", "HEAD:main"]).status, 0);
}

test("open H08 rechaza hallazgos «Ahora» antes de push, cierre o creación y conserva el trabajo", async (t) => {
  const { root } = await setupLaneFixture(t, { tasks: blockedTasks({ blockOneDone: true }) });
  const previousLane = path.join(root, "paralelo", "demo-1");
  const nextLane = path.join(root, "paralelo", "demo-2");
  assert.equal(git(root, ["branch", "feat/demo-1"]).status, 0);
  assert.equal(git(root, ["worktree", "add", previousLane, "feat/demo-1"]).status, 0);

  const remote = path.join(path.dirname(root), "origin-push.git");
  assert.equal(git(path.dirname(root), ["init", "--bare", remote]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", remote]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);

  // Commit local solo dentro del cambio: sin la puerta, `open` lo empujaría.
  await writeFile(path.join(root, "openspec", "changes", "demo", "nota.md"), "aprobado\n", "utf8");
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "docs(openspec): aprueba demo").status, 0);
  const beforeHead = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const beforeRemote = git(remote, ["rev-parse", "main"]).stdout.trim();

  const opened = runScript(["open", "demo", "2", "--root", root, "--no-codegraph"]);
  assert.notEqual(opened.status, 0);
  assert.match(opened.stderr, /hallazgos «Ahora» pendientes de corrección \(H1\)/);
  assert.doesNotMatch(opened.stdout, /PUSH|OPEN/);
  assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), beforeHead);
  assert.equal(git(remote, ["rev-parse", "main"]).stdout.trim(), beforeRemote);
  assert.equal(fs.existsSync(previousLane), true);
  assert.equal(fs.existsSync(nextLane), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-2"]).stdout.trim(), "");
});

test("open H08 rechaza hallazgos «Ahora» antes de actualizar una principal atrasada", async (t) => {
  const { root } = await setupLaneFixture(t, { tasks: blockedTasks() });
  const baseDir = path.dirname(root);
  const bare = path.join(baseDir, "origin-behind.git");
  const peer = path.join(baseDir, "peer");
  assert.equal(git(baseDir, ["init", "--bare", "-b", "main", bare]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", bare]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);

  assert.equal(git(baseDir, ["clone", bare, peer]).status, 0);
  await writeFile(path.join(peer, "remoto.txt"), "ok\n", "utf8");
  assert.equal(git(peer, ["add", "remoto.txt"]).status, 0);
  assert.equal(commit(peer, "remoto").status, 0);
  assert.equal(git(peer, ["push", "origin", "HEAD:main"]).status, 0);
  const beforeHead = git(root, ["rev-parse", "HEAD"]).stdout.trim();

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-codegraph"]);
  assert.notEqual(opened.status, 0);
  assert.match(opened.stderr, /hallazgos «Ahora» pendientes de corrección \(H1\)/);
  assert.doesNotMatch(opened.stdout, /PULL|OPEN/);
  assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), beforeHead);
  assert.equal(git(root, ["rev-list", "--count", "main..origin/main"]).stdout.trim(), "1");
  assert.equal(fs.existsSync(path.join(root, "paralelo", "demo-1")), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
});

test("open H12 falla cerrada ante una tabla de hallazgos ilegible", async (t) => {
  const malformedFixture = await setupLaneFixture(t, { tasks: illegibleTasks() });
  const malformedOpen = runScript([
    "open", "demo", "1", "--root", malformedFixture.root, "--no-fetch", "--no-codegraph",
  ]);
  assert.notEqual(malformedOpen.status, 0);
  assert.match(malformedOpen.stderr, /tabla de hallazgos ilegible/);
  assert.match(malformedOpen.stderr, /no permite identificar alcance y disposición/);
  assert.equal(fs.existsSync(malformedFixture.lane), false);

  const emptyDispositionFixture = await setupLaneFixture(t, {
    tasks: blockedTasks({ findings: ["| H1 | artefactos | 1 |  |"] }),
  });
  const emptyOpen = runScript([
    "open", "demo", "1", "--root", emptyDispositionFixture.root, "--no-fetch", "--no-codegraph",
  ]);
  assert.notEqual(emptyOpen.status, 0);
  assert.match(emptyOpen.stderr, /tabla de hallazgos ilegible/);
  assert.match(emptyOpen.stderr, /La fila H1 de artefactos no declara disposición/);
  assert.equal(fs.existsSync(emptyDispositionFixture.lane), false);
});

test("open H14 rechaza main con commits locales de otro cambio sin push ni carril", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  const remote = path.join(path.dirname(root), "origin-otro-cambio.git");
  assert.equal(git(path.dirname(root), ["init", "--bare", remote]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", remote]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);

  await mkdir(path.join(root, "openspec", "changes", "otro"), { recursive: true });
  await writeFile(path.join(root, "openspec", "changes", "otro", "tasks.md"), aptTasks(), "utf8");
  await writeFile(path.join(root, "openspec", "changes", "demo", "nota.md"), "aprobado\n", "utf8");
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "docs: cambios de demo y otro").status, 0);
  const beforeHead = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const beforeRemote = git(remote, ["rev-parse", "main"]).stdout.trim();

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(opened.status, 0);
  assert.match(opened.stderr, /main no está en 0 0 respecto a origin\/main/);
  assert.doesNotMatch(opened.stdout, /PUSH|OPEN/);
  assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), beforeHead);
  assert.equal(git(remote, ["rev-parse", "main"]).stdout.trim(), beforeRemote);
  assert.equal(fs.existsSync(lane), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
});

test("open permite continuar cuando la puerta de artefactos queda resuelta", async (t) => {
  const tasks = blockedTasks();
  const { root, lane } = await setupLaneFixture(t, { tasks });
  const tasksPath = path.join(root, "openspec", "changes", "demo", "tasks.md");

  const rejected = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /hallazgos «Ahora» pendientes de corrección \(H1\)/);

  await writeFile(
    tasksPath,
    tasks.replace(
      "| H1 | artefactos | 1 | Ahora |",
      "| H1 | artefactos | 1 | corregido (revisión aprobada) |",
    ),
    "utf8",
  );
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "docs: cierra hallazgo H1").status, 0);

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr || opened.stdout);
  assert.match(opened.stdout, /OPEN feat\/demo-1/);
  assert.equal(fs.existsSync(lane), true);
});

test("open H16 abre un cambio independiente apto aunque otro esté bloqueado", async (t) => {
  const { root } = await setupLaneFixture(t, { tasks: blockedTasks() });
  await mkdir(path.join(root, "openspec", "changes", "otro"), { recursive: true });
  await writeFile(path.join(root, "openspec", "changes", "otro", "tasks.md"), aptTasks(), "utf8");
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "docs: añade cambio otro").status, 0);

  const opened = runScript(["open", "otro", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr || opened.stdout);
  assert.match(opened.stdout, /OPEN feat\/otro-1/);
  assert.equal(fs.existsSync(path.join(root, "paralelo", "otro-1")), true);
  assert.equal(fs.existsSync(path.join(root, "paralelo", "demo-1")), false);

  const blockedDemo = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(blockedDemo.status, 0);
  assert.match(blockedDemo.stderr, /hallazgos «Ahora» pendientes de corrección \(H1\)/);
});

test("open revalida tras el pull y rechaza la traza bloqueada o ilegible del remoto", async (t) => {
  const blockedFixture = await setupLaneFixture(t);
  await setupOrigin(blockedFixture.root);
  await peerPush(blockedFixture.root, async (peer) => {
    await mkdir(path.join(peer, "openspec", "changes", "demo"), { recursive: true });
    await writeFile(path.join(peer, "openspec", "changes", "demo", "tasks.md"), blockedTasks(), "utf8");
  });
  const blockedOpen = runScript([
    "open", "demo", "1", "--root", blockedFixture.root, "--no-codegraph",
  ]);
  assert.notEqual(blockedOpen.status, 0);
  assert.match(blockedOpen.stdout, /PULL main \(ff-only\)/);
  assert.match(
    blockedOpen.stderr,
    /hallazgos «Ahora» pendientes de corrección \(H1\) \(tras actualizar la base\)/,
  );
  assert.doesNotMatch(blockedOpen.stdout, /OPEN/);
  assert.equal(fs.existsSync(blockedFixture.lane), false);
  assert.equal(git(blockedFixture.root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");

  const illegibleFixture = await setupLaneFixture(t);
  await setupOrigin(illegibleFixture.root);
  await peerPush(illegibleFixture.root, async (peer) => {
    await mkdir(path.join(peer, "openspec", "changes", "demo"), { recursive: true });
    await writeFile(path.join(peer, "openspec", "changes", "demo", "tasks.md"), illegibleTasks(), "utf8");
  });
  const illegibleOpen = runScript([
    "open", "demo", "1", "--root", illegibleFixture.root, "--no-codegraph",
  ]);
  assert.notEqual(illegibleOpen.status, 0);
  assert.match(illegibleOpen.stdout, /PULL main \(ff-only\)/);
  assert.match(illegibleOpen.stderr, /tabla de hallazgos ilegible.*\(tras actualizar la base\)/);
  assert.equal(fs.existsSync(illegibleFixture.lane), false);
  assert.equal(git(illegibleFixture.root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
});

test("open rechaza pending-review antes de push y de pull", async (t) => {
  const tasks = blockedTasks({
    findings: ["| H1 | artefactos | 1 | corregido (pendiente de revisión) |"],
  });

  const pushFixture = await setupLaneFixture(t, { tasks });
  const pushRemote = await setupOrigin(pushFixture.root);
  await writeFile(path.join(pushFixture.root, "openspec", "changes", "demo", "nota.md"), "x\n", "utf8");
  assert.equal(git(pushFixture.root, ["add", "."]).status, 0);
  assert.equal(commit(pushFixture.root, "docs: nota demo").status, 0);
  const remoteBefore = git(pushRemote, ["rev-parse", "main"]).stdout.trim();
  const pushed = runScript(["open", "demo", "1", "--root", pushFixture.root, "--no-codegraph"]);
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /pendientes de revisión/);
  assert.doesNotMatch(pushed.stdout, /PUSH|OPEN|PULL/);
  assert.equal(git(pushRemote, ["rev-parse", "main"]).stdout.trim(), remoteBefore);
  assert.equal(fs.existsSync(pushFixture.lane), false);

  const pullFixture = await setupLaneFixture(t, { tasks });
  await setupOrigin(pullFixture.root);
  await peerPush(pullFixture.root, async (peer) => {
    await writeFile(path.join(peer, "remoto.txt"), "ok\n", "utf8");
  });
  const headBefore = git(pullFixture.root, ["rev-parse", "HEAD"]).stdout.trim();
  const pulled = runScript(["open", "demo", "1", "--root", pullFixture.root, "--no-codegraph"]);
  assert.notEqual(pulled.status, 0);
  assert.match(pulled.stderr, /pendientes de revisión/);
  assert.doesNotMatch(pulled.stdout, /PULL|OPEN/);
  assert.equal(git(pullFixture.root, ["rev-parse", "HEAD"]).stdout.trim(), headBefore);
  assert.equal(git(pullFixture.root, ["rev-list", "--count", "main..origin/main"]).stdout.trim(), "1");
  assert.equal(fs.existsSync(pullFixture.lane), false);
});

test("open rechaza review-required antes de push y de pull", async (t) => {
  const tasks = ["# Tareas", "", "## 1. A", "", "- [ ] 1.1 Pendiente", ""].join("\n");

  const pushFixture = await setupLaneFixture(t, { tasks });
  const pushRemote = await setupOrigin(pushFixture.root);
  await writeFile(path.join(pushFixture.root, "openspec", "changes", "demo", "nota.md"), "x\n", "utf8");
  assert.equal(git(pushFixture.root, ["add", "."]).status, 0);
  assert.equal(commit(pushFixture.root, "docs: nota demo").status, 0);
  const remoteBefore = git(pushRemote, ["rev-parse", "main"]).stdout.trim();
  const pushed = runScript(["open", "demo", "1", "--root", pushFixture.root, "--no-codegraph"]);
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /no está en APROBADO/);
  assert.doesNotMatch(pushed.stdout, /PUSH|OPEN|PULL/);
  assert.equal(git(pushRemote, ["rev-parse", "main"]).stdout.trim(), remoteBefore);
  assert.equal(fs.existsSync(pushFixture.lane), false);

  const pullFixture = await setupLaneFixture(t, { tasks });
  await setupOrigin(pullFixture.root);
  await peerPush(pullFixture.root, async (peer) => {
    await writeFile(path.join(peer, "remoto.txt"), "ok\n", "utf8");
  });
  const headBefore = git(pullFixture.root, ["rev-parse", "HEAD"]).stdout.trim();
  const pulled = runScript(["open", "demo", "1", "--root", pullFixture.root, "--no-codegraph"]);
  assert.notEqual(pulled.status, 0);
  assert.match(pulled.stderr, /no está en APROBADO/);
  assert.doesNotMatch(pulled.stdout, /PULL|OPEN/);
  assert.equal(git(pullFixture.root, ["rev-parse", "HEAD"]).stdout.trim(), headBefore);
  assert.equal(git(pullFixture.root, ["rev-list", "--count", "main..origin/main"]).stdout.trim(), "1");
  assert.equal(fs.existsSync(pullFixture.lane), false);
});

test("open valida tras el pull un cambio publicado solo en origin", async (t) => {
  const aptFixture = await setupLaneFixture(t);
  await rm(path.join(aptFixture.root, "openspec", "changes", "demo", "tasks.md"));
  assert.equal(git(aptFixture.root, ["add", "-A"]).status, 0);
  assert.equal(commit(aptFixture.root, "docs: sin traza local").status, 0);
  await setupOrigin(aptFixture.root);
  await peerPush(aptFixture.root, async (peer) => {
    await mkdir(path.join(peer, "openspec", "changes", "demo"), { recursive: true });
    await writeFile(
      path.join(peer, "openspec", "changes", "demo", "tasks.md"),
      ["# Tareas", "", "## 1. A", "", "- [ ] 1.1 Pendiente", "", APPROVED_REVIEWS].join("\n"),
      "utf8",
    );
  });
  const opened = runScript(["open", "demo", "1", "--root", aptFixture.root, "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr || opened.stdout);
  assert.match(opened.stdout, /PULL main \(ff-only\)/);
  assert.match(opened.stdout, /OPEN feat\/demo-1/);
  assert.equal(fs.existsSync(path.join(aptFixture.root, "openspec", "changes", "demo", "tasks.md")), true);
  assert.equal(fs.existsSync(aptFixture.lane), true);

  const blockedFixture = await setupLaneFixture(t);
  await rm(path.join(blockedFixture.root, "openspec", "changes", "demo", "tasks.md"));
  assert.equal(git(blockedFixture.root, ["add", "-A"]).status, 0);
  assert.equal(commit(blockedFixture.root, "docs: sin traza local").status, 0);
  await setupOrigin(blockedFixture.root);
  await peerPush(blockedFixture.root, async (peer) => {
    await mkdir(path.join(peer, "openspec", "changes", "demo"), { recursive: true });
    await writeFile(path.join(peer, "openspec", "changes", "demo", "tasks.md"), blockedTasks(), "utf8");
  });
  const blocked = runScript(["open", "demo", "1", "--root", blockedFixture.root, "--no-codegraph"]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stdout, /PULL main \(ff-only\)/);
  assert.match(blocked.stderr, /hallazgos «Ahora».*\(tras actualizar la base\)/);
  assert.equal(fs.existsSync(blockedFixture.lane), false);
  assert.equal(git(blockedFixture.root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
});

test("open H12 con remoto bare no empuja ni actualiza la principal", async (t) => {
  const pushFixture = await setupLaneFixture(t, { tasks: illegibleTasks() });
  const pushRemote = await setupOrigin(pushFixture.root);
  await writeFile(path.join(pushFixture.root, "openspec", "changes", "demo", "nota.md"), "x\n", "utf8");
  assert.equal(git(pushFixture.root, ["add", "."]).status, 0);
  assert.equal(commit(pushFixture.root, "docs: nota demo").status, 0);
  const remoteBefore = git(pushRemote, ["rev-parse", "main"]).stdout.trim();
  const pushed = runScript(["open", "demo", "1", "--root", pushFixture.root, "--no-codegraph"]);
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /tabla de hallazgos ilegible/);
  assert.doesNotMatch(pushed.stdout, /PUSH|PULL|OPEN/);
  assert.equal(git(pushRemote, ["rev-parse", "main"]).stdout.trim(), remoteBefore);
  assert.equal(fs.existsSync(pushFixture.lane), false);

  const pullFixture = await setupLaneFixture(t, { tasks: illegibleTasks() });
  await setupOrigin(pullFixture.root);
  await peerPush(pullFixture.root, async (peer) => {
    await writeFile(path.join(peer, "remoto.txt"), "ok\n", "utf8");
  });
  const headBefore = git(pullFixture.root, ["rev-parse", "HEAD"]).stdout.trim();
  const pulled = runScript(["open", "demo", "1", "--root", pullFixture.root, "--no-codegraph"]);
  assert.notEqual(pulled.status, 0);
  assert.match(pulled.stderr, /tabla de hallazgos ilegible/);
  assert.doesNotMatch(pulled.stdout, /PULL|OPEN/);
  assert.equal(git(pullFixture.root, ["rev-parse", "HEAD"]).stdout.trim(), headBefore);
  assert.equal(git(pullFixture.root, ["rev-list", "--count", "main..origin/main"]).stdout.trim(), "1");
  assert.equal(fs.existsSync(pullFixture.lane), false);
});

test("open rechaza traza ausente con principal adelantada antes de empujar", async (t) => {
  const { root } = await setupLaneFixture(t);
  // Solo proposal.md commiteado en la principal local: no existe tasks.md.
  await rm(path.join(root, "openspec", "changes", "demo", "tasks.md"));
  await writeFile(path.join(root, "openspec", "changes", "demo", "proposal.md"), "# Propuesta demo\n", "utf8");
  assert.equal(git(root, ["add", "-A"]).status, 0);
  assert.equal(commit(root, "docs(openspec): propuesta demo").status, 0);

  const remote = path.join(path.dirname(root), "origin-sin-traza.git");
  assert.equal(git(path.dirname(root), ["init", "--bare", "-b", "main", remote]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", remote]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);

  // Carril previo del mismo cambio que debe conservarse.
  const previousLane = path.join(root, "paralelo", "demo-1");
  assert.equal(git(root, ["branch", "feat/demo-1"]).status, 0);
  assert.equal(git(root, ["worktree", "add", previousLane, "feat/demo-1"]).status, 0);

  // Commit local solo dentro de openspec/changes/demo/: sin la guarda de traza
  // ausente, onlyApprovedChangeDocs pasaría y empujaría.
  await writeFile(path.join(root, "openspec", "changes", "demo", "design.md"), "# Diseño demo\n", "utf8");
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "docs(openspec): diseño demo").status, 0);
  const headBefore = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const remoteBefore = git(remote, ["rev-parse", "main"]).stdout.trim();

  const opened = runScript(["open", "demo", "2", "--root", root, "--no-codegraph"]);
  assert.notEqual(opened.status, 0);
  assert.match(
    opened.stderr,
    /No existe openspec[\\/]changes[\\/]demo[\\/]tasks\.md; actualiza main desde origin antes de abrir el carril/,
  );
  assert.doesNotMatch(opened.stdout, /PUSH|OPEN/);
  assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), headBefore);
  assert.equal(git(remote, ["rev-parse", "main"]).stdout.trim(), remoteBefore);
  assert.equal(fs.existsSync(previousLane), true);
  assert.match(git(root, ["branch", "--list", "feat/demo-1"]).stdout, /feat\/demo-1/);
  assert.equal(fs.existsSync(path.join(root, "paralelo", "demo-2")), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-2"]).stdout.trim(), "");
});

// --- Daemon de CodeGraph por carril -----------------------------------------
// `codegraph daemons` imprime `pid <pid>  v<versión>  up <uptime>  <ruta>`.
const MAIN_PATH = "C:\\work\\openspec-software-factory-template";
const LANE_PATH = `${MAIN_PATH}\\paralelo\\fix-x-1`;
const DAEMONS_OUTPUT = [
  `pid 30200  v1.6.2  up 2738m 29s  ${MAIN_PATH}`,
  `pid 4812  v1.6.2  up 12m 3s  ${LANE_PATH}`,
  "",
].join("\n");

test("detiene solo el daemon de CodeGraph de la ruta del worktree", () => {
  assert.deepEqual(parseCodegraphDaemons(DAEMONS_OUTPUT), [
    { pid: 30200, path: MAIN_PATH },
    { pid: 4812, path: LANE_PATH },
  ]);
  assert.deepEqual(parseCodegraphDaemons("no daemons running\n"), []);

  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "codegraph") return { status: 0, stdout: DAEMONS_OUTPUT, stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  const logs = [];

  const pid = stopCodegraphDaemonForPath({
    worktreePath: LANE_PATH,
    rootPath: MAIN_PATH,
    exec,
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });

  assert.deepEqual(pid, [4812]);
  assert.deepEqual(
    calls.filter(([cmd]) => cmd !== "codegraph"),
    [["taskkill", ["/PID", "4812", "/F"]]],
  );
  assert.match(logs.join("\n"), /STOP \.codegraph daemon \(pid 4812\)/);
});

test("en POSIX detiene el daemon con SIGTERM", () => {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "codegraph") {
      return { status: 0, stdout: `pid 77  v1.6.2  up 1m 1s  /work/tpl/paralelo/fix-x-1`, stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };

  const pid = stopCodegraphDaemonForPath({
    worktreePath: "/work/tpl/paralelo/fix-x-1",
    rootPath: "/work/tpl",
    exec,
    platform: "linux",
    commandExists: () => true,
    log: () => {},
  });

  assert.deepEqual(pid, [77]);
  assert.deepEqual(calls[calls.length - 1], ["kill", ["-TERM", "77"]]);
});

test("no detiene ningún daemon si la ruta no aparece, no hay comando o la consulta falla", () => {
  const calls = [];
  const logs = [];
  const execOk = (cmd, args) => {
    calls.push([cmd, args]);
    return { status: 0, stdout: DAEMONS_OUTPUT, stderr: "" };
  };

  const sinCoincidencia = stopCodegraphDaemonForPath({
    worktreePath: "C:\\work\\otro-carril-2",
    rootPath: MAIN_PATH,
    exec: execOk,
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });
  assert.deepEqual(sinCoincidencia, []);
  assert.deepEqual(calls.filter(([cmd]) => cmd !== "codegraph"), []);
  assert.deepEqual(logs, []);

  const sinComando = stopCodegraphDaemonForPath({
    worktreePath: LANE_PATH,
    rootPath: MAIN_PATH,
    exec: () => {
      throw new Error("no debería ejecutarse sin `codegraph` en el PATH");
    },
    platform: "win32",
    commandExists: () => false,
    log: (m) => logs.push(m),
  });
  assert.deepEqual(sinComando, []);

  const conFallo = stopCodegraphDaemonForPath({
    worktreePath: LANE_PATH,
    rootPath: MAIN_PATH,
    exec: () => ({ status: 1, stdout: "", stderr: "boom" }),
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });
  assert.deepEqual(conFallo, []);
  assert.match(logs.join("\n"), /WARN no se pudo consultar `codegraph daemons`/);

  // Una excepción del ejecutor se avisa y no bloquea.
  const conExcepcion = stopCodegraphDaemonForPath({
    worktreePath: LANE_PATH,
    rootPath: MAIN_PATH,
    exec: () => {
      throw new Error("spawnSync codegraph EACCES");
    },
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });
  assert.deepEqual(conExcepcion, []);
  assert.match(
    logs.join("\n"),
    /WARN no se pudo consultar `codegraph daemons`: spawnSync codegraph EACCES; se continúa/,
  );

  // Sin `rootPath` no puede garantizarse la protección del árbol principal.
  assert.throws(
    () =>
      stopCodegraphDaemonForPath({
        worktreePath: LANE_PATH,
        exec: () => {
          throw new Error("no debería ejecutarse sin rootPath");
        },
        commandExists: () => true,
      }),
    /requiere rootPath/,
  );
});

test("no detiene el daemon si la ruta a retirar es la raíz del árbol principal", () => {
  const calls = [];
  const logs = [];
  const pid = stopCodegraphDaemonForPath({
    worktreePath: MAIN_PATH,
    rootPath: MAIN_PATH,
    exec: (...args) => {
      calls.push(args);
      return { status: 0, stdout: DAEMONS_OUTPUT, stderr: "" };
    },
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });

  assert.deepEqual(pid, []);
  assert.deepEqual(calls, []);
  assert.deepEqual(logs, []);
});

test("si la parada falla avisa, no bloquea y la retirada del carril continúa", () => {
  const calls = [];
  const logs = [];
  const exec = (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "codegraph") return { status: 0, stdout: DAEMONS_OUTPUT, stderr: "" };
    return { status: 1, stdout: "", stderr: "El proceso no se puede terminar." };
  };

  const pid = stopCodegraphDaemonForPath({
    worktreePath: LANE_PATH,
    rootPath: MAIN_PATH,
    exec,
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });

  assert.deepEqual(pid, []);
  assert.deepEqual(calls[calls.length - 1], ["taskkill", ["/PID", "4812", "/F"]]);
  assert.match(logs.join("\n"), /WARN no se pudo detener el daemon de CodeGraph \(pid 4812\)/);
  assert.doesNotMatch(logs.join("\n"), /STOP \.codegraph daemon/);

  // El fallo de la parada no aborta la retirada: se reintenta y se completa.
  const events = [];
  const removed = removeLanePathWithRetry({
    wtPath: LANE_PATH,
    root: MAIN_PATH,
    stopDaemon: ({ worktreePath, rootPath }) =>
      stopCodegraphDaemonForPath({
        worktreePath,
        rootPath,
        exec,
        platform: "win32",
        commandExists: () => true,
        log: (m) => events.push(m),
      }),
    remove: () => events.push("remove"),
    log: (m) => events.push(m),
  });

  assert.equal(removed, true);
  assert.deepEqual(
    events.filter((e) => e === "remove"),
    ["remove"],
  );
  assert.match(events.join("\n"), /WARN no se pudo detener el daemon de CodeGraph/);
});

test("empareja la ruta del daemon con otro separador, mayúsculas o barra final (win32)", () => {
  const lane = "C:\\work\\openspec-software-factory-template\\paralelo\\fix-X-1";
  assert.deepEqual(
    findDaemonPids([{ pid: 7, path: "c:/WORK/openspec-software-factory-template/PARALELO/fix-x-1" }], lane, "win32"),
    [7],
  );
  assert.deepEqual(findDaemonPids([{ pid: 7, path: `${lane}\\` }], lane, "win32"), [7]);
  assert.deepEqual(findDaemonPids([{ pid: 7, path: MAIN_PATH }], lane, "win32"), []);
  assert.deepEqual(
    findDaemonPids([{ pid: 7, path: "c:/work/openspec-software-factory-template" }], MAIN_PATH, "win32"),
    [7],
  );
});

test("empareja el daemon cuyo fichero está directamente en el worktree, no hermanos ni prefijos", () => {
  const fileInLane = `${LANE_PATH}\\.codegraph\\index.db`;
  // `path.dirname` del fichero es el worktree: se acepta.
  assert.deepEqual(
    findDaemonPids([{ pid: 9, path: `${LANE_PATH}\\codegraph-init.txt` }], LANE_PATH, "win32"),
    [9],
    "un fichero directamente dentro del worktree debe emparejar por su directorio",
  );
  // Un fichero en un subdirectorio no es el worktree ni su directorio padre.
  assert.deepEqual(findDaemonPids([{ pid: 9, path: fileInLane }], LANE_PATH, "win32"), []);
  // Un hermano o un prefijo de la ruta del worktree no deben emparejar.
  assert.deepEqual(
    findDaemonPids(
      [{ pid: 9, path: `${MAIN_PATH}\\paralelo\\fix-x-2\\file.txt` }],
      LANE_PATH,
      "win32",
    ),
    [],
  );
  assert.deepEqual(
    findDaemonPids([{ pid: 9, path: `${LANE_PATH}-otro\\file.txt` }], LANE_PATH, "win32"),
    [],
  );
});

test("detiene todos los daemons de la ruta y ninguno de otra ruta", () => {
  const output = [
    `pid 30200  v1.6.2  up 2738m 29s  ${MAIN_PATH}`,
    `pid 4812  v1.6.2  up 12m 3s  ${LANE_PATH}`,
    `pid 4813  v1.6.2  up 12m 2s  ${LANE_PATH}`,
    `pid 4814  v1.6.2  up 12m 1s  ${MAIN_PATH}\\paralelo\\fix-x-2`,
    "",
  ].join("\n");
  const calls = [];
  const logs = [];
  const exec = (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "codegraph") return { status: 0, stdout: output, stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };

  const stopped = stopCodegraphDaemonForPath({
    worktreePath: LANE_PATH,
    rootPath: MAIN_PATH,
    exec,
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });

  assert.deepEqual(stopped, [4812, 4813]);
  assert.deepEqual(
    calls.filter(([cmd]) => cmd !== "codegraph"),
    [
      ["taskkill", ["/PID", "4812", "/F"]],
      ["taskkill", ["/PID", "4813", "/F"]],
    ],
  );
  assert.equal((logs.join("\n").match(/STOP \.codegraph daemon/g) ?? []).length, 2);
  assert.doesNotMatch(logs.join("\n"), /30200|4814/);
});

test("si una parada lanza, avisa y continúa con el resto de PIDs", () => {
  const output = [
    `pid 4812  v1.6.2  up 12m 3s  ${LANE_PATH}`,
    `pid 4813  v1.6.2  up 12m 2s  ${LANE_PATH}`,
    "",
  ].join("\n");
  const logs = [];
  const exec = (cmd, args) => {
    if (cmd === "codegraph") return { status: 0, stdout: output, stderr: "" };
    if (args[1] === "4812") throw new Error("EPERM: no se puede terminar el proceso");
    return { status: 0, stdout: "", stderr: "" };
  };

  const stopped = stopCodegraphDaemonForPath({
    worktreePath: LANE_PATH,
    rootPath: MAIN_PATH,
    exec,
    platform: "win32",
    commandExists: () => true,
    log: (m) => logs.push(m),
  });

  assert.deepEqual(stopped, [4813]);
  assert.match(
    logs.join("\n"),
    /WARN no se pudo detener el daemon de CodeGraph \(pid 4812\): EPERM: no se puede terminar el proceso/,
  );
  assert.match(logs.join("\n"), /STOP \.codegraph daemon \(pid 4813\)/);
});

test("el rollback de open detiene el daemon antes de retirar y avisa si la parada lanza", () => {
  const events = [];
  const logs = [];

  const result = rollbackLaneWorktree({
    wtPath: LANE_PATH,
    root: MAIN_PATH,
    stopDaemon: ({ worktreePath, rootPath }) => {
      events.push(["stop", worktreePath, rootPath]);
      throw new Error("EACCES: no se puede terminar el proceso");
    },
    remove: () => {
      events.push("remove");
      return true;
    },
    log: (m) => logs.push(m),
  });

  assert.equal(result, true);
  assert.deepEqual(events, [
    ["stop", LANE_PATH, MAIN_PATH],
    "remove",
  ]);
  assert.match(
    logs.join("\n"),
    /WARN no se pudo detener el daemon de CodeGraph al revertir el carril: EACCES: no se puede terminar el proceso/,
  );
});

test("detiene el daemon de la ruta del carril antes de retirar", () => {
  const events = [];
  const removed = removeLanePathWithRetry({
    wtPath: LANE_PATH,
    root: MAIN_PATH,
    stopDaemon: (args) => events.push(["stop", args]),
    remove: () => events.push(["remove"]),
  });

  assert.equal(removed, true);
  assert.deepEqual(events, [
    ["stop", { worktreePath: LANE_PATH, rootPath: MAIN_PATH }],
    ["remove"],
  ]);
});

test("reintenta la retirada y conserva el WARN si la carpeta sigue bloqueada", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "worktree-deps-retry-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });
  const wtPath = path.join(base, "fix-x-1");
  await mkdir(wtPath, { recursive: true });

  const events = [];
  const logs = [];
  const lockedError = () => {
    const err = new Error("EBUSY: resource busy or locked, rmdir");
    err.code = "EBUSY";
    return err;
  };

  const removed = removeLanePathWithRetry({
    wtPath,
    root: MAIN_PATH,
    stopDaemon: () => events.push("stop"),
    remove: () => {
      events.push("remove");
      throw lockedError();
    },
    attempts: 3,
    delayMs: 10,
    sleep: () => events.push("sleep"),
    log: (m) => logs.push(m),
  });

  assert.equal(removed, false);
  assert.deepEqual(events, ["stop", "remove", "sleep", "remove", "sleep", "remove"]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /WARN no se pudo borrar/);
  assert.match(logs[0], /se reintentará en el próximo open\/close/);
});

test("un error no bloqueante aborta aunque la carpeta ya no exista", () => {
  const missing = path.join(tmpdir(), `worktree-deps-missing-${process.pid}-${Date.now()}`);
  assert.equal(fs.existsSync(missing), false);

  const ioError = Object.assign(new Error("EIO: i/o error, unlink"), { code: "EIO" });
  assert.throws(
    () =>
      removeLanePathWithRetry({
        wtPath: missing,
        root: MAIN_PATH,
        stopDaemon: () => {},
        remove: () => {
          throw ioError;
        },
        attempts: 3,
        sleep: () => {},
        log: () => {},
      }),
    /EIO: i\/o error, unlink/,
  );

  const lockedError = Object.assign(new Error("EBUSY: resource busy or locked"), {
    code: "EBUSY",
  });
  const removed = removeLanePathWithRetry({
    wtPath: missing,
    root: MAIN_PATH,
    stopDaemon: () => {},
    remove: () => {
      throw lockedError;
    },
    attempts: 3,
    sleep: () => {},
    log: () => {},
  });
  assert.equal(removed, true);
});

// Binarios falsos al frente del PATH: `codegraph` anuncia un daemon con la ruta
// del carril y `taskkill`/`kill` solo registran la invocación (nunca matan un
// proceso real). `lane=present` prueba que la carpeta aún existía al detener el
// daemon, es decir, que la parada ocurrió antes de retirar el worktree. Con
// `initUntracked` el `codegraph init` falso deja ese fichero dentro del worktree
// para forzar el rollback de `open`.
async function setupFakeDaemonBins(base, lane, pid, { initUntracked = null } = {}) {
  const fakeDir = path.join(base, "fakes");
  const logFile = path.join(base, "fakes.log");
  await mkdir(fakeDir, { recursive: true });

  if (process.platform === "win32") {
    const script = ["@echo off", 'if /I "%~1"=="daemons" goto daemons'];
    if (initUntracked) script.push('if /I "%~1"=="init" goto init');
    script.push(
      'echo other %*>>"%WD_FAKE_LOG%"',
      "exit /b 0",
      ":daemons",
      'echo daemons>>"%WD_FAKE_LOG%"',
      `echo pid ${pid}  v1.6.2  up 1m 1s  %WD_FAKE_LANE%`,
      "exit /b 0",
    );
    if (initUntracked) {
      script.push(
        ":init",
        'echo init>>"%WD_FAKE_LOG%"',
        'echo x>"%WD_FAKE_INIT_FILE%"',
        "exit /b 0",
      );
    }
    script.push("");
    await writeFile(path.join(fakeDir, "codegraph.cmd"), script.join("\r\n"), "utf8");
    await writeFile(
      path.join(fakeDir, "taskkill.cmd"),
      [
        "@echo off",
        'set "LANE_STATE=absent"',
        'if exist "%WD_FAKE_LANE%" set "LANE_STATE=present"',
        'echo stop %* lane=%LANE_STATE%>>"%WD_FAKE_LOG%"',
        "exit /b 0",
        "",
      ].join("\r\n"),
      "utf8",
    );
  } else {
    const script = ["#!/bin/sh", 'if [ "$1" = "daemons" ]; then'];
    script.push(
      `  printf 'daemons\\n' >> "$WD_FAKE_LOG"`,
      `  printf 'pid ${pid}  v1.6.2  up 1m 1s  %s\\n' "$WD_FAKE_LANE"`,
    );
    if (initUntracked) {
      script.push(
        'elif [ "$1" = "init" ]; then',
        `  printf 'init\\n' >> "$WD_FAKE_LOG"`,
        '  printf "x\\n" > "$WD_FAKE_INIT_FILE"',
      );
    }
    script.push(
      "else",
      `  printf 'other %s\\n' "$*" >> "$WD_FAKE_LOG"`,
      "fi",
      "exit 0",
      "",
    );
    await writeFile(path.join(fakeDir, "codegraph"), script.join("\n"), "utf8");
    await writeFile(
      path.join(fakeDir, "kill"),
      [
        "#!/bin/sh",
        "state=absent",
        '[ -d "$WD_FAKE_LANE" ] && state=present',
        `printf 'stop %s lane=%s\\n' "$*" "$state" >> "$WD_FAKE_LOG"`,
        "exit 0",
        "",
      ].join("\n"),
      "utf8",
    );
    for (const name of ["codegraph", "kill"]) {
      fs.chmodSync(path.join(fakeDir, name), 0o755);
    }
  }

  const env = {
    ...process.env,
    PATH: `${fakeDir}${path.delimiter}${process.env.PATH ?? ""}`,
    WD_FAKE_LANE: lane,
    WD_FAKE_LOG: logFile,
    ...(initUntracked ? { WD_FAKE_INIT_FILE: initUntracked } : {}),
  };

  // Los fakes deben resolver como PRIMER resultado del PATH, dentro del
  // directorio temporal: si no, el test podría invocar el `codegraph` real o un
  // `taskkill`/`kill` real y no debe ni ejecutarse.
  const probe = process.platform === "win32" ? "where" : "which";
  const normalized = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  const fakeDirNorm = normalized(path.resolve(fakeDir));
  for (const cmd of ["codegraph", process.platform === "win32" ? "taskkill" : "kill"]) {
    const res = spawnSync(probe, [cmd], { encoding: "utf8", env });
    assert.equal(res.status, 0, `el PATH falso no resuelve ${cmd}: ${(res.stderr ?? "").trim()}`);
    const first = String(res.stdout ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)[0];
    assert.ok(first, `el PATH falso no devuelve ningún ${cmd}`);
    assert.ok(
      normalized(path.resolve(first)).startsWith(fakeDirNorm),
      `${cmd} resuelto fuera del directorio temporal (${first}); se aborta para no matar procesos reales`,
    );
  }

  return { fakeDir, logFile, env };
}

// PID que no existe (ESRCH) para que ningún `taskkill`/`kill` real pueda tener
// efecto aunque la resolución del fake fallara.
function findDeadPid(start = 424242) {
  for (let pid = start; pid < start + 1000; pid++) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err.code === "ESRCH") return pid;
    }
  }
  throw new Error("no se encontró un PID libre para el e2e de binarios falsos");
}

test("close real detiene el daemon del carril con binarios falsos antes de retirar", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  const pid = findDeadPid();
  const { logFile, env } = await setupFakeDaemonBins(path.dirname(root), lane, pid);

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-fetch", "--no-codegraph"], {
    env,
  });
  assert.equal(opened.status, 0, opened.stderr);
  assert.equal(fs.existsSync(lane), true);

  await writeFile(path.join(lane, "work.txt"), "x\n", "utf8");
  assert.equal(git(lane, ["add", "work.txt"]).status, 0);
  assert.equal(commit(lane, "work").status, 0);
  const merged = git(root, ["merge", "--no-ff", "feat/demo-1", "-m", "merge"]);
  assert.equal(merged.status, 0, merged.stderr);

  // Envenenar el entorno del propio runner no basta: se aborta si el PID de
  // prueba estuviera vivo, para que un `taskkill`/`kill` real no tenga efecto.
  assert.throws(
    () => process.kill(pid, 0),
    (err) => err.code === "ESRCH",
    `el PID ${pid} está vivo; el e2e no puede arriesgar un kill real`,
  );

  const closed = runScript(["close", "demo", "1", "--root", root, "--no-fetch"], { env });
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, new RegExp(`STOP \\.codegraph daemon \\(pid ${pid}\\)`));
  assert.match(closed.stdout, /CLOSE feat\/demo-1/);
  assert.equal(fs.existsSync(lane), false);
  assert.throws(() => process.kill(pid, 0), (err) => err.code === "ESRCH");

  const log = fs.readFileSync(logFile, "utf8");
  const lines = log.split(/\r?\n/).map((l) => l.trim());
  assert.deepEqual(
    lines.filter((l) => l === "daemons"),
    ["daemons"],
    `se esperaba una sola consulta a \`codegraph daemons\` en el log: ${log}`,
  );
  // `lane=present` ⇒ el daemon se detuvo cuando la carpeta del carril seguía
  // existiendo, esto es, antes de que `git worktree remove` la retirara.
  assert.equal(lines.filter((l) => l.startsWith("stop ")).length, 1);
  assert.match(log, new RegExp(`stop .*${pid}.*lane=present`));
  assert.doesNotMatch(log, /other /);
});

test("la retirada no consulta ni detiene el daemon cuando la ruta a retirar es la raíz", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "worktree-deps-rootguard-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });
  const root = path.join(base, "root");
  await mkdir(root, { recursive: true });
  const { logFile, env } = await setupFakeDaemonBins(base, root, findDeadPid());

  const saved = {
    PATH: process.env.PATH,
    WD_FAKE_LANE: process.env.WD_FAKE_LANE,
    WD_FAKE_LOG: process.env.WD_FAKE_LOG,
  };
  t.after(() => {
    process.env.PATH = saved.PATH;
    for (const key of ["WD_FAKE_LANE", "WD_FAKE_LOG"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  process.env.PATH = env.PATH;
  process.env.WD_FAKE_LANE = env.WD_FAKE_LANE;
  process.env.WD_FAKE_LOG = env.WD_FAKE_LOG;

  let removeCalls = 0;
  const removed = removeLanePathWithRetry({
    wtPath: root,
    root,
    remove: () => {
      removeCalls += 1;
    },
  });

  assert.equal(removed, true);
  assert.equal(removeCalls, 1);
  // Ni `codegraph daemons` ni la parada se invocan con la ruta raíz.
  assert.equal(fs.existsSync(logFile), false);
});

test("el rollback de open detiene el daemon del carril antes de retirar el worktree", async (t) => {
  const { root, lane } = await setupLaneFixture(t);
  const pid = findDeadPid();
  // El `codegraph init` falso deja un fichero no versionado en el worktree: la
  // comprobación de limpieza posterior falla y `open` revierte el carril.
  const { logFile, env } = await setupFakeDaemonBins(path.dirname(root), lane, pid, {
    initUntracked: path.join(lane, "codegraph-init.txt"),
  });

  assert.throws(
    () => process.kill(pid, 0),
    (err) => err.code === "ESRCH",
    `el PID ${pid} está vivo; el e2e no puede arriesgar un kill real`,
  );

  const opened = runScript(["open", "demo", "1", "--root", root, "--no-fetch"], { env });
  assert.notEqual(opened.status, 0);
  assert.match(opened.stderr, /El worktree recién creado no está limpio/);
  assert.match(opened.stderr, /Apertura abortada \(rollback completado\)/);
  assert.match(opened.stdout, new RegExp(`STOP \\.codegraph daemon \\(pid ${pid}\\)`));

  // El rollback deja la raíz intacta: sin carril, sin rama y sin registro.
  assert.equal(fs.existsSync(lane), false);
  assert.equal(git(root, ["branch", "--list", "feat/demo-1"]).stdout.trim(), "");
  assert.equal(git(root, ["worktree", "list", "--porcelain"]).stdout.includes("feat/demo-1"), false);
  assert.throws(() => process.kill(pid, 0), (err) => err.code === "ESRCH");

  const log = fs.readFileSync(logFile, "utf8");
  const lines = log.split(/\r?\n/).map((l) => l.trim());
  assert.deepEqual(lines.filter((l) => l === "init"), ["init"]);
  assert.deepEqual(
    lines.filter((l) => l === "daemons"),
    ["daemons"],
    `se esperaba una sola consulta a \`codegraph daemons\` en el log: ${log}`,
  );
  // `lane=present` ⇒ la parada ocurrió con la carpeta del carril aún en disco,
  // esto es, antes de `git worktree remove --force` del rollback.
  assert.equal(lines.filter((l) => l.startsWith("stop ")).length, 1);
  assert.match(log, new RegExp(`stop .*${pid}.*lane=present`));
  assert.doesNotMatch(log, /other /);
});

test("open --fix valida el tema, exige árbol limpio y crea rama fix/<tema> y worktree", async (t) => {
  const { root } = await setupLaneFixture(t);
  const wt = path.join(root, "paralelo", "fix-login");

  const invalid = runScript(["open", "--fix", "mal_tema", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Tema de corrección inválido/);

  const dry = runScript(["open", "--fix", "login", "--root", root, "--dry-run", "--no-fetch", "--no-codegraph"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /DRY-RUN open fix\/login/);
  assert.equal(fs.existsSync(wt), false);

  const opened = runScript(["open", "--fix", "login", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.match(opened.stdout, /OPEN fix\/login/);
  assert.equal(fs.existsSync(wt), true);
  assert.equal(git(root, ["branch", "--format=%(refname:short)", "--list", "fix/login"]).stdout.trim(), "fix/login");

  const again = runScript(["open", "--fix", "login", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /ya existe/);

  await writeFile(path.join(root, "sucio.txt"), "sin commit\n", "utf8");
  const dirty = runScript(["open", "--fix", "otro", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.notEqual(dirty.status, 0);
  assert.match(dirty.stderr, /cambios sin commitear/);
});

test("close --fix rechaza una rama sin mergear y la retira tras integrarla", async (t) => {
  const { root } = await setupLaneFixture(t);
  const wt = path.join(root, "paralelo", "fix-login");
  assert.equal(
    runScript(["open", "--fix", "login", "--root", root, "--no-fetch", "--no-codegraph"]).status,
    0,
  );

  await writeFile(path.join(wt, "fix.txt"), "arreglo\n", "utf8");
  assert.equal(git(wt, ["add", "fix.txt"]).status, 0);
  assert.equal(commit(wt, "fix: arreglo").status, 0);

  const unmerged = runScript(["close", "--fix", "login", "--root", root, "--no-fetch"]);
  assert.notEqual(unmerged.status, 0);
  assert.match(unmerged.stderr, /no está integrada en main/);
  assert.equal(fs.existsSync(wt), true);

  assert.equal(git(root, ["merge", "--no-ff", "fix/login", "-m", "merge: fix"]).status, 0);
  const closed = runScript(["close", "--fix", "login", "--root", root, "--no-fetch"]);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /CLOSE fix\/login/);
  assert.equal(fs.existsSync(wt), false);
  assert.equal(git(root, ["branch", "--list", "fix/login"]).stdout.trim(), "");
});

test("open --fix enlaza sharedDirs en estricto y close --fix los desenlaza sin tocar el origen", async (t) => {
  const { root } = await setupLaneFixture(t, {
    sharedDirs: [{ dir: "app/node_modules", lockfile: "app/package-lock.json" }],
  });
  await writeFile(path.join(root, ".gitignore"), "paralelo/\napp/node_modules/\n", "utf8");
  await mkdir(path.join(root, "app", "node_modules", "pkg"), { recursive: true });
  await writeFile(path.join(root, "app", "package-lock.json"), '{"lock":1}\n', "utf8");
  await writeFile(path.join(root, "app", "node_modules", "pkg", "index.js"), "export default 42;\n", "utf8");
  assert.equal(git(root, ["add", "."]).status, 0);
  assert.equal(commit(root, "chore: dependencias").status, 0);

  const opened = runScript(["open", "--fix", "login", "--root", root, "--no-fetch", "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr);
  const wt = path.join(root, "paralelo", "fix-login");
  const link = path.join(wt, "app", "node_modules");
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);

  await writeFile(path.join(wt, "fix.txt"), "arreglo\n", "utf8");
  assert.equal(git(wt, ["add", "fix.txt"]).status, 0);
  assert.equal(commit(wt, "fix: arreglo").status, 0);
  assert.equal(git(root, ["merge", "--no-ff", "fix/login", "-m", "merge: fix"]).status, 0);

  const closed = runScript(["close", "--fix", "login", "--root", root, "--no-fetch"]);
  assert.equal(closed.status, 0, closed.stderr);
  assert.equal(fs.existsSync(wt), false);
  assert.equal(fs.existsSync(path.join(root, "app", "node_modules", "pkg", "index.js")), true);
});

test("open --fix sincroniza main con ff-only cuando está detrás de origin", async (t) => {
  const { root } = await setupLaneFixture(t);
  const baseDir = path.dirname(root);
  const bare = path.join(baseDir, "origin-fix.git");
  const peer = path.join(baseDir, "peer-fix");
  assert.equal(git(baseDir, ["init", "--bare", "-b", "main", bare]).status, 0);
  assert.equal(git(root, ["remote", "add", "origin", bare]).status, 0);
  assert.equal(git(root, ["push", "-u", "origin", "main"]).status, 0);
  assert.equal(git(baseDir, ["clone", bare, peer]).status, 0);
  await writeFile(path.join(peer, "remoto.txt"), "ok\n", "utf8");
  assert.equal(git(peer, ["add", "remoto.txt"]).status, 0);
  assert.equal(commit(peer, "remoto").status, 0);
  assert.equal(git(peer, ["push", "origin", "HEAD:main"]).status, 0);

  const opened = runScript(["open", "--fix", "login", "--root", root, "--no-codegraph"]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.match(opened.stdout, /PULL main \(ff-only\)/);
  assert.match(opened.stdout, /OPEN fix\/login/);
  const wt = path.join(root, "paralelo", "fix-login");
  assert.equal(fs.existsSync(path.join(wt, "remoto.txt")), true);
});
