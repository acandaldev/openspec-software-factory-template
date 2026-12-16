import { lstatSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  ROOT,
  CONFIG_PATH,
  DEFAULT_AUTOMATION,
  DEFAULT_MODELS,
  DEFAULT_DOCS_CONFIG,
  isPlainObject,
  validateDocsConfig,
  loadDocsConfig,
  DOCS,
  INDEX,
  MEMORY,
  AGENTS_FILE,
  CHANGES,
  MAIN_BRANCH,
  EXCLUDED_DIRS,
  gitBranchState,
  BRANCH_STATE,
  CURRENT_BRANCH,
  IS_MAIN_BRANCH,
  DOCS_CONFIG,
  CONFIG_ERROR,
} from "./docs-sync-runtime.mjs";

export function safeRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

export function samePath(a, b) {
  const ra = safeRealpath(a);
  const rb = safeRealpath(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

export function isInsidePath(childPath, parentPath) {
  const rc = safeRealpath(childPath);
  const rp = safeRealpath(parentPath);
  const normChild = process.platform === "win32" ? rc.toLowerCase() : rc;
  const normParent = process.platform === "win32" ? rp.toLowerCase() : rp;
  const prefix = normParent.endsWith(path.sep) ? normParent : normParent + path.sep;
  return normChild === normParent || normChild.startsWith(prefix);
}

export function asciiCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function runCommandIn(cwd, command, args, allowStatus = [0]) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status === null) return null;
  if (!allowStatus.includes(result.status)) return null;
  return (result.stdout ?? "").trim();
}

export function runCommand(command, args, allowStatus = [0]) {
  return runCommandIn(ROOT, command, args, allowStatus);
}

export function gitOutput(args) {
  return runCommand("git", args);
}

// ---------------------------------------------------------- entrada canónica (D2)
// La entrada `--estado --canonical-status` repite, antes de consultar,
// refrescar o construir el estado, las comprobaciones del adaptador: mismo
// repositorio por directorio común, motor del árbol principal, rama
// configurada, archivos versionados y limpios, rutas reales dentro del árbol y
// configuración interpretable. Es una lectura puntual: no repara, no cambia
// ramas ni refs y no escribe; cualquier fallo termina con código 2.
export function lstatOrNull(targetPath) {
  try {
    return lstatSync(targetPath);
  } catch {
    return null;
  }
}

