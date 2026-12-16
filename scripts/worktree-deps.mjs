#!/usr/bin/env node
// Gestiona el ciclo de vida físico de carriles (worktrees) y copias de revisión:
//   node scripts/worktree-deps.mjs link <ruta-worktree> [--root <raiz>] [--strict]
//   node scripts/worktree-deps.mjs unlink <ruta-worktree> [--root <raiz>]
//   node scripts/worktree-deps.mjs open <cambio> <bloque> [--root <raiz>] [--dry-run] [--no-fetch] [--no-codegraph]
//   node scripts/worktree-deps.mjs close <cambio> [bloque] [--root <raiz>] [--dry-run] [--no-fetch]
//   node scripts/worktree-deps.mjs open --fix <tema> [--root <raiz>] [--dry-run] [--no-fetch] [--no-codegraph]
//   node scripts/worktree-deps.mjs close --fix <tema> [--root <raiz>] [--dry-run] [--no-fetch]
//
// Lee `worktree.sharedDirs` y `docs.mainBranch` de `harness.config.json`.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readArtifactGate } from "./artifact-review.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE =
  "Uso:\n" +
  "  node scripts/worktree-deps.mjs <link|unlink> <ruta-worktree> [--root <ruta-raiz>] [--strict]\n" +
  "  node scripts/worktree-deps.mjs open <cambio> <bloque> [--root <ruta-raiz>] [--dry-run] [--no-fetch] [--no-codegraph]\n" +
  "  node scripts/worktree-deps.mjs close <cambio> [bloque] [--root <ruta-raiz>] [--dry-run] [--no-fetch]\n" +
  "  node scripts/worktree-deps.mjs open --fix <tema> [--root <ruta-raiz>] [--dry-run] [--no-fetch] [--no-codegraph]\n" +
  "  node scripts/worktree-deps.mjs close --fix <tema> [--root <ruta-raiz>] [--dry-run] [--no-fetch]";

function parseArgs(argv) {
  let root = path.resolve(HERE, "..");
  let strict = false;
  let dryRun = false;
  let noFetch = false;
  let noCodegraph = false;
  let fix = false;
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") {
      if (i + 1 >= argv.length) throw new Error("Falta el valor de --root.");
      root = path.resolve(argv[++i]);
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--no-fetch") {
      noFetch = true;
    } else if (arg === "--no-codegraph") {
      noCodegraph = true;
    } else if (arg === "--fix") {
      fix = true;
    } else if (arg.startsWith("--")) {
      throw new Error(`Opción no reconocida: ${arg}\n${USAGE}`);
    } else {
      positional.push(arg);
    }
  }

  const [action, arg1, arg2] = positional;
  if (action === "link" || action === "unlink") {
    if (fix || !arg1 || positional.length > 2) throw new Error(USAGE);
    return { action, worktree: path.resolve(arg1), root, strict };
  }
  if (action === "open") {
    if (fix) {
      if (!arg1 || arg2 !== undefined || positional.length > 2) throw new Error(USAGE);
      return { action, fix: true, topic: arg1, root, dryRun, noFetch, noCodegraph };
    }
    if (!arg1 || !arg2 || positional.length > 3) throw new Error(USAGE);
    return { action, change: arg1, block: arg2, root, dryRun, noFetch, noCodegraph };
  }
  if (action === "close") {
    if (fix) {
      if (!arg1 || arg2 !== undefined || positional.length > 2) throw new Error(USAGE);
      return { action, fix: true, topic: arg1, root, dryRun, noFetch, noCodegraph };
    }
    if (!arg1 || positional.length > 3) throw new Error(USAGE);
    return { action, change: arg1, block: arg2 ?? null, root, dryRun, noFetch, noCodegraph };
  }
  throw new Error(USAGE);
}

const DEFAULT_AUTOMATION = {
  openPr: "ask",
  merge: "ask",
  pauseAfterHard: true,
  ambiguity: "fail",
  domainCollision: "stop",
};

function loadHarnessConfig(root) {
  const configPath = path.join(root, "harness.config.json");
  if (!fs.existsSync(configPath)) {
    return {
      sharedDirs: [],
      mainBranch: "main",
      changesDir: "openspec/changes",
      automation: { ...DEFAULT_AUTOMATION },
    };
  }
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const entries = Array.isArray(parsed?.worktree?.sharedDirs) ? parsed.worktree.sharedDirs : [];
  const sharedDirs = entries.map((entry) =>
    typeof entry === "string" ? { dir: entry, lockfile: null } : entry,
  );
  const mainBranch = parsed?.docs?.mainBranch || "main";
  const changesDir = parsed?.docs?.changesDir || "openspec/changes";
  const automation = {
    ...DEFAULT_AUTOMATION,
    ...(parsed?.automation ?? {}),
  };
  return { sharedDirs, mainBranch, changesDir, automation };
}

function normalizedFileHash(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const normalized = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  return createHash("sha256").update(normalized).digest("hex");
}