export function assertCanonicalStatus(engineFile) {
  const reject = (message) => {
    console.error(`--canonical-status rechazado: ${message}`);
    process.exit(2);
  };

  if (CONFIG_ERROR) reject(CONFIG_ERROR);

  const rootTop = runCommandIn(ROOT, "git", ["rev-parse", "--show-toplevel"]);
  if (rootTop === null) reject(`la raíz del motor (${ROOT}) no es un repositorio Git`);
  const rootCommonRaw = runCommandIn(rootTop, "git", ["rev-parse", "--git-common-dir"]);
  if (rootCommonRaw === null) reject("no se pudo resolver el repositorio del motor");
  const rootCommon = path.resolve(rootTop, rootCommonRaw);
  const mainRoot =
    path.basename(rootCommon).toLowerCase() === ".git" ? path.dirname(rootCommon) : rootCommon;

  // El proceso en ejecución debe ser el motor canónico del árbol principal y su
  // ruta real debe quedar dentro del árbol permitido (sin seguir enlaces).
  const canonicalEngine = path.join(mainRoot, "scripts", "docs-sync.mjs");
  if (lstatOrNull(canonicalEngine) === null) {
    reject(`falta el motor canónico en ${canonicalEngine}`);
  }
  if (!samePath(engineFile, canonicalEngine)) {
    reject(`el motor en ejecución (${engineFile}) no es el motor canónico (${canonicalEngine})`);
  }
  const engineReal = safeRealpath(canonicalEngine);
  if (!isInsidePath(engineReal, mainRoot)) {
    reject(`la ruta real del motor (${engineReal}) sale del árbol del repositorio (${mainRoot})`);
  }

  // Lector compartido: se verifica antes de cargarlo o evaluarlo (H13). Una
  // copia ausente o enlazada fuera del árbol no se sustituye por otra local.
  const canonicalReader = path.join(mainRoot, "scripts", "artifact-review.mjs");
  if (lstatOrNull(canonicalReader) === null) {
    reject(`falta el lector canónico en ${canonicalReader}`);
  }
  const readerReal = safeRealpath(canonicalReader);
  if (!isInsidePath(readerReal, mainRoot)) {
    reject(`la ruta real del lector (${readerReal}) sale del árbol del repositorio (${mainRoot})`);
  }

  // Mismo repositorio por directorio común normalizado, no por prefijo de ruta.
  const cwd = process.cwd();
  const cwdTop = runCommandIn(cwd, "git", ["rev-parse", "--show-toplevel"]);
  if (cwdTop === null) reject(`el directorio de invocación (${cwd}) no es un repositorio Git`);
  const cwdCommonRaw = runCommandIn(cwdTop, "git", ["rev-parse", "--git-common-dir"]);
  if (cwdCommonRaw === null) {
    reject("no se pudo resolver el repositorio del directorio de invocación");
  }
  if (!samePath(path.resolve(cwdTop, cwdCommonRaw), rootCommon)) {
    reject(`el directorio de invocación (${cwd}) pertenece a otro repositorio`);
  }

  // Rama principal configurada y no desacoplada; no se cambia ni actualiza.
  const branch = runCommandIn(mainRoot, "git", ["symbolic-ref", "--short", "HEAD"]);
  if (branch === null) {
    reject(
      `el árbol principal (${mainRoot}) tiene HEAD desacoplado; se esperaba la rama ${DOCS_CONFIG.mainBranch}`,
    );
  }
  if (branch !== DOCS_CONFIG.mainBranch) {
    reject(`el árbol principal (${mainRoot}) está en la rama ${branch}, no en ${DOCS_CONFIG.mainBranch}`);
  }

  // Motor y configuración versionados y sin cambios que alterarían la
  // ejecución. Los cambios ajenos (docs, specs, tests) no bloquean. La
  // configuración versionada se vigila aunque falte en disco (borrada unstaged
  // o staged); solo su ausencia no versionada permite los defaults.
  const canonicalConfig = path.join(mainRoot, "harness.config.json");
  const configOnDisk = lstatOrNull(canonicalConfig) !== null;
  if (configOnDisk) {
    const configReal = safeRealpath(canonicalConfig);
    if (!isInsidePath(configReal, mainRoot)) {
      reject(
        `la ruta real de la configuración (${configReal}) sale del árbol del repositorio (${mainRoot})`,
      );
    }
  }
  const isVersioned = (relPath) =>
    runCommandIn(mainRoot, "git", ["ls-files", "--error-unmatch", "--", relPath]) !== null ||
    runCommandIn(mainRoot, "git", ["cat-file", "-e", `HEAD:${relPath}`]) !== null;
  // El lector también debe estar versionado y limpio; no hay fallback a la
  // copia del worktree. La comprobación es puntual (no transaccional): no
  // congela el árbol frente a escrituras concurrentes posteriores.
  if (!isVersioned("scripts/artifact-review.mjs")) {
    reject("scripts/artifact-review.mjs no está versionado en el árbol principal");
  }
  const readerDirty = runCommandIn(mainRoot, "git", [
    "status",
    "--porcelain",
    "--",
    "scripts/artifact-review.mjs",
  ]);
  if (readerDirty === null) reject("no se pudo consultar el estado del lector en el árbol principal");
  if (readerDirty !== "") {
    reject(`lector con cambios locales: ${readerDirty.replace(/\n/g, "; ")}`);
  }
  const cleanPaths = [
    "scripts/docs-sync.mjs",
    "scripts/docs-sync-runtime.mjs",
    "scripts/docs-sync-plan.mjs",
    "scripts/docs-sync-git.mjs",
    "scripts/docs-sync-state.mjs",
    "scripts/docs-sync-log.mjs",
    "scripts/docs-sync-decision.mjs",
  ];
  if (configOnDisk || isVersioned("harness.config.json")) {
    cleanPaths.push("harness.config.json");
  }
  for (const relPath of cleanPaths) {
    if (!isVersioned(relPath)) reject(`${relPath} no está versionado en el árbol principal`);
  }
  const dirty = runCommandIn(mainRoot, "git", ["status", "--porcelain", "--", ...cleanPaths]);
  if (dirty === null) reject("no se pudo consultar el estado del árbol principal");
  if (dirty !== "") {
    reject(`motor o configuración con cambios locales: ${dirty.replace(/\n/g, "; ")}`);
  }
  return canonicalReader;
}

// Frescura de la principal local: el estado canónico se construye con el
// checkout del árbol principal y, si esa copia va por detrás de su referencia
// remota, decide con datos viejos (llega a proponer trabajo ya mergeado). Se
// mide antes de evaluar y con las refs disponibles: solo `--fetch` actualiza
// refs, así que sin él la comprobación refleja el último fetch, y sin
// `origin/<rama>` no hay referencia que comparar. Solo un número positivo de
// commits ausentes detiene la consulta; el resto conserva el comportamiento.
export function mainBranchBehindOrigin(mainRoot) {
  const remote = `origin/${MAIN_BRANCH}`;
  const resolved = runCommandIn(mainRoot, "git", [
    "rev-parse",
    "--verify",
    "--quiet",
    `${remote}^{commit}`,
  ]);
  if (resolved === null) return null;
  const count = runCommandIn(mainRoot, "git", ["rev-list", "--count", `HEAD..${remote}`]);
  const behind = Number.parseInt(count ?? "", 10);
  if (!Number.isInteger(behind) || behind <= 0) return null;
  return { behind, remote };
}

export function engineRootPath() {
  try {
    return realpathSync(ROOT);
  } catch {
    return ROOT;
  }
}

// Parada de la consulta canónica sin evaluar filas ni PRs: `COMANDO: —`, motivo
// accionable y estado aditivo `freshness.state = "stale-main"`. Se conservan
// claves y tipos del resto de la salida; `scope` refleja lo pedido (no se
// resolvió el alcance) y `current` solo aporta rama y worktree reales.
export function staleMainState(staleness, scope, gitCtx) {
  const commits = staleness.behind === 1 ? "commit" : "commits";
  return {
    scope,
    current: {
      kind: "stale-main",
      change: null,
      block: null,
      branch: gitCtx.branch,
      worktree: gitCtx.currentWorktree,
    },
    engine: { mode: "canonical", root: engineRootPath() },
    contextStatus: null,
    warnings: [],
    headerLine: null,
    rows: [],
    others: [],
    command: "—",
    reason: `principal local desfasada: ${staleness.behind} ${commits} por detrás de ${staleness.remote}; ejecuta git pull --ff-only en el árbol principal`,
    hint: null,
    curation: null,
    freshness: { state: "stale-main", behind: staleness.behind, remote: staleness.remote },
  };
}

export function ghOutput(args) {
  const bin = process.env.OPENSPEC_GH_BIN || "gh";
  const result = spawnSync(bin, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(bin),
  });
  if (result.error || result.status !== 0) return null;
  return (result.stdout ?? "").trim();
}