function lstatOrNull(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function safeRealpath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function samePath(a, b) {
  const ra = safeRealpath(a);
  const rb = safeRealpath(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isInsidePath(childPath, parentPath) {
  const rc = safeRealpath(childPath);
  const rp = safeRealpath(parentPath);
  const normChild = process.platform === "win32" ? rc.toLowerCase() : rc;
  const normParent = process.platform === "win32" ? rp.toLowerCase() : rp;
  const prefix = normParent.endsWith(path.sep) ? normParent : normParent + path.sep;
  return normChild === normParent || normChild.startsWith(prefix);
}

function ensureDistinctWorktree(root, worktree, requireExists) {
  const rootReal = safeRealpath(root);
  if (!fs.existsSync(worktree)) {
    if (requireExists) {
      throw new Error(`No existe el directorio de worktree: ${worktree}`);
    }
    if (samePath(worktree, root) || samePath(worktree, rootReal)) {
      throw new Error("La ruta del worktree no puede ser el árbol principal.");
    }
    return false;
  }
  if (samePath(worktree, rootReal)) {
    throw new Error("La ruta del worktree no puede ser el árbol principal.");
  }
  return true;
}

function linkSharedDirs(root, worktree, sharedDirs, { strict = false } = {}) {
  ensureDistinctWorktree(root, worktree, true);
  if (sharedDirs.length === 0) {
    console.log("SKIP (sin worktree.sharedDirs en harness.config.json)");
    return;
  }

  for (const { dir, lockfile } of sharedDirs) {
    const srcDir = path.resolve(root, dir);
    const dstDir = path.resolve(worktree, dir);

    if (!fs.existsSync(srcDir)) {
      const msg = `${dir} (no existe en el árbol principal: instala dependencias en la raíz primero)`;
      if (strict) throw new Error(`No se pudo enlazar ${msg}`);
      console.log(`SKIP ${msg}`);
      continue;
    }

    if (lockfile) {
      const rootHash = normalizedFileHash(path.resolve(root, lockfile));
      const wtHash = normalizedFileHash(path.resolve(worktree, lockfile));
      if (!rootHash || !wtHash || rootHash !== wtHash) {
        const msg = `${dir} (${lockfile} difiere o falta respecto al árbol principal)`;
        if (strict) throw new Error(`No se pudo enlazar ${msg}`);
        console.log(`SKIP ${msg}`);
        continue;
      }
    }

    const existing = lstatOrNull(dstDir);
    if (existing) {
      if (existing.isSymbolicLink()) {
        try {
          if (samePath(dstDir, srcDir)) {
            console.log(`OK ${dir} (ya enlazado)`);
            continue;
          }
        } catch {
          // Enlace roto: se reemplaza abajo.
        }
        fs.unlinkSync(dstDir);
      } else {
        const msg = `${dir} (ya existe directorio propio en el worktree)`;
        if (strict) throw new Error(`No se pudo enlazar ${msg}`);
        console.log(`SKIP ${msg}`);
        continue;
      }
    }

    fs.mkdirSync(path.dirname(dstDir), { recursive: true });
    fs.symlinkSync(srcDir, dstDir, "junction");
    console.log(`LINK ${dir} -> ${srcDir}`);
  }
}

// `git status --porcelain` muestra como no versionado un symlink de sharedDirs
// cuando .gitignore usa el patrón de directorio (`node_modules/`) y Git no lo
// considera directorio (POSIX). Ese enlace gestionado no ensucia el worktree.
function dirtyEntriesIgnoringSharedLinks(worktree, sharedDirs) {
  const raw = gitMust(worktree, ["status", "--porcelain"], "estado del worktree");
  const lines = raw.split("\n").filter(Boolean);
  if (lines.length === 0) return [];
  const shared = new Set(
    sharedDirs.map(({ dir }) => String(dir).replace(/\\/g, "/").replace(/\/+$/, "")),
  );
  return lines.filter((line) => {
    const rel = line
      .slice(3)
      .trim()
      .replace(/^"|"$/g, "")
      .replace(/\\/g, "/");
    if (!shared.has(rel)) return true;
    const st = lstatOrNull(path.join(worktree, rel));
    return !(st && st.isSymbolicLink());
  });
}

function uninitCodeGraphIfPresent(worktree) {
  const cgDir = path.join(worktree, ".codegraph");
  if (!fs.existsSync(cgDir)) return;
  const res = spawnSync("codegraph", ["uninit", "--force", "."], {
    cwd: worktree,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  try {
    if (fs.existsSync(cgDir)) {
      fs.rmSync(cgDir, { recursive: true, force: true });
    }
    console.log(res.status === 0 ? "UNINIT .codegraph" : "CLEAN .codegraph");
  } catch {
    console.log(
      "WARN .codegraph sigue en uso (ejecuta `codegraph daemons` si bloquea el borrado)",
    );
  }
}

function unlinkSharedDirs(root, worktree, sharedDirs) {
  const exists = ensureDistinctWorktree(root, worktree, false);
  if (!exists) {
    console.log(`OK (${worktree} ya no existe)`);
    return;
  }

  uninitCodeGraphIfPresent(worktree);

  for (const { dir } of sharedDirs) {
    const dstDir = path.resolve(worktree, dir);
    const stat = lstatOrNull(dstDir);
    if (!stat) {
      console.log(`OK ${dir} (ausente)`);
      continue;
    }
    if (!stat.isSymbolicLink()) {
      console.log(`KEEP ${dir} (directorio real, no es enlace)`);
      continue;
    }
    fs.unlinkSync(dstDir);
    console.log(`UNLINK ${dir}`);
  }
}

// Comprueba recursivamente que no quede ningún enlace simbólico/junction dentro del
// worktree antes de borrarlo (ni declarados en sharedDirs ni creados a mano).
function findRemainingSymlinks(dir, relBase = "") {
  const found = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const st = lstatOrNull(full);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      found.push(rel);
    } else if (st.isDirectory()) {
      found.push(...findRemainingSymlinks(full, rel));
    }
  }
  return found;
}

function findRemainingFiles(dir, relBase = "") {
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    // `.codegraph` es caché de herramienta, no trabajo del carril: un daemon
    // vivo puede mantenerla bloqueada y no debe impedir retirar un carril ya
    // mergeado (la carpeta se reintenta en el próximo open/close).
    if (!relBase && entry.name === ".codegraph") continue;
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const st = lstatOrNull(full);
    if (!st) continue;
    if (st.isDirectory() && !st.isSymbolicLink()) {
      files.push(...findRemainingFiles(full, rel));
    } else {
      files.push(rel);
    }
  }
  return files;
}

// Windows: un watcher vivo (CodeGraph, editor, servidor) puede mantener el handle
// de una carpeta de carril ya mergeada aunque esté vacía. Se tolera solo un error
// de bloqueo y solo si no queda ningún fichero real dentro; el resto de fallos
// (permisos, ficheros sin registrar, enlaces) siguen abortando.
const LOCK_ERROR_CODES = /^(EBUSY|EPERM|EACCES|ENOTEMPTY)$/;
const LOCK_ERROR_HINTS = /device or resource busy|resource busy or locked|invalid argument/i;

function canIgnoreLockedEmptyDir(wtPath, error) {
  const code = typeof error?.code === "string" ? error.code : "";
  const message = String(error?.message ?? error ?? "");
  if (!LOCK_ERROR_CODES.test(code) && !LOCK_ERROR_HINTS.test(message)) return false;
  if (!fs.existsSync(wtPath)) return true;
  try {
    return findRemainingFiles(wtPath).length === 0;
  } catch {
    return false;
  }
}

// --- Daemon de CodeGraph por carril -----------------------------------------
// En Windows el daemon que CodeGraph arranca dentro de un carril mantiene la
// carpeta abierta y `git worktree remove` falla con "Invalid argument" /
// "Device or resource busy". Antes de retirar el carril se detienen TODOS los
// daemons cuya ruta es el worktree o un fichero directamente contenido en él
// (nunca el del árbol principal, el de un hermano ni el de otro carril) y se
// reintenta la retirada. Todo error de la consulta o de la parada se ignora con
// aviso: nunca bloquea el cierre.

export const REMOVE_LANE_ATTEMPTS = 3;
const REMOVE_LANE_DELAY_MS = 300;

function sleepSync(ms) {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Sin SharedArrayBuffer disponible: se reintenta sin espera.
  }
}

// `codegraph daemons` imprime una línea por daemon con el formato
// `pid <pid>  v<versión>  up <uptime>  <ruta>`.
export function parseCodegraphDaemons(output) {
  const daemons = [];
  for (const rawLine of String(output ?? "").split(/\r?\n/)) {
    const m = /^\s*pid\s+(\d+)\s+(.*)$/i.exec(rawLine);
    if (!m) continue;
    const pid = Number(m[1]);
    const pathMatch = /(?:^|\s)((?:[A-Za-z]:[\\/]|\/|\\\\)[^\n]*)$/.exec(m[2]);
    if (!pid || !pathMatch) continue;
    daemons.push({ pid, path: pathMatch[1].trim() });
  }
  return daemons;
}

function normalizeDaemonPath(value, platform) {
  const trimmed = String(value ?? "")
    .trim()
    .replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  return platform === "win32" ? trimmed.toLowerCase().replace(/\//g, "\\") : trimmed;
}

function daemonParentPath(value, platform) {
  const normalized = normalizeDaemonPath(value, platform);
  const sep = platform === "win32" ? "\\" : "/";
  const index = normalized.lastIndexOf(sep);
  // `index <= 0` cubre la raíz y las rutas sin separador.
  return index <= 0 ? "" : normalized.slice(0, index);
}

export function findDaemonPids(daemons, worktreePath, platform = process.platform) {
  const target = normalizeDaemonPath(worktreePath, platform);
  if (!target) return [];
  return daemons
    .filter((d) => {
      const reported = normalizeDaemonPath(d.path, platform);
      return reported === target || daemonParentPath(d.path, platform) === target;
    })
    .map((d) => d.pid);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export function stopCodegraphDaemonForPath({
  worktreePath,
  rootPath,
  exec = spawnSync,
  platform = process.platform,
  commandExists = hasCommand,
  log = console.log,
}) {
  // `rootPath` es obligatorio: sin él no puede garantizarse que no se detenga el
  // daemon del árbol principal.
  if (!rootPath) {
    throw new Error("stopCodegraphDaemonForPath requiere rootPath para proteger el árbol principal.");
  }
  if (!worktreePath) return [];
  // Nunca se detiene el daemon del árbol principal: si la ruta a retirar es la
  // raíz, se conserva (protege el índice de la sesión principal).
  if (samePath(worktreePath, rootPath)) return [];
  if (!commandExists("codegraph")) return [];
  let res;
  try {
    res = exec("codegraph", ["daemons"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      shell: platform === "win32",
    });
  } catch (error) {
    log(
      `WARN no se pudo consultar \`codegraph daemons\`: ${errorMessage(error)}; se continúa sin detener el daemon`,
    );
    return [];
  }
  if (res?.error?.code === "ENOENT") return [];
  if (!res || res.status !== 0) {
    log("WARN no se pudo consultar `codegraph daemons`; se continúa sin detener el daemon");
    return [];
  }
  const pids = findDaemonPids(parseCodegraphDaemons(res.stdout), worktreePath, platform);
  const stopped = [];
  for (const pid of pids) {
    let kill;
    try {
      kill =
        platform === "win32"
          ? exec("taskkill", ["/PID", String(pid), "/F"], {
              encoding: "utf8",
              stdio: "ignore",
              shell: true,
            })
          : exec("kill", ["-TERM", String(pid)], { encoding: "utf8", stdio: "ignore" });
    } catch (error) {
      log(
        `WARN no se pudo detener el daemon de CodeGraph (pid ${pid}): ${errorMessage(error)}; se continúa`,
      );
      continue;
    }
    if (!kill || kill.status !== 0) {
      log(`WARN no se pudo detener el daemon de CodeGraph (pid ${pid}); se continúa`);
      continue;
    }
    log(`STOP .codegraph daemon (pid ${pid})`);
    stopped.push(pid);
  }
  return stopped;
}

// Retira la carpeta de un carril deteniendo antes su daemon y reintentando un
// número acotado de veces. Un error que no sea de bloqueo (permisos, ficheros
// sin registrar) sigue abortando; si tras los reintentos la carpeta está vacía
// pero bloqueada, se avisa y se deja para el próximo open/close.
export function removeLanePathWithRetry({
  wtPath,
  root,
  remove,
  stopDaemon = ({ worktreePath, rootPath }) =>
    stopCodegraphDaemonForPath({ worktreePath, rootPath }),
  attempts = REMOVE_LANE_ATTEMPTS,
  delayMs = REMOVE_LANE_DELAY_MS,
  sleep = sleepSync,
  log = console.log,
}) {
  stopDaemon({ worktreePath: wtPath, rootPath: root });
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      remove();
      return true;
    } catch (error) {
      // El clasificador decide primero: un error no bloqueante aborta aunque la
      // carpeta ya no exista; un bloqueo con la carpeta ya retirada es éxito.
      if (!canIgnoreLockedEmptyDir(wtPath, error)) throw error;
      if (!fs.existsSync(wtPath)) return true;
      lastError = error;
      if (attempt < attempts) sleep(delayMs);
    }
  }
  if (lastError) {
    log(
      `WARN no se pudo borrar ${wtPath} (carpeta vacía bloqueada); se reintentará en el próximo open/close`,
    );
    return false;
  }
  return true;
}

// Rollback de `open`: detiene best-effort el daemon del carril antes de retirar
// su worktree. Una excepción de la parada se avisa y nunca impide la retirada.
export function rollbackLaneWorktree({
  wtPath,
  root,
  stopDaemon = ({ worktreePath, rootPath }) =>
    stopCodegraphDaemonForPath({ worktreePath, rootPath }),
  remove,
  log = console.log,
}) {
  try {
    stopDaemon({ worktreePath: wtPath, rootPath: root });
  } catch (error) {
    log(
      `WARN no se pudo detener el daemon de CodeGraph al revertir el carril: ${errorMessage(error)}`,
    );
  }
  return remove();
}

function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function gitMust(cwd, args, contextMsg) {
  const res = git(cwd, args);
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim();
    throw new Error(`${contextMsg}${detail ? `: ${detail}` : ""}`);
  }
  return (res.stdout ?? "").trim();
}