// Resuelve el worktree actual desde `process.cwd()` (si pertenece al mismo repo
// que el script) y la raíz del árbol principal vía `--git-common-dir` para leer
// el catálogo completo de cambios incluso desde un worktree creado antes.
export function resolveGitContext(cwd = process.cwd()) {
  const rootTop = runCommandIn(ROOT, "git", ["rev-parse", "--show-toplevel"]);
  if (rootTop === null) {
    return { inGit: false, currentWorktree: ROOT, mainRoot: ROOT, branch: null, detached: false };
  }
  const rootCommonRaw = runCommandIn(rootTop, "git", ["rev-parse", "--git-common-dir"]);
  const rootCommon = rootCommonRaw ? path.resolve(rootTop, rootCommonRaw) : null;

  let currentWorktree = rootTop;
  const cwdTop = runCommandIn(cwd, "git", ["rev-parse", "--show-toplevel"]);
  if (cwdTop && rootCommon) {
    const cwdCommonRaw = runCommandIn(cwdTop, "git", ["rev-parse", "--git-common-dir"]);
    const cwdCommon = cwdCommonRaw ? path.resolve(cwdTop, cwdCommonRaw) : null;
    if (cwdCommon && samePath(cwdCommon, rootCommon)) {
      currentWorktree = cwdTop;
    }
  }

  let mainRoot = rootTop;
  if (rootCommon && path.basename(rootCommon).toLowerCase() === ".git") {
    mainRoot = path.dirname(rootCommon);
  }
  const symBranch = runCommandIn(currentWorktree, "git", ["symbolic-ref", "--short", "HEAD"]);
  const branchRaw = symBranch ?? runCommandIn(currentWorktree, "git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  const detached = symBranch === null && branchRaw === "HEAD";
  const branch = branchRaw && branchRaw !== "HEAD" ? branchRaw : null;
  return { inGit: true, currentWorktree, mainRoot, branch, detached };
}

export function detectCurrentContext(gitCtx, changes, reviewCopyDir) {
  if (!gitCtx.inGit) {
    return { kind: "main", change: null, block: null, branch: null, worktree: gitCtx.mainRoot };
  }
  const changesByLen = [...changes].sort((a, b) => b.length - a.length || asciiCompare(a, b));
  const wtBase = path.basename(gitCtx.currentWorktree);
  const resolvedReviewDir = path.resolve(gitCtx.mainRoot, reviewCopyDir);

  if (isInsidePath(gitCtx.currentWorktree, resolvedReviewDir) || /-rev\d+$/i.test(wtBase)) {
    let change = null;
    let block = null;
    for (const candidate of changesByLen) {
      const m = new RegExp(`^${escapeRegExp(candidate)}-rev(\\d+)$`, "i").exec(wtBase);
      if (m) {
        change = candidate;
        block = Number(m[1]);
        break;
      }
    }
    return {
      kind: "review-copy",
      change,
      block,
      branch: gitCtx.branch,
      worktree: gitCtx.currentWorktree,
    };
  }

  if (gitCtx.detached) {
    return { kind: "detached", change: null, block: null, branch: null, worktree: gitCtx.currentWorktree };
  }

  if (gitCtx.branch === MAIN_BRANCH && samePath(gitCtx.currentWorktree, gitCtx.mainRoot)) {
    return { kind: "main", change: null, block: null, branch: MAIN_BRANCH, worktree: gitCtx.currentWorktree };
  }

  if (gitCtx.branch && gitCtx.branch.startsWith("fix/")) {
    return { kind: "fix", change: null, block: null, branch: gitCtx.branch, worktree: gitCtx.currentWorktree };
  }

  for (const candidate of changesByLen) {
    const escaped = escapeRegExp(candidate);
    if (gitCtx.branch) {
      const branchMatch = new RegExp(`^(?:feat|paralelo)/${escaped}-(\\d+)$`).exec(gitCtx.branch);
      if (branchMatch) {
        return {
          kind: "lane",
          change: candidate,
          block: Number(branchMatch[1]),
          branch: gitCtx.branch,
          worktree: gitCtx.currentWorktree,
        };
      }
      if (gitCtx.branch === `feat/${candidate}` || gitCtx.branch === `paralelo/${candidate}`) {
        return {
          kind: "lane",
          change: candidate,
          block: null,
          branch: gitCtx.branch,
          worktree: gitCtx.currentWorktree,
        };
      }
    }
    const wtMatch = new RegExp(`^${escaped}-(\\d+)$`).exec(wtBase);
    if (wtMatch && samePath(gitCtx.currentWorktree, path.join(gitCtx.mainRoot, "paralelo", wtBase))) {
      return {
        kind: "lane",
        change: candidate,
        block: Number(wtMatch[1]),
        branch: gitCtx.branch,
        worktree: gitCtx.currentWorktree,
      };
    }
  }

  return {
    kind: "other-branch",
    change: null,
    block: null,
    branch: gitCtx.branch,
    worktree: gitCtx.currentWorktree,
  };
}

export function memoryOrder(text) {
  const order = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (m) order.push(m[1]);
  }
  return order;
}

export function sortChanges(changes, order) {
  return [...changes].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia === -1 && ib === -1) return asciiCompare(a, b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

export function laneFor(change, branches, mergedBranches = [], worktrees = new Map()) {
  const lanes = branches
    .filter((branch) =>
      branch === `feat/${change}` ||
      branch.startsWith(`feat/${change}-`) ||
      branch === `paralelo/${change}` ||
      branch.startsWith(`paralelo/${change}-`))
    .sort((a, b) => {
      // Prioriza carriles sin mergear (0), luego mergeados con worktree abierto (1)
      // y por último ramas mergeadas sin worktree (2), para que un bloque viejo no
      // contamine PR/CI/sucio de un bloque nuevo.
      const priority = (name) => (!mergedBranches.includes(name) ? 0 : worktrees.has(name) ? 1 : 2);
      const pa = priority(a);
      const pb = priority(b);
      if (pa !== pb) return pa - pb;
      const na = Number(a.match(/-(\d+)$/)?.[1] ?? 0);
      const nb = Number(b.match(/-(\d+)$/)?.[1] ?? 0);
      return na - nb || asciiCompare(a, b);
    });
  return lanes[0] ?? null;
}

/** Carril exacto de un bloque: no confunde el bloque 1 con el 10 ni con otro bloque. */
export function laneForBlock(change, block, branches) {
  const names = [`feat/${change}-${block}`, `paralelo/${change}-${block}`];
  return branches.find((branch) => names.includes(branch)) ?? null;
}

/** Ramas de `origin` sin el prefijo, para ver carriles de otros clones. */
export function remoteBranchNames(merged = false) {
  const args = ["for-each-ref"];
  if (merged) args.push("--merged", `origin/${MAIN_BRANCH}`);
  args.push("--format=%(refname:short)", "refs/remotes/origin");
  const out = gitOutput(args);
  if (out === null) return [];
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.startsWith("origin/") && line !== "origin/HEAD" && line !== `origin/${MAIN_BRANCH}`,
    )
    .map((line) => line.slice("origin/".length));
}

export function fetchOriginIfRequested(shouldFetch) {
  if (!shouldFetch) return "not-requested";
  if (gitOutput(["remote", "get-url", "origin"]) === null) return "no-remote";
  const out = gitOutput(["fetch", "--prune", "origin"]);
  if (out === null) {
    console.error("aviso: no se pudo actualizar origin con --fetch; se usa el estado local");
    return "failed";
  }
  return "ok";
}

export function worktreePaths() {
  const out = gitOutput(["worktree", "list", "--porcelain"]);
  const map = new Map();
  if (out === null) return map;
  let current = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) current = line.slice("worktree ".length).trim();
    else if (line.startsWith("branch ") && current) {
      const branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      map.set(branch, current);
    }
  }
  return map;
}

export function openPullRequests() {
  const out = ghOutput(["pr", "list", "--state", "open", "--limit", "100", "--json", "number,headRefName"]);
  if (out === null) return null;
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

export function pullRequestFor(lane, prs) {
  if (!lane || !prs) return null;
  return prs
    .filter((pr) => pr.headRefName === lane)
    .sort((a, b) => a.number - b.number)[0] ?? null;
}

export function evaluateCheckStates(states) {
  if (states.length === 0) return "—";
  const failed = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
  const pending = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "EXPECTED", "REQUESTED"]);
  if (states.some((state) => failed.has(state))) return "rojo";
  if (states.some((state) => pending.has(state))) return "en curso";
  if (states.every((state) => ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(state))) return "verde";
  return "?";
}

export function ciState(prNumber, lane = null) {
  const out = ghOutput(["pr", "view", String(prNumber), "--json", "statusCheckRollup"]);
  if (out !== null) {
    try {
      const data = JSON.parse(out);
      const checks = data.statusCheckRollup;
      if (!Array.isArray(checks) || checks.length === 0) return "—";
      const states = checks.map((check) => String(check.conclusion ?? check.state ?? check.status ?? "").toUpperCase());
      return evaluateCheckStates(states);
    } catch {
      return "?";
    }
  }
  // Fallback REST para PATs fine-grained donde GraphQL rechaza `statusCheckRollup`.
  if (!lane) return "?";
  const runsOut = ghOutput(["run", "list", "--branch", lane, "--limit", "20", "--json", "status,conclusion,headSha"]);
  if (runsOut === null) return "?";
  try {
    const runs = JSON.parse(runsOut);
    if (!Array.isArray(runs) || runs.length === 0) return "—";
    // Prioriza `origin/${lane}` (el commit evaluado por el CI de la PR) y cae a
    // la rama local si aún no existe referencia remota.
    const headSha = gitOutput(["rev-parse", `origin/${lane}`]) ?? gitOutput(["rev-parse", lane]);
    const matching = headSha ? runs.filter((run) => run.headSha === headSha) : runs;
    if (matching.length === 0) return "—";
    const states = matching.map((run) => String(run.conclusion || run.status || "").toUpperCase());
    return evaluateCheckStates(states);
  } catch {
    return "?";
  }
}