function hasCommand(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(probe, [cmd], { encoding: "utf8", stdio: "ignore" });
  return res.status === 0;
}

function assertMainRepositoryRoot(root) {
  if (!fs.existsSync(root)) {
    throw new Error(`No existe la raíz indicada: ${root}`);
  }
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) {
    throw new Error(`No es un repositorio git válido: ${root}`);
  }
  const topPath = top.stdout.trim();
  if (!samePath(topPath, root)) {
    throw new Error(`La ruta ${root} no es la raíz del repositorio (${topPath}).`);
  }
  const gitDir = path.resolve(root, gitMust(root, ["rev-parse", "--git-dir"], "git-dir"));
  const commonDir = path.resolve(
    root,
    gitMust(root, ["rev-parse", "--git-common-dir"], "git-common-dir"),
  );
  if (!samePath(gitDir, commonDir)) {
    throw new Error(
      `La ruta ${root} es un worktree secundario, no el árbol principal (${path.dirname(commonDir)}).`,
    );
  }
}

function validateChangeArg(change) {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(change)) {
    throw new Error(`Nombre de cambio inválido: "${change}".`);
  }
}

function validateLaneArgs(change, block) {
  validateChangeArg(change);
  if (!/^\d+$/.test(String(block)) || Number(block) < 1) {
    throw new Error(`Número de bloque inválido: "${block}".`);
  }
  return Number(block);
}

function validateFixTopic(topic) {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(String(topic ?? ""))) {
    throw new Error(`Tema de corrección inválido: "${topic}".`);
  }
  return topic;
}

function hasOriginRemote(root) {
  const res = git(root, ["remote", "get-url", "origin"]);
  return res.status === 0 && Boolean(res.stdout.trim());
}

function refExists(root, ref) {
  return git(root, ["show-ref", "--verify", "--quiet", ref]).status === 0;
}

function listBranches(root) {
  const out = gitMust(root, ["branch", "--format=%(refname:short)"], "listar ramas");
  return out.split("\n").map((s) => s.trim()).filter(Boolean);
}

function listMergedBranches(root, baseRef) {
  const out = gitMust(
    root,
    ["branch", "--merged", baseRef, "--format=%(refname:short)"],
    `listar ramas mergeadas en ${baseRef}`,
  );
  return out.split("\n").map((s) => s.trim()).filter(Boolean);
}

function listWorktrees(root) {
  const out = gitMust(root, ["worktree", "list", "--porcelain"], "listar worktrees");
  const byBranch = new Map();
  const paths = [];
  let current = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = line.slice("worktree ".length).trim();
      paths.push(current);
    } else if (line.startsWith("branch ") && current) {
      const branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      byBranch.set(branch, current);
    }
  }
  return { byBranch, paths };
}