export function laneDirty(lane, worktrees) {
  const dir = lane ? worktrees.get(lane) : null;
  if (!dir) return null;
  const out = gitOutput(["-C", dir, "status", "--porcelain"]);
  if (out === null) return null;
  const lines = out
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .filter((line) => {
      const filePath = line.slice(3).trim().replace(/^"|"$/g, "").replace(/\\/g, "/");
      return !/\/comandos\.md$/.test(filePath);
    });
  return lines.length > 0;
}

// Estado completo del worktree del fix: a diferencia de `laneDirty`, no excluye
// `comandos.md`; cualquier cambio versionado o archivo sin seguimiento cuenta.
// Un fallo de `git status` no se convierte en carpeta limpia.
export function workspaceState(dir) {
  if (!dir) return "unknown";
  const out = runCommandIn(dir, "git", ["status", "--porcelain"]);
  if (out === null) return "unknown";
  return out.length > 0 ? "dirty" : "clean";
}

// `merge-base --is-ancestor` devuelve 1 para "no es ancestro": es evidencia
// negativa, no un fallo. Cualquier otro código o error es consulta desconocida.
export function gitExitCode(args) {
  const result = spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status === null) return null;
  return result.status;
}

export const PR_STATE_LABEL = { open: "abierta", merged: "integrada", closed: "cerrada sin integrar" };
export const FIX_PR_STATE_RANK = { open: 0, merged: 1, closed: 2 };

// PRs de la corrección enfocada: consulta acotada por rama y base concretas.
// No descarga el historial completo ni consulta carriles ajenos; un fallo del
// proveedor o un JSON inválido es `unavailable`, nunca "sin PR".
export function queryFixPullRequests(branch) {
  if (!branch) return { lookup: "unavailable", prs: [] };
  const out = ghOutput([
    "pr",
    "list",
    "--state",
    "all",
    "--head",
    branch,
    "--base",
    MAIN_BRANCH,
    "--limit",
    "20",
    "--json",
    "number,state,headRefName,headRefOid,baseRefName,mergedAt,mergeCommit",
  ]);
  if (out === null) return { lookup: "unavailable", prs: [] };
  let data;
  try {
    data = JSON.parse(out);
  } catch {
    return { lookup: "unavailable", prs: [] };
  }
  if (!Array.isArray(data)) return { lookup: "unavailable", prs: [] };
  const prs = data
    .filter((pr) => pr && Number.isInteger(pr.number) && typeof pr.state === "string")
    .filter((pr) => !pr.headRefName || pr.headRefName === branch)
    .filter((pr) => !pr.baseRefName || pr.baseRefName === MAIN_BRANCH)
    .map((pr) => ({ ...pr, state: pr.state.toLowerCase() }))
    .filter((pr) => ["open", "merged", "closed"].includes(pr.state));
  return { lookup: "available", prs };
}

// Asocia la PR a la rama, la base y los commits consultados: prioriza la que
// apunta exactamente al tip y, si no hay ninguna, la más reciente cuyo commit
// de cabeza está contenido en la rama. Una PR histórica no oculta el trabajo
// posterior ni se elige solo por el nombre de rama.
export function pickFixPullRequest(prs, tip) {
  if (prs.length === 0) return null;
  const exact = tip ? prs.filter((pr) => pr.headRefOid === tip) : [];
  const covered = prs.filter(
    (pr) =>
      !tip ||
      !pr.headRefOid ||
      gitExitCode(["merge-base", "--is-ancestor", pr.headRefOid, tip]) === 0,
  );
  const candidates = exact.length > 0 ? exact : covered.length > 0 ? covered : prs;
  return [...candidates].sort((a, b) => {
    if (a.headRefOid && b.headRefOid && a.headRefOid !== b.headRefOid) {
      if (gitExitCode(["merge-base", "--is-ancestor", a.headRefOid, b.headRefOid]) === 0) return 1;
      if (gitExitCode(["merge-base", "--is-ancestor", b.headRefOid, a.headRefOid]) === 0) return -1;
    }
    const rank = (FIX_PR_STATE_RANK[a.state] ?? 9) - (FIX_PR_STATE_RANK[b.state] ?? 9);
    if (rank !== 0) return rank;
    return b.number - a.number;
  })[0];
}