// Reutiliza el lector compartido: una sola interpretación de Hallazgos y
// Revisiones para `/estado` y para la apertura de carriles. Falla cerrada ante
// tabla ilegible, hallazgos «Ahora» o correcciones pendientes de re-revisión.
function assertArtifactGateOpen(root, changesDir, change, { afterUpdate = false, allowMissing = false } = {}) {
  const tasksPath = path.join(root, changesDir, change, "tasks.md");
  if (!fs.existsSync(tasksPath)) {
    if (allowMissing) return false;
    throw new Error(
      `No existe ${path.relative(root, tasksPath)}${afterUpdate ? " tras actualizar la base" : ""}.`,
    );
  }
  const gate = readArtifactGate(fs.readFileSync(tasksPath, "utf8"));
  const suffix = afterUpdate ? " (tras actualizar la base)" : "";
  if (gate.state === "invalid") {
    throw new Error(
      `La puerta de artefactos de "${change}" no puede evaluarse: tabla de hallazgos ilegible (${gate.findings.problem ?? "no permite identificar alcance y disposición"})${suffix}.`,
    );
  }
  if (gate.state === "blocked") {
    throw new Error(
      `La puerta de artefactos de "${change}" está bloqueada: hallazgos «Ahora» pendientes de corrección (${gate.findings.blockIds.join(", ")})${suffix}.`,
    );
  }
  if (gate.state === "pending-review") {
    throw new Error(
      `La puerta de artefactos de "${change}" exige re-revisión: hallazgos corregidos pendientes de revisión (${gate.findings.pendingIds.join(", ")})${suffix}.`,
    );
  }
  if (gate.state === "review-required") {
    throw new Error(
      `La revisión de artefactos de "${change}" no está en APROBADO; ejecuta /openspec-review ${change}${suffix}.`,
    );
  }
  return true;
}

function parseBlockDomains(tasksText, blockNum) {
  if (!tasksText) return [];
  const lines = tasksText.replace(/\r\n/g, "\n").split("\n");
  let inTarget = false;
  const domains = [];
  for (const rawLine of lines) {
    const b = /^##\s+(\d+)\.\s*(.+)$/.exec(rawLine);
    if (b) {
      inTarget = Number(b[1]) === blockNum;
      continue;
    }
    if (/^##\s+/.test(rawLine)) {
      if (inTarget) break;
      continue;
    }
    if (!inTarget || !rawLine.trim().startsWith(">")) continue;
    const content = rawLine.trim().replace(/^>\s*/, "");
    for (const segment of content.split(/\s*(?:·|\||;)\s*/)) {
      const m = /^dominios?:\s*(.+)$/i.exec(segment);
      if (!m) continue;
      for (const item of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
        domains.push(item);
      }
    }
  }
  return domains;
}

function listActiveRemoteLaneRefs(root, mainBranch) {
  const res = git(root, ["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin"]);
  if (res.status !== 0) return [];
  return (res.stdout ?? "")
    .split("\n")
    .map((s) => s.trim())
    .filter((ref) => ref.startsWith("origin/") && ref !== "origin/HEAD" && ref !== `origin/${mainBranch}`);
}

function findDomainCollisions({ root, change, blockNum, plan, branches, byBranch, targetBase, mainBranch, changesDir }) {
  const currentBlock = (plan.bloques ?? []).find((b) => b.numero === blockNum);
  const currentDomains = new Map();
  for (const d of currentBlock?.dominios ?? []) {
    const key = d.trim().toLowerCase();
    if (key) currentDomains.set(key, d.trim());
  }
  if (currentDomains.size === 0) return [];

  // Recoge carriles abiertos de OTROS cambios (locales y remotos sin copia local).
  const candidates = [];
  const seenBranch = new Set();
  const addCandidate = (branchShort, ref) => {
    const m = /^(?:feat|paralelo)\/([a-z0-9][a-z0-9-]*)-(\d+)$/i.exec(branchShort);
    if (!m) return;
    const otherChange = m[1];
    const otherBlock = Number(m[2]);
    if (otherChange === change) return;
    if (seenBranch.has(branchShort)) return;
    seenBranch.add(branchShort);
    // Solo carriles sin mergear en targetBase.
    const anc = git(root, ["merge-base", "--is-ancestor", ref, targetBase]);
    if (anc.status === 0) return;
    candidates.push({ otherChange, otherBlock, branchShort, ref });
  };

  for (const b of branches) addCandidate(b, b);
  for (const ref of listActiveRemoteLaneRefs(root, mainBranch)) {
    addCandidate(ref.slice("origin/".length), ref);
  }

  const normalizedChangesDir = changesDir.replace(/\\/g, "/");
  const collisions = [];
  for (const cand of candidates) {
    const wt = byBranch.get(cand.branchShort);
    let raw = null;
    if (wt) {
      const wtTasks = path.join(wt, changesDir, cand.otherChange, "tasks.md");
      if (fs.existsSync(wtTasks)) raw = fs.readFileSync(wtTasks, "utf8");
    }
    if (raw === null) {
      const show = git(root, ["show", `${cand.ref}:${normalizedChangesDir}/${cand.otherChange}/tasks.md`]);
      if (show.status === 0) raw = show.stdout;
    }
    if (raw === null) {
      const localTasks = path.join(root, changesDir, cand.otherChange, "tasks.md");
      if (fs.existsSync(localTasks)) raw = fs.readFileSync(localTasks, "utf8");
    }
    const otherDomains = parseBlockDomains(raw, cand.otherBlock);
    const shared = [];
    for (const d of otherDomains) {
      const key = d.trim().toLowerCase();
      if (currentDomains.has(key) && !shared.includes(currentDomains.get(key))) {
        shared.push(currentDomains.get(key));
      }
    }
    if (shared.length > 0) {
      collisions.push({
        change: cand.otherChange,
        block: cand.otherBlock,
        ref: cand.ref,
        domains: shared,
      });
    }
  }
  return collisions;
}

function openLane({ root, change, block, dryRun, noFetch, noCodegraph }) {
  const blockNum = validateLaneArgs(change, block);
  assertMainRepositoryRoot(root);
  const { sharedDirs, mainBranch, changesDir, automation } = loadHarnessConfig(root);

  if (!refExists(root, `refs/heads/${mainBranch}`)) {
    throw new Error(`La rama principal configurada ("${mainBranch}") no existe en el repositorio.`);
  }

  const rootStatus = gitMust(root, ["status", "--porcelain"], "estado de la raíz");
  if (rootStatus.length > 0) {
    throw new Error("El árbol principal tiene cambios sin commitear.");
  }

  const hasOrigin = hasOriginRemote(root);
  if (hasOrigin && !noFetch) {
    gitMust(root, ["fetch", "origin", mainBranch], `git fetch origin ${mainBranch}`);
  }

  // Puerta local antes de cualquier efecto sobre main (push, pull), sobre el
  // carril anterior (cierre) o sobre el nuevo (rama y worktree). El fetch solo
  // actualiza la referencia remota y no altera la traza evaluada. Si el cambio
  // aún no existe en esta copia (publicado solo en origin), no hay traza local
  // que validar: la revalidación posterior al pull decide.
  const localTracePresent = assertArtifactGateOpen(root, changesDir, change, { allowMissing: true });

  let baseUpdated = false;
  if (hasOrigin && refExists(root, `refs/remotes/origin/${mainBranch}`)) {
    const counts = gitMust(
      root,
      ["rev-list", "--left-right", "--count", `origin/${mainBranch}...${mainBranch}`],
      "comparar con origin",
    );
    const [behind, ahead] = counts.split(/\s+/).map(Number);
    if (ahead !== 0) {
      if (!localTracePresent) {
        throw new Error(
          `No existe ${path.relative(root, path.join(root, changesDir, change, "tasks.md"))}; actualiza ${mainBranch} desde origin antes de abrir el carril.`,
        );
      }
      const allowedPrefix = `${changesDir.replace(/\\/g, "/")}/${change}/`;
      const changedFiles =
        behind === 0
          ? gitMust(root, ["diff", "--name-only", `origin/${mainBranch}..${mainBranch}`], "diff con origin")
              .split("\n")
              .map((s) => s.trim().replace(/\\/g, "/"))
              .filter(Boolean)
          : [];
      const onlyApprovedChangeDocs =
        behind === 0 &&
        changedFiles.length > 0 &&
        changedFiles.every((file) => file.startsWith(allowedPrefix));
      if (!onlyApprovedChangeDocs) {
        throw new Error(
          `${mainBranch} no está en 0 0 respecto a origin/${mainBranch} (${behind} detrás, ${ahead} delante).`,
        );
      }
      if (dryRun) {
        console.log(`DRY-RUN push ${mainBranch} (solo ${allowedPrefix})`);
      } else {
        gitMust(root, ["push", "origin", mainBranch], `git push origin ${mainBranch}`);
        console.log(`PUSH ${mainBranch} (solo ${allowedPrefix})`);
      }
    }
    if (behind !== 0) {
      const currentBranch = git(root, ["symbolic-ref", "--short", "HEAD"]);
      if (currentBranch.status !== 0 || currentBranch.stdout.trim() !== mainBranch) {
        throw new Error(
          `${mainBranch} está ${behind} commits detrás de origin/${mainBranch}; cambia a ${mainBranch} o sincronízala.`,
        );
      }
      if (dryRun) {
        console.log(`DRY-RUN pull ${mainBranch} (ff-only)`);
      } else {
        gitMust(
          root,
          ["pull", "--ff-only", "origin", mainBranch],
          `git pull --ff-only origin ${mainBranch}`,
        );
        console.log(`PULL ${mainBranch} (ff-only)`);
        baseUpdated = true;
      }
    }
  }

  // La base ya se comprobó apta antes de actualizarla; la traza resultante debe
  // seguir siéndolo antes de tocar carriles anteriores o crear el nuevo.
  if (baseUpdated) assertArtifactGateOpen(root, changesDir, change, { afterUpdate: true });
  if (!baseUpdated && !localTracePresent) {
    throw new Error(`No existe ${path.relative(root, path.join(root, changesDir, change, "tasks.md"))}.`);
  }

  const docsSync = path.join(root, "scripts", "docs-sync.mjs");
  const planRes = spawnSync(process.execPath, [docsSync, "--plan", change], {
    cwd: root,
    encoding: "utf8",
  });
  if (planRes.status !== 0) {
    throw new Error((planRes.stderr || planRes.stdout || "Fallo en docs-sync --plan").trim());
  }
  const plan = JSON.parse(planRes.stdout);
  const blockTasks = plan.tareas.filter((t) => t.bloque === blockNum);
  if (blockTasks.length === 0) {
    throw new Error(`El cambio "${change}" no tiene tareas en el bloque ${blockNum}.`);
  }
  if (!blockTasks.some((t) => t.estado === "pendiente")) {
    throw new Error(`Todas las tareas del bloque ${blockNum} ya están hechas.`);
  }
  if (!plan.siguientes.some((t) => t.bloque === blockNum)) {
    throw new Error(`El bloque ${blockNum} no tiene tareas listas (revisa sus dependencias).`);
  }

  let branches = listBranches(root);
  const targetBase =
    hasOrigin && refExists(root, `refs/remotes/origin/${mainBranch}`)
      ? `origin/${mainBranch}`
      : mainBranch;
  const mergedBranches = listMergedBranches(root, targetBase);
  let { byBranch, paths: wtPaths } = listWorktrees(root);

  const prevBlocks = [
    ...new Set(plan.tareas.map((t) => t.bloque).filter((b) => Number.isFinite(b) && b < blockNum)),
  ].sort((a, b) => a - b);
  for (const prev of prevBlocks) {
    const prevTasks = plan.tareas.filter((t) => t.bloque === prev);
    if (prevTasks.some((t) => t.estado !== "hecha")) {
      throw new Error(`El bloque anterior (${prev}) aún tiene tareas pendientes.`);
    }
    const prevCandidates = [`feat/${change}-${prev}`, `paralelo/${change}-${prev}`];
    for (const prevBranch of prevCandidates) {
      if (branches.includes(prevBranch) && !mergedBranches.includes(prevBranch)) {
        throw new Error(`El bloque ${prev} (${prevBranch}) aún no está mergeado en ${mainBranch}.`);
      }
    }
    const prevWtPath = path.resolve(root, "paralelo", `${change}-${prev}`);
    const hasPrevLane =
      prevCandidates.some((b) => branches.includes(b) || byBranch.has(b)) ||
      wtPaths.some((p) => samePath(p, prevWtPath)) ||
      fs.existsSync(prevWtPath);
    if (hasPrevLane) {
      // Cierra automáticamente el carril anterior ya mergeado (con todas las
      // comprobaciones de limpieza, PR cerrada y cero junctions vivos).
      closeLane({ root, change, block: prev, dryRun, noFetch, skipFetch: true });
      branches = listBranches(root);
      ({ byBranch, paths: wtPaths } = listWorktrees(root));
    }
  }

  const branchName = `feat/${change}-${blockNum}`;
  const altBranch = `paralelo/${change}-${blockNum}`;
  const wtPath = path.resolve(root, "paralelo", `${change}-${blockNum}`);
  if (
    branches.includes(branchName) ||
    branches.includes(altBranch) ||
    wtPaths.some((p) => samePath(p, wtPath)) ||
    fs.existsSync(wtPath)
  ) {
    throw new Error(
      `El carril ${branchName} o ${wtPath} ya existe; usa /coordinar ${change} ${blockNum}.`,
    );
  }

  // Un carril abierto en otro clon deja la rama en origin. No la pises: el push
  // fallaría después de implementar y el coste sería mayor que comprobarlo ahora.
  if (hasOrigin) {
    const remoteHead = git(root, ["ls-remote", "--heads", "origin", branchName]);
    if (remoteHead.status === 0 && remoteHead.stdout.trim()) {
      throw new Error(
        `La rama ${branchName} ya existe en origin; puede ser de otro usuario. Revisa su PR o bórrala antes de abrir el carril.`,
      );
    }
    if (hasCommand("gh")) {
      const prRes = spawnSync(
        "gh",
        ["pr", "list", "--head", branchName, "--state", "open", "--json", "number"],
        { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
      if (prRes.status === 0) {
        try {
          const prs = JSON.parse(prRes.stdout);
          if (Array.isArray(prs) && prs.length > 0) {
            throw new Error(`Ya hay una PR abierta (#${prs[0].number}) para ${branchName}.`);
          }
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Ya hay una PR")) throw err;
        }
      }
    }
  }

  const collisions = findDomainCollisions({
    root,
    change,
    blockNum,
    plan,
    branches,
    byBranch,
    targetBase,
    mainBranch,
    changesDir,
  });
  if (collisions.length > 0) {
    const summary = collisions
      .map((c) => `${c.change} bloque ${c.block} (${c.ref}): ${c.domains.join(", ")}`)
      .join("; ");
    if (automation.domainCollision === "warn") {
      console.log(`WARN colisión de dominios con ${summary}`);
    } else {
      throw new Error(
        `Colisión de dominios con ${summary}. Espera al merge de ese carril o cambia automation.domainCollision a "warn".`,
      );
    }
  }

  if (dryRun) {
    console.log(`DRY-RUN open ${branchName} -> ${wtPath} (base ${mainBranch})`);
    return;
  }

  gitMust(root, ["worktree", "add", wtPath, "-b", branchName, mainBranch], "git worktree add");

  try {
    linkSharedDirs(root, wtPath, sharedDirs, { strict: true });

    if (!noCodegraph && hasCommand("codegraph")) {
      const cg = spawnSync("codegraph", ["init", ".", "--yes"], {
        cwd: wtPath,
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      if (cg.status !== 0) {
        throw new Error(`codegraph init falló: ${(cg.stderr || cg.stdout || "").trim()}`);
      }
      console.log("INDEX .codegraph");
    }

    const wtDirty = dirtyEntriesIgnoringSharedLinks(wtPath, sharedDirs);
    if (wtDirty.length > 0) {
      throw new Error(`El worktree recién creado no está limpio:\n${wtDirty.join("\n")}`);
    }
  } catch (err) {
    try {
      unlinkSharedDirs(root, wtPath, sharedDirs);
    } catch {
      // Continúa el rollback aunque falle unlink parcial.
    }
    // El daemon del carril recién creado mantiene la carpeta abierta en Windows
    // y `git worktree remove --force` fallaría. Se detiene SOLO el de esta ruta
    // (nunca el de la raíz); si la parada lanza, se avisa y el rollback sigue.
    rollbackLaneWorktree({
      wtPath,
      root,
      remove: () => git(root, ["worktree", "remove", "--force", wtPath]),
    });
    git(root, ["worktree", "prune"]);
    git(root, ["branch", "-D", branchName]);
    try {
      if (fs.existsSync(wtPath) && findRemainingSymlinks(wtPath).length === 0) {
        fs.rmSync(wtPath, { recursive: true, force: true });
      }
    } catch {
      // Si el SO retiene el directorio, la rama y el registro ya se revirtieron.
    }
    throw new Error(
      `Apertura abortada (rollback completado): ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  console.log(`OPEN ${branchName} -> ${wtPath}`);
}

function closeLane({ root, change, block, dryRun, noFetch, skipFetch = false }) {
  const blockNum = validateLaneArgs(change, block);
  assertMainRepositoryRoot(root);
  const { sharedDirs, mainBranch } = loadHarnessConfig(root);

  if (!refExists(root, `refs/heads/${mainBranch}`)) {
    throw new Error(`La rama principal configurada ("${mainBranch}") no existe en el repositorio.`);
  }

  const branches = listBranches(root);
  const { byBranch, paths: wtPaths } = listWorktrees(root);
  const candidates = [`feat/${change}-${blockNum}`, `paralelo/${change}-${blockNum}`];
  const branchName = candidates.find((b) => branches.includes(b)) ?? candidates[0];
  const branchExists = branches.includes(branchName);

  const expectedWtPath = path.resolve(root, "paralelo", `${change}-${blockNum}`);
  const registeredWtPath =
    byBranch.get(branchName) ?? wtPaths.find((p) => samePath(p, expectedWtPath)) ?? null;
  const wtPath = registeredWtPath ?? expectedWtPath;
  const wtExistsOnDisk = fs.existsSync(wtPath);

  if (!branchExists && !registeredWtPath && !wtExistsOnDisk) {
    throw new Error(`No existe carril ni worktree abierto para ${change} bloque ${blockNum}.`);
  }

  if (wtExistsOnDisk && isInsidePath(process.cwd(), wtPath)) {
    throw new Error(
      `La sesión está dentro del worktree (${wtPath}); mueve la sesión a la raíz (${root}) antes de cerrarlo.`,
    );
  }

  const hasOrigin = hasOriginRemote(root);
  if (hasOrigin && !noFetch && !skipFetch) {
    gitMust(root, ["fetch", "origin", mainBranch], `git fetch origin ${mainBranch}`);
  }
  const targetBase =
    hasOrigin && refExists(root, `refs/remotes/origin/${mainBranch}`)
      ? `origin/${mainBranch}`
      : mainBranch;

  if (branchExists) {
    const anc = git(root, ["merge-base", "--is-ancestor", branchName, targetBase]);
    if (anc.status !== 0) {
      throw new Error(
        `La rama ${branchName} no es ancestro de ${targetBase} (está sin mergear o se usó squash, prohibido por el contrato).`,
      );
    }
  }

  if (registeredWtPath && fs.existsSync(registeredWtPath)) {
    const wtDirty = gitMust(registeredWtPath, ["status", "--porcelain"], "estado del worktree");
    if (wtDirty.length > 0) {
      throw new Error(`El worktree ${registeredWtPath} tiene cambios sin commitear.`);
    }
    const wtAnc = git(registeredWtPath, ["merge-base", "--is-ancestor", "HEAD", targetBase]);
    if (wtAnc.status !== 0) {
      throw new Error(`El worktree ${registeredWtPath} contiene commits que no están en ${targetBase}.`);
    }
  }

  if (hasOrigin && !noFetch && hasCommand("gh")) {
    const prRes = spawnSync(
      "gh",
      ["pr", "list", "--head", branchName, "--state", "open", "--json", "number"],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    if (prRes.status === 0) {
      try {
        const prs = JSON.parse(prRes.stdout);
        if (Array.isArray(prs) && prs.length > 0) {
          throw new Error(`Queda la PR #${prs[0].number} abierta para ${branchName}.`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Queda la PR")) throw err;
      }
    }
  }

  if (dryRun) {
    console.log(`DRY-RUN close ${branchName} (${wtPath})`);
    return;
  }

  if (wtExistsOnDisk) {
    unlinkSharedDirs(root, wtPath, sharedDirs);
    const remainingLinks = findRemainingSymlinks(wtPath);
    if (remainingLinks.length > 0) {
      throw new Error(
        `ABORT: quedan enlaces simbólicos/junctions activos en el worktree (${remainingLinks.join(", ")}); se cancela el borrado para proteger el árbol principal.`,
      );
    }

    if (registeredWtPath) {
      // Windows: un watcher vivo puede impedir borrar la carpeta aunque el
      // worktree ya esté desregistrado y no quede nada propio dentro. Se detiene
      // el daemon de CodeGraph de ESTA ruta (nunca el de la raíz) y se reintenta;
      // si sigue bloqueada, no bloquea el carril siguiente (la carpeta huérfana
      // se reintenta en el próximo open/close).
      removeLanePathWithRetry({
        wtPath,
        root,
        remove: () =>
          gitMust(root, ["worktree", "remove", registeredWtPath], "git worktree remove"),
      });
    } else {
      const remainingFiles = findRemainingFiles(wtPath);
      if (remainingFiles.length > 0) {
        throw new Error(
          `El directorio huérfano ${wtPath} contiene ficheros sin registrar (${remainingFiles.slice(0, 5).join(", ")}); revísalo manualmente.`,
        );
      }
      removeLanePathWithRetry({
        wtPath,
        root,
        remove: () => fs.rmSync(wtPath, { recursive: true, force: true }),
      });
    }
  }

  git(root, ["worktree", "prune"]);

  // Actualiza la rama principal local si la sesión está en ella y el árbol está
  // limpio. El borrado de la rama no depende de esto: el ancestro ya se comprobó
  // contra origin/<mainBranch> (o contra la rama local si no hay remoto).
  if (hasOrigin && !noFetch && refExists(root, `refs/remotes/origin/${mainBranch}`)) {
    const currentBranch = git(root, ["symbolic-ref", "--short", "HEAD"]);
    const rootClean = gitMust(root, ["status", "--porcelain"], "estado raíz").length === 0;
    if (currentBranch.status === 0 && currentBranch.stdout.trim() === mainBranch && rootClean) {
      gitMust(root, ["pull", "--ff-only", "origin", mainBranch], `git pull --ff-only origin ${mainBranch}`);
    }
  }

  if (branchExists) {
    // `-d` depende de HEAD/upstream y puede negarse si la sesión está en otra
    // rama; el ancestro ya se verificó arriba, así que `-D` es seguro.
    gitMust(root, ["branch", "-D", branchName], `git branch -D ${branchName}`);
  }

  console.log(`CLOSE ${branchName}`);
}

// --- Marcha rápida (`--fix <tema>`) -----------------------------------------
// No exige artefactos OpenSpec: solo un árbol principal limpio, la rama
// `fix/<tema>` y el worktree `paralelo/fix-<tema>`.

function openFixLane({ root, topic, dryRun, noFetch, noCodegraph }) {
  const fixTopic = validateFixTopic(topic);
  assertMainRepositoryRoot(root);
  const { sharedDirs, mainBranch } = loadHarnessConfig(root);

  if (!refExists(root, `refs/heads/${mainBranch}`)) {
    throw new Error(`La rama principal configurada ("${mainBranch}") no existe en el repositorio.`);
  }

  const rootStatus = gitMust(root, ["status", "--porcelain"], "estado de la raíz");
  if (rootStatus.length > 0) {
    throw new Error("El árbol principal tiene cambios sin commitear.");
  }

  const hasOrigin = hasOriginRemote(root);
  if (hasOrigin && !noFetch) {
    gitMust(root, ["fetch", "origin", mainBranch], `git fetch origin ${mainBranch}`);
  }

  if (hasOrigin && refExists(root, `refs/remotes/origin/${mainBranch}`)) {
    const counts = gitMust(
      root,
      ["rev-list", "--left-right", "--count", `origin/${mainBranch}...${mainBranch}`],
      "comparar con origin",
    );
    const [behind, ahead] = counts.split(/\s+/).map(Number);
    if (ahead !== 0) {
      throw new Error(
        `${mainBranch} no está en 0 0 respecto a origin/${mainBranch} (${behind} detrás, ${ahead} delante).`,
      );
    }
    if (behind !== 0) {
      const currentBranch = git(root, ["symbolic-ref", "--short", "HEAD"]);
      if (currentBranch.status !== 0 || currentBranch.stdout.trim() !== mainBranch) {
        throw new Error(
          `${mainBranch} está ${behind} commits detrás de origin/${mainBranch}; cambia a ${mainBranch} o sincronízala.`,
        );
      }
      if (dryRun) {
        console.log(`DRY-RUN pull ${mainBranch} (ff-only)`);
      } else {
        gitMust(
          root,
          ["pull", "--ff-only", "origin", mainBranch],
          `git pull --ff-only origin ${mainBranch}`,
        );
        console.log(`PULL ${mainBranch} (ff-only)`);
      }
    }
  }

  const branchName = `fix/${fixTopic}`;
  const wtPath = path.resolve(root, "paralelo", `fix-${fixTopic}`);
  const branches = listBranches(root);
  const { paths: wtPaths } = listWorktrees(root);
  if (
    branches.includes(branchName) ||
    wtPaths.some((p) => samePath(p, wtPath)) ||
    fs.existsSync(wtPath)
  ) {
    throw new Error(
      `El carril ${branchName} o ${wtPath} ya existe; usa /coordinar --fix ${fixTopic}.`,
    );
  }

  if (hasOrigin) {
    const remoteHead = git(root, ["ls-remote", "--heads", "origin", branchName]);
    if (remoteHead.status === 0 && remoteHead.stdout.trim()) {
      throw new Error(
        `La rama ${branchName} ya existe en origin; revisa su PR o bórrala antes de abrir el carril.`,
      );
    }
  }

  if (dryRun) {
    console.log(`DRY-RUN open ${branchName} -> ${wtPath} (base ${mainBranch})`);
    return;
  }

  gitMust(root, ["worktree", "add", wtPath, "-b", branchName, mainBranch], "git worktree add");

  try {
    linkSharedDirs(root, wtPath, sharedDirs, { strict: true });

    if (!noCodegraph && hasCommand("codegraph")) {
      const cg = spawnSync("codegraph", ["init", ".", "--yes"], {
        cwd: wtPath,
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      if (cg.status !== 0) {
        throw new Error(`codegraph init falló: ${(cg.stderr || cg.stdout || "").trim()}`);
      }
      console.log("INDEX .codegraph");
    }

    const wtDirty = dirtyEntriesIgnoringSharedLinks(wtPath, sharedDirs);
    if (wtDirty.length > 0) {
      throw new Error(`El worktree recién creado no está limpio:\n${wtDirty.join("\n")}`);
    }
  } catch (err) {
    try {
      unlinkSharedDirs(root, wtPath, sharedDirs);
    } catch {
      // Continúa el rollback aunque falle unlink parcial.
    }
    rollbackLaneWorktree({
      wtPath,
      root,
      remove: () => git(root, ["worktree", "remove", "--force", wtPath]),
    });
    git(root, ["worktree", "prune"]);
    git(root, ["branch", "-D", branchName]);
    try {
      if (fs.existsSync(wtPath) && findRemainingSymlinks(wtPath).length === 0) {
        fs.rmSync(wtPath, { recursive: true, force: true });
      }
    } catch {
      // Si el SO retiene el directorio, la rama y el registro ya se revirtieron.
    }
    throw new Error(
      `Apertura abortada (rollback completado): ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  console.log(`OPEN ${branchName} -> ${wtPath}`);
}

function closeFixLane({ root, topic, dryRun, noFetch }) {
  const fixTopic = validateFixTopic(topic);
  assertMainRepositoryRoot(root);
  const { sharedDirs, mainBranch } = loadHarnessConfig(root);

  if (!refExists(root, `refs/heads/${mainBranch}`)) {
    throw new Error(`La rama principal configurada ("${mainBranch}") no existe en el repositorio.`);
  }

  const branchName = `fix/${fixTopic}`;
  const branches = listBranches(root);
  const branchExists = branches.includes(branchName);
  const { byBranch, paths: wtPaths } = listWorktrees(root);
  const expectedWtPath = path.resolve(root, "paralelo", `fix-${fixTopic}`);
  const registeredWtPath =
    byBranch.get(branchName) ?? wtPaths.find((p) => samePath(p, expectedWtPath)) ?? null;
  const wtPath = registeredWtPath ?? expectedWtPath;
  const wtExistsOnDisk = fs.existsSync(wtPath);

  if (!branchExists && !registeredWtPath && !wtExistsOnDisk) {
    throw new Error(`No existe carril ni worktree abierto para fix/${fixTopic}.`);
  }
  if (wtExistsOnDisk && isInsidePath(process.cwd(), wtPath)) {
    throw new Error(
      `La sesión está dentro del worktree (${wtPath}); mueve la sesión a la raíz (${root}) antes de cerrarlo.`,
    );
  }

  const hasOrigin = hasOriginRemote(root);
  if (hasOrigin && !noFetch) {
    gitMust(root, ["fetch", "origin", mainBranch], `git fetch origin ${mainBranch}`);
  }

  const integrationRefs = [];
  if (refExists(root, `refs/heads/${mainBranch}`)) integrationRefs.push(mainBranch);
  if (refExists(root, `refs/remotes/origin/${mainBranch}`)) integrationRefs.push(`origin/${mainBranch}`);
  const integrationLabel = integrationRefs.join(" ni ") || mainBranch;

  if (branchExists) {
    const integrated = integrationRefs.some(
      (ref) => git(root, ["merge-base", "--is-ancestor", branchName, ref]).status === 0,
    );
    if (!integrated) {
      throw new Error(
        `La rama ${branchName} no está integrada en ${integrationLabel} (está sin mergear o se usó squash, prohibido por el contrato).`,
      );
    }
  }

  if (registeredWtPath && fs.existsSync(registeredWtPath)) {
    const wtDirty = gitMust(registeredWtPath, ["status", "--porcelain"], "estado del worktree");
    if (wtDirty.length > 0) {
      throw new Error(`El worktree ${registeredWtPath} tiene cambios sin commitear.`);
    }
    const wtIntegrated = integrationRefs.some(
      (ref) => git(registeredWtPath, ["merge-base", "--is-ancestor", "HEAD", ref]).status === 0,
    );
    if (!wtIntegrated) {
      throw new Error(
        `El worktree ${registeredWtPath} contiene commits que no están en ${integrationLabel}.`,
      );
    }
  }

  if (hasOrigin && !noFetch && hasCommand("gh")) {
    const prRes = spawnSync(
      "gh",
      ["pr", "list", "--head", branchName, "--state", "open", "--json", "number"],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    if (prRes.status === 0) {
      try {
        const prs = JSON.parse(prRes.stdout);
        if (Array.isArray(prs) && prs.length > 0) {
          throw new Error(`Queda la PR #${prs[0].number} abierta para ${branchName}.`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Queda la PR")) throw err;
      }
    }
  }

  if (dryRun) {
    console.log(`DRY-RUN close ${branchName} (${wtPath})`);
    return;
  }

  if (wtExistsOnDisk) {
    unlinkSharedDirs(root, wtPath, sharedDirs);
    const remainingLinks = findRemainingSymlinks(wtPath);
    if (remainingLinks.length > 0) {
      throw new Error(
        `ABORT: quedan enlaces simbólicos/junctions activos en el worktree (${remainingLinks.join(", ")}); se cancela el borrado para proteger el árbol principal.`,
      );
    }

    if (registeredWtPath) {
      removeLanePathWithRetry({
        wtPath,
        root,
        remove: () =>
          gitMust(root, ["worktree", "remove", registeredWtPath], "git worktree remove"),
      });
    } else {
      const remainingFiles = findRemainingFiles(wtPath);
      if (remainingFiles.length > 0) {
        throw new Error(
          `El directorio huérfano ${wtPath} contiene ficheros sin registrar (${remainingFiles.slice(0, 5).join(", ")}); revísalo manualmente.`,
        );
      }
      removeLanePathWithRetry({
        wtPath,
        root,
        remove: () => fs.rmSync(wtPath, { recursive: true, force: true }),
      });
    }
  }

  git(root, ["worktree", "prune"]);

  if (hasOrigin && !noFetch && refExists(root, `refs/remotes/origin/${mainBranch}`)) {
    const currentBranch = git(root, ["symbolic-ref", "--short", "HEAD"]);
    const rootClean = gitMust(root, ["status", "--porcelain"], "estado raíz").length === 0;
    if (currentBranch.status === 0 && currentBranch.stdout.trim() === mainBranch && rootClean) {
      gitMust(root, ["pull", "--ff-only", "origin", mainBranch], `git pull --ff-only origin ${mainBranch}`);
    }
  }

  if (branchExists) {
    gitMust(root, ["branch", "-D", branchName], `git branch -D ${branchName}`);
  }

  console.log(`CLOSE ${branchName}`);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function closeAllChangeLanes({ root, change, dryRun, noFetch }) {
  validateChangeArg(change);
  assertMainRepositoryRoot(root);
  const { mainBranch } = loadHarnessConfig(root);

  if (!refExists(root, `refs/heads/${mainBranch}`)) {
    throw new Error(`La rama principal configurada ("${mainBranch}") no existe en el repositorio.`);
  }

  const blocks = new Set();
  const branchRe = new RegExp(`^(?:feat|paralelo)/${escapeRegExp(change)}-(\\d+)$`);
  for (const branch of listBranches(root)) {
    const m = branchRe.exec(branch);
    if (m) blocks.add(Number(m[1]));
  }
  const dirRe = new RegExp(`^${escapeRegExp(change)}-(\\d+)$`);
  const paraleloRoot = path.join(root, "paralelo");
  if (fs.existsSync(paraleloRoot)) {
    for (const entry of fs.readdirSync(paraleloRoot, { withFileTypes: true })) {
      const m = dirRe.exec(entry.name);
      if (m) blocks.add(Number(m[1]));
    }
  }

  const ordered = [...blocks].sort((a, b) => a - b);
  if (ordered.length === 0) {
    console.log(`NOOP sin carriles abiertos para ${change}`);
    return;
  }

  const hasOrigin = hasOriginRemote(root);
  if (hasOrigin && !noFetch) {
    gitMust(root, ["fetch", "origin", mainBranch], `git fetch origin ${mainBranch}`);
  }

  for (const blockNum of ordered) {
    closeLane({ root, change, block: blockNum, dryRun, noFetch, skipFetch: true });
  }
}

function main(argv) {
  try {
    const parsed = parseArgs(argv);
    if (parsed.action === "link") {
      const { sharedDirs } = loadHarnessConfig(parsed.root);
      linkSharedDirs(parsed.root, parsed.worktree, sharedDirs, { strict: parsed.strict });
    } else if (parsed.action === "unlink") {
      const { sharedDirs } = loadHarnessConfig(parsed.root);
      unlinkSharedDirs(parsed.root, parsed.worktree, sharedDirs);
    } else if (parsed.action === "open") {
      if (parsed.fix) openFixLane(parsed);
      else openLane(parsed);
    } else if (parsed.fix) {
      closeFixLane(parsed);
    } else if (parsed.block === null) {
      closeAllChangeLanes(parsed);
    } else {
      closeLane(parsed);
    }
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

// Permite importar las funciones puras desde los tests sin ejecutar el CLI.
const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return samePath(path.resolve(entry), fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) main(process.argv.slice(2));