// Evidencia del contexto de una corrección: integración del tip actual frente a
// la principal local y su referencia remota conocida, estado completo del
// worktree y PR del fix por rama/base/commits. Sin referencia utilizable no se
// confirma ni se niega la integración: queda `unknown`.
export function fixContextStatus(branch, worktree) {
  const tip = branch ? gitOutput(["rev-parse", "--verify", `refs/heads/${branch}`]) : null;
  const localRef = gitOutput(["rev-parse", "--verify", `refs/heads/${MAIN_BRANCH}`])
    ? MAIN_BRANCH
    : null;
  const remoteRef = gitOutput(["rev-parse", "--verify", `refs/remotes/origin/${MAIN_BRANCH}`])
    ? `origin/${MAIN_BRANCH}`
    : null;
  const remoteQuery = gitOutput(["remote"]);
  // Un fallo de `git remote` no demuestra que no haya remoto: solo una consulta
  // correcta y vacía habilita la negativa de la principal local como evidencia.
  // Ese fallo aislado no se puede simular en los tests sin doblar el binario de
  // git; con él la integración queda `unknown` salvo evidencia de `origin/main`.
  const remoteKnown = remoteQuery !== null;
  const hasRemote = remoteKnown && remoteQuery.length > 0;
  const ancestorOf = (ref) => (ref ? gitExitCode(["merge-base", "--is-ancestor", tip, ref]) : null);

  let integration = "unknown";
  let source = "none";
  if (tip) {
    const localStatus = ancestorOf(localRef);
    if (localStatus === 0) {
      integration = "merged";
      source = "main";
    } else if (localStatus === 1) {
      const remoteStatus = ancestorOf(remoteRef);
      if (remoteStatus === 0) {
        integration = "merged";
        source = "origin-main";
      } else if (remoteStatus === 1) {
        integration = "not-merged";
        source = "origin-main";
      } else if (remoteKnown && !hasRemote) {
        // Sin remoto configurado (consulta correcta y vacía), la principal local
        // es la única referencia y su respuesta negativa es evidencia utilizable.
        integration = "not-merged";
        source = "main";
      }
    } else {
      const remoteStatus = ancestorOf(remoteRef);
      if (remoteStatus === 0) {
        integration = "merged";
        source = "origin-main";
      } else if (remoteStatus === 1) {
        integration = "not-merged";
        source = "origin-main";
      }
    }
  }

  const prLookup = queryFixPullRequests(branch);
  const selected = pickFixPullRequest(prLookup.prs, tip);
  const headMatchesTip = Boolean(selected && tip && selected.headRefOid === tip);
  let headCovered = null;
  if (selected && tip) {
    headCovered = headMatchesTip
      ? 0
      : selected.headRefOid
        ? gitExitCode(["merge-base", "--is-ancestor", selected.headRefOid, tip])
        : null;
  }
  // Una PR integrada que apunta al tip confirma la integración aunque las
  // referencias locales aún no la reflejen; una PR que solo cubre un ancestro
  // no confirma los commits posteriores.
  if (selected && selected.state === "merged" && headMatchesTip && integration !== "merged") {
    integration = "merged";
    source = "pull-request";
  }
  let additionalCommits = integration === "merged" ? false : null;
  if (selected) {
    if (headMatchesTip) additionalCommits = false;
    else if (
      headCovered === 0 &&
      (selected.state === "merged" || selected.state === "open") &&
      integration !== "merged"
    ) {
      additionalCommits = true;
    }
  }
  return {
    status: {
      integration,
      source,
      workspace: workspaceState(worktree),
      pullRequest: selected ? { number: selected.number, state: selected.state } : null,
      prLookup: prLookup.lookup,
      additionalCommits,
    },
    prHeadMatchesTip: headMatchesTip,
  };
}

// Motivo humano de la corrección: solo confirma la integración de los commits
// cuando hay evidencia, distingue PR abierta/integrada/cerrada, avisa de los
// commits posteriores a una PR integrada y separa el trabajo local pendiente.
export function fixReason(contextStatus, sourceLabel) {
  const { integration, workspace, pullRequest, additionalCommits } = contextStatus;
  const workspaceTail =
    workspace === "dirty"
      ? "; hay trabajo local sin guardar"
      : workspace === "unknown"
        ? "; el estado local no se pudo consultar"
        : "";
  if (additionalCommits === true && pullRequest) {
    if (pullRequest.state === "merged") {
      return `la PR #${pullRequest.number} está integrada, pero hay commits posteriores en la rama que no constan integrados${workspaceTail}; no des la rama por terminada`;
    }
    return `la PR #${pullRequest.number} está abierta y la rama contiene commits posteriores a su cabeza que no constan integrados${workspaceTail}; no des la rama por terminada`;
  }
  if (pullRequest && pullRequest.state === "merged" && additionalCommits === null && integration !== "merged") {
    return `la PR #${pullRequest.number} está integrada, pero no se pudo comprobar si su cabeza corresponde al tip consultado; la integración del tip no está confirmada${workspaceTail}`;
  }
  if (pullRequest && pullRequest.state === "open" && integration !== "merged") {
    return `la PR #${pullRequest.number} está abierta; la integración de la corrección aún no está confirmada${workspaceTail}`;
  }
  if (pullRequest && pullRequest.state === "closed" && integration === "not-merged") {
    return `la PR #${pullRequest.number} se cerró sin integrar; los commits de la corrección siguen pendientes${workspaceTail}`;
  }
  if (pullRequest && pullRequest.state === "closed" && integration === "unknown") {
    return `la PR #${pullRequest.number} se cerró sin integrar; los commits de la corrección no constan integrados y la integración no está confirmada${workspaceTail}`;
  }
  const integrated = integration === "merged";
  const pending = integration === "not-merged";
  if (integrated && contextStatus.source === "pull-request" && pullRequest) {
    if (workspace === "clean") {
      return `la PR #${pullRequest.number} confirma la integración del tip de la corrección; no hay trabajo local pendiente en esta corrección`;
    }
    if (workspace === "dirty") {
      return `la PR #${pullRequest.number} confirma la integración del tip, pero queda trabajo local sin guardar; no retires la carpeta ni des por terminada la sesión`;
    }
    return `la PR #${pullRequest.number} confirma la integración del tip, pero no se pudo consultar el estado local; no hay garantía de que sea seguro trasladar o retirar la carpeta`;
  }
  if (integrated && contextStatus.workspace === "clean") {
    return `corrección integrada en ${sourceLabel}; no hay trabajo local pendiente en esta corrección`;
  }
  if (integrated && contextStatus.workspace === "dirty") {
    return `commits integrados en ${sourceLabel}, pero queda trabajo local sin guardar; no retires la carpeta ni des por terminada la sesión`;
  }
  if (integrated && contextStatus.workspace === "unknown") {
    return `commits integrados en ${sourceLabel}, pero no se pudo consultar el estado local; no hay garantía de que sea seguro trasladar o retirar la carpeta`;
  }
  if (pending && contextStatus.workspace === "clean") {
    return `los commits de la corrección no están integrados en ${sourceLabel}; integración pendiente`;
  }
  if (pending && contextStatus.workspace === "dirty") {
    return `los commits no están integrados en ${sourceLabel} y además hay trabajo local sin guardar`;
  }
  if (pending && contextStatus.workspace === "unknown") {
    return `los commits no están integrados en ${sourceLabel} y el estado local no se pudo consultar`;
  }
  if (contextStatus.workspace === "dirty") {
    return "no se pudo demostrar la integración de los commits y hay trabajo local sin guardar";
  }
  if (contextStatus.workspace === "unknown") {
    return "no se pudo confirmar la integración ni consultar el estado local";
  }
  return "no se pudo demostrar la integración de los commits; carpeta limpia";
}

// Procedencia de las refs Git: `null` cuando un fetch correcto permite
// afirmar frescura; en cualquier otro caso se explicita el motivo.
export function fetchWarning(fetchState) {
  if (fetchState === "failed") return "no se pudo actualizar origin";
  if (fetchState === "no-remote") return "sin remoto configurado";
  if (fetchState !== "ok") return "referencia local sin actualizar (sin --fetch)";
  return null;
}

// Advertencias legibles del contexto de corrección: reutiliza las mismas frases
// que la ficha humana para que el JSON y el texto no diverjan.
export function fixContextWarnings(contextStatus, fetchState) {
  const warnings = [];
  if (contextStatus.workspace === "dirty") warnings.push("trabajo local pendiente");
  if (contextStatus.workspace === "unknown") warnings.push("estado local desconocido");
  if (contextStatus.prLookup === "unavailable") warnings.push("información remota no disponible");
  if (contextStatus.additionalCommits === true) {
    warnings.push("commits posteriores pendientes de integración");
  }
  const fetchPhrase = fetchWarning(fetchState);
  if (fetchPhrase) warnings.push(fetchPhrase);
  return warnings;
}
