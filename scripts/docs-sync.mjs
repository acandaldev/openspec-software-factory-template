import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ENGINE_FILES = [
  "scripts/docs-sync.mjs",
  "scripts/docs-sync-runtime.mjs",
  "scripts/docs-sync-plan.mjs",
  "scripts/docs-sync-git.mjs",
  "scripts/docs-sync-state.mjs",
  "scripts/docs-sync-log.mjs",
  "scripts/docs-sync-decision.mjs",
];

// Preflight canónico con solo builtins: se ejecuta antes de importar ningún
// docs-sync-*.mjs para que una copia alterada o un enlace externo no lleguen a
// evaluarse (H13).
function runCanonicalPreflight(engineFile) {
  const reject = (message) => {
    console.error(`--canonical-status rechazado: ${message}`);
    process.exit(2);
  };
  const runGit = (cwd, args) => {
    const result = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.error || result.status !== 0) return null;
    return (result.stdout ?? "").trim();
  };
  const safeReal = (target) => {
    try {
      return realpathSync(target);
    } catch {
      return path.resolve(target);
    }
  };
  const same = (a, b) => {
    const ra = safeReal(a);
    const rb = safeReal(b);
    return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
  };
  const inside = (child, parent) => {
    const rc = safeReal(child);
    const rp = safeReal(parent);
    const rel =
      process.platform === "win32"
        ? path.relative(rp, rc).toLowerCase()
        : path.relative(rp, rc);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  const lstatOrNull = (target) => {
    try {
      return lstatSync(target);
    } catch {
      return null;
    }
  };

  const engineRoot = path.resolve(path.dirname(engineFile), "..");
  const rootTop = runGit(engineRoot, ["rev-parse", "--show-toplevel"]);
  if (rootTop === null) reject(`la raíz del motor (${engineRoot}) no es un repositorio Git`);
  const rootCommonRaw = runGit(rootTop, ["rev-parse", "--git-common-dir"]);
  if (rootCommonRaw === null) reject("no se pudo resolver el repositorio del motor");
  const rootCommon = path.resolve(rootTop, rootCommonRaw);
  const mainRoot =
    path.basename(rootCommon).toLowerCase() === ".git" ? path.dirname(rootCommon) : rootCommon;

  const canonicalEngine = path.join(mainRoot, "scripts", "docs-sync.mjs");
  if (lstatOrNull(canonicalEngine) === null) {
    reject(`falta el motor canónico en ${canonicalEngine}`);
  }
  if (!same(engineFile, canonicalEngine)) {
    reject(`el motor en ejecución (${engineFile}) no es el motor canónico (${canonicalEngine})`);
  }
  const engineReal = safeReal(canonicalEngine);
  if (!inside(engineReal, mainRoot)) {
    reject(`la ruta real del motor (${engineReal}) sale del árbol del repositorio (${mainRoot})`);
  }

  const canonicalReader = path.join(mainRoot, "scripts", "artifact-review.mjs");
  if (lstatOrNull(canonicalReader) === null) {
    reject(`falta el lector canónico en ${canonicalReader}`);
  }
  const readerReal = safeReal(canonicalReader);
  if (!inside(readerReal, mainRoot)) {
    reject(`la ruta real del lector (${readerReal}) sale del árbol del repositorio (${mainRoot})`);
  }

  const cwd = process.cwd();
  const cwdTop = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (cwdTop === null) reject(`el directorio de invocación (${cwd}) no es un repositorio Git`);
  const cwdCommonRaw = runGit(cwdTop, ["rev-parse", "--git-common-dir"]);
  if (cwdCommonRaw === null) {
    reject("no se pudo resolver el repositorio del directorio de invocación");
  }
  if (!same(path.resolve(cwdTop, cwdCommonRaw), rootCommon)) {
    reject(`el directorio de invocación (${cwd}) pertenece a otro repositorio`);
  }

  const branch = runGit(mainRoot, ["symbolic-ref", "--short", "HEAD"]);
  if (branch === null) {
    reject("el árbol principal tiene HEAD desacoplado; se esperaba la rama configurada");
  }

  const canonicalConfig = path.join(mainRoot, "harness.config.json");
  const configOnDisk = lstatOrNull(canonicalConfig) !== null;
  let expectedBranch = "main";
  if (configOnDisk) {
    const isPlain = (value) =>
      value !== null && typeof value === "object" && !Array.isArray(value);
    const validateConfig = (parsed) => {
      if (!isPlain(parsed)) return "la raíz debe ser un objeto JSON";
      if (parsed.docs !== undefined && !isPlain(parsed.docs)) return "docs debe ser un objeto";
      const docs = parsed.docs ?? {};
      const stringKeys = [
        "dir",
        "indexFile",
        "memoryFile",
        "agentsFile",
        "changesDir",
        "mainBranch",
        "reviewCopyDir",
        "mutationMarkerPattern",
      ];
      for (const key of stringKeys) {
        if (docs[key] !== undefined && (typeof docs[key] !== "string" || docs[key].trim() === "")) {
          return `docs.${key} debe ser una cadena no vacía`;
        }
      }
      if (
        parsed.reviewCopyDir !== undefined &&
        (typeof parsed.reviewCopyDir !== "string" || parsed.reviewCopyDir.trim() === "")
      ) {
        return "reviewCopyDir debe ser una cadena no vacía";
      }
      if (docs.commandLog !== undefined && typeof docs.commandLog !== "boolean") {
        return "docs.commandLog debe ser un booleano";
      }
      for (const key of ["automation", "models"]) {
        if (parsed[key] !== undefined && !isPlain(parsed[key])) return `${key} debe ser un objeto`;
      }
      if (docs.excludedDirs !== undefined && !isPlain(docs.excludedDirs)) {
        return "docs.excludedDirs debe ser un objeto";
      }
      if (docs.limits !== undefined) {
        if (!isPlain(docs.limits)) return "docs.limits debe ser un objeto";
        for (const [key, value] of Object.entries(docs.limits)) {
          if (typeof value !== "number" || !Number.isFinite(value)) {
            return `docs.limits.${key} debe ser un número`;
          }
        }
      }
      return null;
    };
    let parsedConfig;
    try {
      parsedConfig = JSON.parse(readFileSync(canonicalConfig, "utf8"));
    } catch (error) {
      reject(`harness.config.json no es JSON válido: ${error.message}`);
    }
    const problem = validateConfig(parsedConfig);
    if (problem !== null) reject(`harness.config.json inválido: ${problem}`);
    expectedBranch = parsedConfig?.docs?.mainBranch || parsedConfig?.mainBranch || "main";
  }
  if (branch !== expectedBranch) {
    reject(`el árbol principal (${mainRoot}) está en la rama ${branch}, no en ${expectedBranch}`);
  }
  if (configOnDisk) {
    const configReal = safeReal(canonicalConfig);
    if (!inside(configReal, mainRoot)) {
      reject(
        `la ruta real de la configuración (${configReal}) sale del árbol del repositorio (${mainRoot})`,
      );
    }
  }
  const isVersioned = (relPath) =>
    runGit(mainRoot, ["ls-files", "--error-unmatch", "--", relPath]) !== null ||
    runGit(mainRoot, ["cat-file", "-e", `HEAD:${relPath}`]) !== null;
  if (!isVersioned("scripts/artifact-review.mjs")) {
    reject("scripts/artifact-review.mjs no está versionado en el árbol principal");
  }
  const readerDirty = runGit(mainRoot, [
    "status",
    "--porcelain",
    "--",
    "scripts/artifact-review.mjs",
  ]);
  if (readerDirty === null) reject("no se pudo consultar el estado del lector en el árbol principal");
  if (readerDirty !== "") {
    reject(`lector con cambios locales: ${readerDirty.replace(/\n/g, "; ")}`);
  }
  const cleanPaths = [...ENGINE_FILES];
  if (configOnDisk || isVersioned("harness.config.json")) {
    cleanPaths.push("harness.config.json");
  }
  for (const relPath of cleanPaths) {
    if (!isVersioned(relPath)) reject(`${relPath} no está versionado en el árbol principal`);
  }
  for (const relPath of ENGINE_FILES) {
    const abs = path.join(mainRoot, relPath);
    if (lstatOrNull(abs) === null) reject(`falta ${relPath} en el árbol principal`);
    const real = safeReal(abs);
    if (!inside(real, mainRoot)) {
      reject(
        `la ruta real de ${relPath} (${real}) sale del árbol del repositorio (${mainRoot})`,
      );
    }
  }
  const dirty = runGit(mainRoot, ["status", "--porcelain", "--", ...cleanPaths]);
  if (dirty === null) reject("no se pudo consultar el estado del árbol principal");
  if (dirty !== "") {
    reject(`motor o configuración con cambios locales: ${dirty.replace(/\n/g, "; ")}`);
  }
  return canonicalReader;
}

const canonicalStatusFlag = process.argv.includes("--canonical-status");
if (canonicalStatusFlag) {
  const conflictingModes = ["--registra", "--cierre", "--plan", "--siguiente", "--decide"].filter(
    (flag) => process.argv.includes(flag),
  );
  if (!process.argv.includes("--estado") || conflictingModes.length > 0) {
    const detail =
      conflictingModes.length > 0
        ? `recibido con ${conflictingModes.join(", ")}`
        : "falta --estado";
    console.error(`--canonical-status solo es válido junto con --estado (${detail})`);
    process.exit(2);
  }
}

const canonicalReader = canonicalStatusFlag
  ? runCanonicalPreflight(fileURLToPath(import.meta.url))
  : null;

const runtime = await import("./docs-sync-runtime.mjs");
await runtime.initRuntime();
const {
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
} = runtime;

const {
  TASK_LINE_RE,
  BLOCK_RE,
  TASK_DEP_RE,
  TASK_LEVEL_RE,
  TASK_TEST_RE,
  TASK_EXTERNAL_RE,
  VALID_TEST_LAYERS,
  parseTaskTestLayers,
  parseBlockMetadataLine,
  buildBlockWarnings,
  parseTaskPlan,
  planProblems,
} = await import("./docs-sync-plan.mjs");

const {
  safeRealpath,
  samePath,
  isInsidePath,
  asciiCompare,
  escapeRegExp,
  runCommandIn,
  runCommand,
  gitOutput,
  lstatOrNull,
  mainBranchBehindOrigin,
  engineRootPath,
  staleMainState,
  ghOutput,
  resolveGitContext,
  detectCurrentContext,
  memoryOrder,
  sortChanges,
  laneFor,
  laneForBlock,
  remoteBranchNames,
  fetchOriginIfRequested,
  worktreePaths,
  openPullRequests,
  pullRequestFor,
  evaluateCheckStates,
  ciState,
  laneDirty,
  workspaceState,
  gitExitCode,
  PR_STATE_LABEL,
  FIX_PR_STATE_RANK,
  queryFixPullRequests,
  pickFixPullRequest,
  fixContextStatus,
  fixReason,
  fetchWarning,
  fixContextWarnings,
} = await import("./docs-sync-git.mjs");

const {
  planSummary,
  externalPendingReason,
  nextTaskCommand,
  rowCommand,
  commandReason,
  userSequence,
  archivedChangeNames,
  archivedRows,
  curationPending,
  artifactGateModule,
  ensureArtifactGate,
  formatArtifactFindings,
  artifactGateSummary,
  readTaskReviews,
  readReviewBlock,
  pendingHardReviewFor,
  archivedHint,
  formatOtherLane,
  formatEstado,
  formatEstadoJson,
  listActiveChangesFrom,
  exitScopeError,
  buildEstado,
  setArtifactGateModule,
} = await import("./docs-sync-state.mjs");

const {
  COMMAND_LOG_FILE,
  COMMAND_LOG_PREAMBLE,
  COMMAND_LOG_TABLE,
  COMMAND_LOG_STATES,
  COMMAND_LOG_ORIGINS,
  gitAuthor,
  nowStamp,
  splitCommandRow,
  parseCommandLog,
  renderCommandLog,
  nextCommandId,
  resolveChangeDir,
  registerCommand,
} = await import("./docs-sync-log.mjs");

const {
  validateDecision,
  modelForLevel,
  selectBatch,
  formatScopeRange,
  pendingBlockReview,
  buildDecision,
} = await import("./docs-sync-decision.mjs");

const COMMAND_CLI_FLAGS = new Set([
  "--registra",
  "--cierre",
  "--comando",
  "--estado-registro",
  "--origen",
  "--autor",
  "--nota",
  "--id",
  "--fetch",
  "--self",
  "--all",
  "--lane",
  "--task",
  "--fix",
  "--json",
  "--historial",
]);

function parseScopeOptions(argv) {
  const hasSelf = argv.includes("--self");
  const hasAll = argv.includes("--all");
  const laneIdx = argv.indexOf("--lane");
  const hasLane = laneIdx !== -1;
  const count = Number(hasSelf) + Number(hasAll) + Number(hasLane);
  if (count > 1) {
    console.error("usa solo uno de --self, --all o --lane <cambio> [bloque]");
    process.exit(2);
  }
  if (hasSelf) return { scope: "self", laneChange: null, laneBlock: null };
  if (hasAll) return { scope: "all", laneChange: null, laneBlock: null };
  if (hasLane) {
    const laneChange = argv[laneIdx + 1];
    if (!laneChange || laneChange.startsWith("--")) {
      console.error("uso: --lane <cambio> [bloque]");
      process.exit(2);
    }
    const maybeBlock = argv[laneIdx + 2];
    let laneBlock = null;
    if (maybeBlock !== undefined && !maybeBlock.startsWith("--")) {
      if (!/^\d+$/.test(maybeBlock) || Number(maybeBlock) < 1) {
        console.error(`número de bloque inválido para --lane: "${maybeBlock}"`);
        process.exit(2);
      }
      laneBlock = Number(maybeBlock);
    }
    return { scope: "lane", laneChange, laneBlock };
  }
  return { scope: "auto", laneChange: null, laneBlock: null };
}

function readCliFlagValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const next = argv[index + 1];
  if (next === undefined || COMMAND_CLI_FLAGS.has(next)) {
    console.error(`falta el valor de ${flag}`);
    process.exit(2);
  }
  return next;
}

async function shouldWriteCommandLog(change) {
  if (!change) return false;
  if (DOCS_CONFIG.commandLog === true) return true;
  const dir = await resolveChangeDir(change);
  if (dir === null) return false;
  return (await readFile(path.join(dir, COMMAND_LOG_FILE), "utf8").catch(() => null)) !== null;
}

// Una configuración presente pero inválida no se reemplaza por defaults: se
// falla cerrado antes de despachar cualquier modo (E08).
if (CONFIG_ERROR) {
  console.error(CONFIG_ERROR);
  process.exit(2);
}

if (process.argv.includes("--task") && !process.argv.includes("--decide")) {
  console.error("--task solo es válido junto con --decide");
  process.exit(2);
}

if (process.argv.includes("--fix") && !process.argv.includes("--decide")) {
  console.error("--fix solo es válido junto con --decide");
  process.exit(2);
}

const registraFlag = process.argv.indexOf("--registra");
if (registraFlag !== -1) {
  const change = process.argv[registraFlag + 1];
  const command = readCliFlagValue(process.argv, "--comando");
  const estado = readCliFlagValue(process.argv, "--estado-registro");
  if (!change || !command || !estado) {
    console.error(
      "uso: node scripts/docs-sync.mjs --registra <cambio> --comando \"<texto>\" --estado-registro <pendiente|ejecutado|bloqueado|omitido> [--origen <usuario|propuesto>] [--autor \"<texto>\"] [--nota \"<texto>\"] [--id <C1>]",
    );
    process.exit(2);
  }
  await registerCommand({
    change,
    id: readCliFlagValue(process.argv, "--id"),
    command,
    estado,
    origin: readCliFlagValue(process.argv, "--origen"),
    autor: readCliFlagValue(process.argv, "--autor"),
    note: readCliFlagValue(process.argv, "--nota"),
  });
  process.exit(0);
}

const cierreFlag = process.argv.indexOf("--cierre");
if (cierreFlag !== -1) {
  const nextToken = process.argv[cierreFlag + 1];
  const change =
    nextToken !== undefined && !COMMAND_CLI_FLAGS.has(nextToken) && !nextToken.startsWith("--")
      ? nextToken
      : undefined;
  const command = readCliFlagValue(process.argv, "--comando");
  const estado = readCliFlagValue(process.argv, "--estado-registro") ?? "ejecutado";
  const origin = readCliFlagValue(process.argv, "--origen");
  const autor = readCliFlagValue(process.argv, "--autor");
  const note = readCliFlagValue(process.argv, "--nota");
  if (!COMMAND_LOG_STATES.has(estado)) {
    console.error(`estado inválido: ${estado} (usa ${[...COMMAND_LOG_STATES].join(", ")})`);
    process.exit(2);
  }
  if (origin !== undefined && !COMMAND_LOG_ORIGINS.has(origin)) {
    console.error(`origen inválido: ${origin} (usa ${[...COMMAND_LOG_ORIGINS].join(", ")})`);
    process.exit(2);
  }
  if (change && !command) {
    console.error(
      "uso: node scripts/docs-sync.mjs --cierre [<cambio>] --comando \"<texto>\" [--estado-registro <ejecutado|bloqueado|omitido>] [--origen <usuario|propuesto>] [--autor \"<texto>\"] [--nota \"<texto>\"] [--fetch]",
    );
    process.exit(2);
  }
  fetchOriginIfRequested(process.argv.includes("--fetch"));
  const cierreScope = change
    ? { scope: "lane-if-active", laneChange: change, laneBlock: null }
    : parseScopeOptions(process.argv);
  const { rows, command: nextCommand, reason } = await buildEstado(false, cierreScope);
  if (change && command && (await shouldWriteCommandLog(change))) {
    await registerCommand({ change, command, estado, origin, autor, note });
  }
  if (nextCommand && nextCommand !== "—") {
    const chosen = rows.find((row) => row.command === nextCommand) ?? null;
    if (chosen && (await shouldWriteCommandLog(chosen.change))) {
      await registerCommand({
        change: chosen.change,
        command: nextCommand,
        estado: "pendiente",
        origin: "propuesto",
        autor,
        note: reason,
      });
    }
  }
  process.stdout.write(`SIGUIENTE: ${nextCommand}
MOTIVO: ${reason}
`, () => process.exit(0));
}

const estadoFlag = process.argv.indexOf("--estado");
const historicoFlag = process.argv.includes("--historial");
const fetchFlag = process.argv.includes("--fetch");
const jsonFlag = process.argv.includes("--json");
if (estadoFlag !== -1) {
  // La entrada canónica valida antes de `buildEstado`, de cualquier consulta
  // remota/PR y de `--fetch`; si falla, no hay JSON de éxito ni recomendación.
  // El lector se importa solo después de esa validación: una copia alterada no
  // llega a evaluarse (H13). Su decisión se consume después en `buildEstado`,
  // compartida por la consulta y el decisor, sin adelantar la carga.
  if (canonicalStatusFlag) {
    try {
      setArtifactGateModule(await import(pathToFileURL(canonicalReader).href), canonicalReader);
    } catch (error) {
      console.error(
        `--canonical-status rechazado: no se pudo cargar el lector canónico: ${error.message}`,
      );
      process.exit(2);
    }
  }
  const scopeOptions = {
    ...parseScopeOptions(process.argv),
    // La consulta conserva el directorio desde el que se invocó el motor, no la
    // raíz del script: el adaptador canónico llama al motor principal desde el
    // worktree original y el foco/avance deben seguir siendo los del worktree.
    cwd: process.cwd(),
    engineMode: canonicalStatusFlag ? "canonical" : "local",
    fetchState: fetchOriginIfRequested(fetchFlag),
  };
  const state = await buildEstado(historicoFlag, scopeOptions);
  const output = jsonFlag
    ? formatEstadoJson(state)
    : formatEstado(state.rows, state.command, state.reason, state.hint, state.curation, {
        headerLine: state.headerLine,
        others: state.others,
      });
  process.stdout.write(output, () => process.exit(0));
}


const siguienteFlag = process.argv.indexOf("--siguiente");
if (siguienteFlag !== -1) {
  const scopeOptions = parseScopeOptions(process.argv);
  fetchOriginIfRequested(fetchFlag);
  const { command, reason } = await buildEstado(false, scopeOptions);
  process.stdout.write(`SIGUIENTE: ${command}
MOTIVO: ${reason}
`, () => process.exit(0));
}

const decideFlag = process.argv.indexOf("--decide");
if (decideFlag !== -1) {
  const taskId = readCliFlagValue(process.argv, "--task");
  if (taskId !== undefined && !/^[0-9]+(\.[0-9]+)+[a-z]?$/i.test(taskId)) {
    console.error(`--task: id de tarea inválido "${taskId}"`);
    process.exit(2);
  }
  const fixMode = process.argv.includes("--fix");
  if (fixMode && taskId !== undefined) {
    console.error("--task y --fix no se pueden combinar");
    process.exit(2);
  }
  const scopeOptions = {
    ...parseScopeOptions(process.argv),
    fetchState: fetchOriginIfRequested(fetchFlag),
  };
  const state = await buildEstado(false, scopeOptions);
  if (fixMode) {
    if (state.scope !== "fix" || state.current?.kind !== "fix") {
      console.error("--fix requiere estar en una rama fix/<tema>");
      process.exit(2);
    }
  }
  if (taskId !== undefined) {
    if (state.rows.length === 0) {
      console.error("--task requiere un cambio activo");
      process.exit(2);
    }
    if (state.rows.length > 1) {
      console.error("--task requiere un único cambio activo; usa --lane <cambio> [bloque]");
      process.exit(2);
    }
    const plan = state.rows[0]._plan;
    if (!plan || !plan.tareas.some((task) => task.id === taskId)) {
      console.error(`--task: la tarea "${taskId}" no existe en el plan de "${state.rows[0].change}"`);
      process.exit(2);
    }
  }
  const decision = buildDecision(
    state,
    fixMode
      ? { fix: true, cwd: process.cwd() }
      : taskId !== undefined
        ? { taskId }
        : {},
  );
  const problems = validateDecision(decision);
  if (problems.length > 0) {
    console.error(`--decide produjo una decisión inválida: ${problems.join("; ")}`);
    process.exit(2);
  }
  process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`, () => process.exit(0));
}

const planFlag = process.argv.indexOf("--plan");
if (planFlag !== -1) {
  const change = process.argv[planFlag + 1];
  if (!change) {
    console.error("uso: node scripts/docs-sync.mjs --plan <cambio>");
    process.exit(2);
  }
  const file = path.join(CHANGES, change, "tasks.md");
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    console.error(`no existe ${file}`);
    process.exit(2);
  }
  const plan = parseTaskPlan(raw, change);
  const problems = planProblems(plan);
  if (problems.length > 0) {
    for (const p of problems) console.error(`- ${p}`);
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`, () => process.exit(0));
}

const checkOnly = process.argv.includes("--check");
const errors = [];
const warnings = [];

function parseFrontmatter(text) {
  if (!text.startsWith("---\n")) return { data: null, body: text };
  const end = text.indexOf("\n---", 4);
  if (end === -1) return { data: null, body: text };
  const data = {};
  for (const line of text.slice(4, end).split("\n")) {
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.trim());
    if (m) data[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
  }
  return { data, body: text.slice(end + 4) };
}

function titleOf(rel, data, body) {
  if (data?.title) return data.title;
  const h1 = /^#\s+(.+)$/m.exec(body);
  return h1 ? h1[1].trim() : path.basename(rel, ".md");
}

async function walk(dir, rel = "") {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!rel && EXCLUDED_DIRS[entry.name]) continue;
      out.push(...(await walk(path.join(dir, entry.name), relPath)));
    } else if (entry.name.endsWith(".md") && relPath !== "index.md") {
      out.push(relPath);
    }
  }
  return out;
}

const cell = (v) => String(v ?? "—").replace(/\|/g, "\\|");
const kb = (bytes) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

// ---------------------------------------------------------------- docs/index.md

const today = new Date().toISOString().slice(0, 10);
const rows = [];

for (const rel of (await walk(DOCS)).sort()) {
  // En Windows (`core.autocrlf=true`) el fichero llega con CRLF; el frontmatter
  // y los tamaños se calculan siempre sobre LF para que el resultado coincida
  // con el de CI.
  const text = (await readFile(path.join(DOCS, rel), "utf8")).replace(/\r\n/g, "\n");
  const { data, body } = parseFrontmatter(text);

  if (!data) errors.push(`${rel}: falta frontmatter (añade al menos "type:")`);
  else if (!data.type) errors.push(`${rel}: el frontmatter no tiene "type"`);

  if (data?.stale_after) {
    const when = new Date(data.stale_after);
    if (Number.isNaN(when.getTime())) {
      errors.push(`${rel}: "stale_after" no es una fecha ISO 8601 válida (${data.stale_after})`);
    } else if (when.toISOString().slice(0, 10) <= today) {
      errors.push(`${rel}: caducado (stale_after ${data.stale_after}). Revísalo o pásalo a "status: draft"`);
    }
  }

  rows.push({
    link: rel,
    title: titleOf(rel, data, body),
    type: data?.type,
    hint: data?.hint,
    status: data?.status ?? (data ? "stable" : "sin frontmatter"),
    stale: data?.stale_after,
    size: kb(Buffer.byteLength(text, "utf8")),
  });
}

const excludedEntries = Object.entries(EXCLUDED_DIRS);
const indexText = [
  "<!-- generado por scripts/docs-sync.mjs; no editar a mano -->",
  "",
  "# Índice de documentación",
  "",
  "Mapa de `docs/`. Abre el documento y solo la sección que toque.",
  "",
  "| Documento | Tipo | Secciones | Estado | Revisar antes de | Tamaño |",
  "|---|---|---|---|---|---|",
  ...rows.map(
    (r) =>
      `| [${cell(r.title)}](${r.link}) | ${cell(r.type)} | ${cell(r.hint)} | ${cell(r.status)} | ${cell(r.stale)} | ${cell(r.size)} |`,
  ),
  ...(excludedEntries.length > 0
    ? [
        "",
        "## Carpetas",
        "",
        ...excludedEntries.map(([name, note]) => `- \`${name}/\` — ${note}.`),
      ]
    : []),
  "",
].join("\n");

if (checkOnly) {
  const current = (await readFile(INDEX, "utf8").catch(() => "")).replace(/\r\n/g, "\n");
  if (current !== indexText) {
    warnings.push(
      IS_MAIN_BRANCH
        ? "docs/index.md está desfasado: se regenera automáticamente al cerrar/archivar el cambio con `node scripts/docs-sync.mjs`"
        : `docs/index.md está desfasado en ${CURRENT_BRANCH ?? "HEAD"}; se regenera en ${MAIN_BRANCH} al cerrar el cambio`,
    );
  }
} else if (IS_MAIN_BRANCH) {
  await writeFile(INDEX, indexText, "utf8");
  console.log(`docs/index.md regenerado (${rows.length} documentos)`);
} else {
  console.log(
    `docs/index.md: en ${CURRENT_BRANCH ?? "HEAD"} no se escribe; se regenera en ${MAIN_BRANCH} al cerrar el cambio`,
  );
}

// ------------------------------------------------------------- tasks.md (compactación y candados)

const MAX_RESULT_CHARS = DOCS_CONFIG.limits.maxResultChars;
const MUTATION_MARKER_RE = new RegExp(DOCS_CONFIG.mutationMarkerPattern, "i");

function summarizeResultText(rawResult, taskId) {
  const clean = rawResult.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_RESULT_CHARS) return clean;

  const sinTestMatch = /\bsin test:\s*[^.;—]+/i.exec(clean);
  const sinTestPart = sinTestMatch ? `${sinTestMatch[0].trim()}; ` : "";

  const budget = Math.max(80, 165 - sinTestPart.length);
  let snippet = clean.slice(0, budget);
  const lastSep = Math.max(snippet.lastIndexOf("; "), snippet.lastIndexOf(". "), snippet.lastIndexOf(", "));
  if (lastSep >= 60) {
    snippet = snippet.slice(0, lastSep);
  } else {
    const lastSpace = snippet.lastIndexOf(" ");
    if (lastSpace >= 50) snippet = snippet.slice(0, lastSpace);
  }
  snippet = snippet.replace(/[.,;:\s]+$/, "");

  return `${sinTestPart}${snippet}… (detalle en tasks-history.md#${taskId})`;
}

function compactTaskLine(line) {
  const taskMatch = /^(- \[[ xX]\]\s+([0-9]+\.[0-9]+[a-z0-9]*)\b.*)$/.exec(line);
  if (!taskMatch) return { line, archived: null };

  const taskId = taskMatch[2];
  const firstTraceIdx = line.search(/ — (?:\[Agente:|Resultado:|Delta\b)/);
  if (firstTraceIdx === -1) return { line, archived: null };

  let statement = line.slice(0, firstTraceIdx);
  let traceTail = line.slice(firstTraceIdx);

  // Si la tarea está reabierta con "— Pendiente de la revisión: ...", se conserva íntegro al final.
  let pendingReviewSuffix = "";
  const pendingMatch = /( — Pendiente de la revisión:\s*.+)$/.exec(traceTail);
  if (pendingMatch) {
    pendingReviewSuffix = pendingMatch[1];
    traceTail = traceTail.slice(0, traceTail.length - pendingReviewSuffix.length);
  }

  // Si ya está compactada y por debajo del límite, no se vuelve a archivar.
  const alreadyRef = traceTail.includes(`(detalle en tasks-history.md#${taskId})`);
  if (alreadyRef && traceTail.length <= MAX_RESULT_CHARS + 180) {
    return { line, archived: null };
  }

  if (traceTail.length <= MAX_RESULT_CHARS + 120) {
    return { line, archived: null };
  }

  // Extraemos todos los "[Agente: ...]" (primera pasada y deltas) para conservar la trazabilidad de modelos.
  const agentMatches = [...traceTail.matchAll(/\[Agente:\s*[^\]]+\]/g)].map((m) => m[0]);
  const firstResultMatch = / — Resultado:\s*(.+)$/.exec(traceTail);
  if (!firstResultMatch) {
    return { line, archived: null };
  }

  const rawResultFull = firstResultMatch[1];
  const shortResult = summarizeResultText(rawResultFull, taskId);
  const agentsSegment = agentMatches.length > 0 ? ` — ${agentMatches.join(" + ")}` : "";
  const compactedLine = `${statement}${agentsSegment} — Resultado: ${shortResult}${pendingReviewSuffix}`;

  if (compactedLine.length >= line.length) {
    return { line, archived: null };
  }

  return {
    line: compactedLine,
    archived: {
      taskId,
      fullTrace: traceTail.replace(/^ — /, "").trim(),
    },
  };
}

const NOTES_HEADING = "## Notas de revisión archivadas";
// Encabezado de sección archivable: es el formato que escribe `renderHistoryFile`.
const ARCHIVABLE_HEADER_RE = /^### [0-9]+\.[0-9]+[a-z0-9]*$/gm;

// Separa la parte de tareas de las notas de revisión. El `## Notas...` cierra la
// última sección: no forma parte de ningún cuerpo.
function splitHistoryParts(historyText) {
  const marker = `\n${NOTES_HEADING}\n`;
  const idx = historyText.indexOf(marker);
  if (idx === -1) return { tasksPart: historyText, reviewNotes: "" };
  return {
    tasksPart: historyText.slice(0, idx),
    reviewNotes: historyText.slice(idx + marker.length).trim(),
  };
}

function countArchivableHeaders(tasksPart) {
  return (tasksPart.match(ARCHIVABLE_HEADER_RE) ?? []).length;
}

function parseHistoryEntries(historyText) {
  const entries = new Map();
  if (!historyText) return { entries, reviewNotes: "" };
  const { tasksPart, reviewNotes } = splitHistoryParts(historyText);

  // El cuerpo acaba solo en el siguiente encabezado archivable (`### <id>`), en
  // `## Notas de revisión archivadas` (ya recortado en `tasksPart`) o al final del
  // fichero. Cualquier otro `## ` o `### ` dentro del cuerpo es texto del cuerpo y
  // no debe truncarlo: truncar aquí se persiste en la reescritura.
  const regex =
    /^### ([0-9]+\.[0-9]+[a-z0-9]*)\n([\s\S]*?)(?=\n### [0-9]+\.[0-9]+[a-z0-9]*(?:\n|(?![\s\S]))|(?![\s\S]))/gm;
  let m;
  while ((m = regex.exec(tasksPart)) !== null) {
    entries.set(m[1], m[2].trim());
  }
  return { entries, reviewNotes };
}

// Salvaguarda: si el parser reconoce menos secciones que encabezados archivables
// hay en el fichero, la reescritura perdería historial. Devuelve el motivo o null.
function historyCoverageError(historyText, entries) {
  const { tasksPart } = splitHistoryParts(historyText);
  const headers = countArchivableHeaders(tasksPart);
  if (entries.size >= headers) return null;
  return `el parser solo reconoció ${entries.size} de ${headers} sección(es) archivables; se aborta sin escribir para no perder historial`;
}

function renderHistoryFile(changeName, entries, reviewNotes) {
  const lines = [
    "<!-- generado/actualizado por scripts/docs-sync.mjs; archivo histórico fuera del contexto por defecto -->",
    "",
    `# Historial detallado de tareas (\`${changeName}\`)`,
    "",
    "Este archivo conserva las crónicas completas (`Resultado`, deltas y notas extensas de revisión) extraídas de `tasks.md` para mantener ligero el contexto de los agentes.",
    "",
  ];
  for (const [taskId, text] of entries) {
    lines.push(`### ${taskId}`, "", text, "");
  }
  if (reviewNotes) {
    lines.push("## Notas de revisión archivadas", "", reviewNotes.trim(), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

async function syncAndValidateTasks() {
  for (const entry of (await readdir(CHANGES, { withFileTypes: true })).sort((a, b) =>
    asciiCompare(a.name, b.name),
  )) {
    if (!entry.isDirectory()) continue;
    const changeName = entry.name;
    const tasksPath = path.join(CHANGES, changeName, "tasks.md");
    const historyPath = path.join(CHANGES, changeName, "tasks-history.md");
    const rawTasks = await readFile(tasksPath, "utf8").catch(() => null);
    if (rawTasks === null) continue;

    const tasksText = rawTasks.replace(/\r\n/g, "\n");
    const existingHistory = (await readFile(historyPath, "utf8").catch(() => "")).replace(/\r\n/g, "\n");
    const { entries: historyEntries, reviewNotes: existingReviewNotes } = parseHistoryEntries(existingHistory);
    if (existingHistory) {
      const coverageError = historyCoverageError(existingHistory, historyEntries);
      if (coverageError) {
        errors.push(`openspec/changes/${changeName}/tasks-history.md: ${coverageError}`);
        continue;
      }
    }

    const taskLines = tasksText.split("\n");
    const updatedLines = [];
    const archivedReviewBlocks = [];
    let compactedCount = 0;
    let inRevisiones = false;

    for (let i = 0; i < taskLines.length; i++) {
      const line = taskLines[i];
      if (MUTATION_MARKER_RE.test(line)) {
        errors.push(`openspec/changes/${changeName}/tasks.md:${i + 1}: contiene marcador de mutación sin limpiar`);
      }

      if (/^##\s+Revisiones\b/.test(line)) {
        inRevisiones = true;
        updatedLines.push(line);
        continue;
      }
      if (inRevisiones && /^##\s+/.test(line)) {
        inRevisiones = false;
      }

      // En ## Revisiones solo se conservan las filas de la tabla ("| ... |") y líneas en blanco simples;
      // las crónicas narrativas ("### ...", bullets, párrafos) se archivan en tasks-history.md.
      if (inRevisiones) {
        const trimmed = line.trim();
        if (trimmed === "" || trimmed.startsWith("|")) {
          // Evitar múltiples líneas en blanco seguidas dentro de la tabla de revisiones
          if (trimmed === "" && updatedLines.length > 0 && updatedLines[updatedLines.length - 1].trim() === "") {
            continue;
          }
          updatedLines.push(line);
        } else {
          archivedReviewBlocks.push(line);
          compactedCount += 1;
        }
        continue;
      }

      const { line: newLine, archived } = compactTaskLine(line);
      updatedLines.push(newLine);
      if (archived) {
        compactedCount += 1;
        const prev = historyEntries.get(archived.taskId);
        if (!prev || archived.fullTrace.length >= prev.length) {
          historyEntries.set(archived.taskId, archived.fullTrace);
        } else if (!prev.includes(archived.fullTrace)) {
          historyEntries.set(archived.taskId, `${prev}\n\n${archived.fullTrace}`);
        }
      }
    }

    let mergedReviewNotes = existingReviewNotes;
    if (archivedReviewBlocks.length > 0) {
      const blockText = archivedReviewBlocks.join("\n").trim();
      if (!mergedReviewNotes) {
        mergedReviewNotes = blockText;
      } else if (!mergedReviewNotes.includes(blockText)) {
        mergedReviewNotes = `${mergedReviewNotes}\n\n${blockText}`;
      }
    }

    const newTasksText = `${updatedLines.join("\n").trimEnd()}\n`;
    if (checkOnly) {
      if (newTasksText !== tasksText) {
        // Aviso suave en --check: no rompe CI por longitud de trazas, pero avisa para ejecutar docs-sync.mjs
        warnings.push(
          `openspec/changes/${changeName}/tasks.md tiene ${compactedCount} traza(s)/nota(s) larga(s) que se pueden archivar ejecutando \`node scripts/docs-sync.mjs\``,
        );
      }
    } else if (newTasksText !== tasksText) {
      await writeFile(tasksPath, newTasksText, "utf8");
      if (historyEntries.size > 0 || mergedReviewNotes) {
        await writeFile(historyPath, renderHistoryFile(changeName, historyEntries, mergedReviewNotes), "utf8");
      }
      console.log(
        `openspec/changes/${changeName}/tasks.md: ${compactedCount} elemento(s) archivado(s) en tasks-history.md`,
      );
    }
  }
}

const COMMAND_CLOSINGS = [
  "coordinar.md",
  "curar.md",
  "openspec-review.md",
  "revisar.md",
];

async function checkCommandClosings() {
  const dir = path.join(ROOT, ".opencode", "commands");
  if ((await readdir(dir).catch(() => null)) === null) return;
  for (const name of COMMAND_CLOSINGS) {
    const rel = `.opencode/commands/${name}`;
    const text = await readFile(path.join(dir, name), "utf8").catch(() => null);
    if (text === null) {
      errors.push(`${rel} no existe: todo comando del harness debe cerrar con --siguiente`);
      continue;
    }
    if (!text.includes("<!-- cierre:siguiente -->")) {
      errors.push(`${rel} no declara el cierre con --siguiente (<!-- cierre:siguiente -->)`);
    }
  }
}

if (checkOnly) await checkCommandClosings();

// `comandos.md` es opcional por defecto (docs.commandLog); si existe o se
// activa explícitamente, se valida cabecera, filas e IDs y ≤1 pendiente.
async function checkCommandLogs() {
  const entries = await readdir(CHANGES, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const rel = `openspec/changes/${entry.name}/${COMMAND_LOG_FILE}`;
    const raw = await readFile(path.join(CHANGES, entry.name, COMMAND_LOG_FILE), "utf8").catch(() => null);
    if (raw === null) {
      if (DOCS_CONFIG.commandLog === true) {
        errors.push(`${rel} no existe: todo cambio activo registra sus comandos (--registra)`);
      }
      continue;
    }
    const { hasHeader, rows: logRows } = parseCommandLog(raw);
    if (!hasHeader) {
      errors.push(`${rel} no tiene la tabla de comandos`);
      continue;
    }
    if (logRows.length === 0) errors.push(`${rel} no tiene ninguna fila`);
    const ids = new Set();
    let pending = 0;
    for (const row of logRows) {
      if (!COMMAND_LOG_STATES.has(row.estado)) errors.push(`${rel}: fila ${row.id} con estado "${row.estado}"`);
      if (!COMMAND_LOG_ORIGINS.has(row.origen)) errors.push(`${rel}: fila ${row.id} con origen "${row.origen}"`);
      if (!/^C\d+$/.test(row.id)) errors.push(`${rel}: fila con ID "${row.id}" (formato C1, C2…)`);
      else if (ids.has(row.id)) errors.push(`${rel}: ID duplicado ${row.id}`);
      ids.add(row.id);
      if (row.estado === "pendiente") pending += 1;
    }
    if (pending > 1) errors.push(`${rel}: ${pending} filas pendientes (solo puede haber una)`);
  }
}

if (checkOnly) await checkCommandLogs();

await syncAndValidateTasks();

// ------------------------------------------------------------- MEMORY.md (avance)

async function taskCounts() {
  const counts = new Map();
  for (const entry of await readdir(CHANGES, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(CHANGES, entry.name, "tasks.md");
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) continue;
    const done = text.split("\n").filter((l) => /^- \[[xX]\]/.test(l)).length;
    const total = text.split("\n").filter((l) => /^- \[[ xX]\]/.test(l)).length;
    counts.set(entry.name, { done, total });
  }
  return counts;
}

const counts = await taskCounts();
const memory = (await readFile(MEMORY, "utf8")).replace(/\r\n/g, "\n");
const rowRe = /^(\|\s*`)([^`]+)(`\s*\|\s*)(\d+)\/(\d+)(\s*\|.*)$/;
const seen = new Set();
let corrected = 0;

const isMainBranch = IS_MAIN_BRANCH;

const memoryText = memory
  .split("\n")
  .map((line) => {
    const m = rowRe.exec(line);
    if (!m) return line;
    const name = m[2];
    const real = counts.get(name);
    if (!real) {
      warnings.push(`MEMORY.md: la fila "${name}" no tiene tasks.md`);
      return line;
    }
    seen.add(name);
    if (`${m[4]}/${m[5]}` === `${real.done}/${real.total}`) return line;
    corrected += 1;
    const fixed = `${m[1]}${name}${m[3]}${real.done}/${real.total}${m[6]}`;
    if (checkOnly) {
      warnings.push(
        `MEMORY.md: "${name}" dice ${m[4]}/${m[5]} y tasks.md tiene ${real.done}/${real.total} (se actualiza en ${MAIN_BRANCH} al cerrar/archivar el cambio con \`node scripts/docs-sync.mjs\`)`,
      );
    }
    return fixed;
  })
  .join("\n");

for (const name of counts.keys()) {
  if (!seen.has(name)) warnings.push(`MEMORY.md: no hay fila para el cambio "${name}"`);
}

if (checkOnly) {
  // El desfase de cifras en MEMORY.md es aviso suave (ya registrado fila a fila)
  // para no romper CI tras mergear bloques; se sincroniza al cerrar/archivar el cambio.
} else if (isMainBranch) {
  if (memoryText !== memory) {
    await writeFile(MEMORY, memoryText, "utf8");
    console.log(`MEMORY.md: ${corrected} fila(s) corregida(s)`);
  } else {
    console.log("MEMORY.md: al día");
  }
} else {
  console.log(
    `MEMORY.md: en ${CURRENT_BRANCH ?? "HEAD"} no se escribe; se actualiza en ${MAIN_BRANCH} al cerrar el cambio`,
  );
}

// Higiene de contexto: líneas son aviso suave; caracteres totales y longitud de línea son error duro
const memoryMaxLines = DOCS_CONFIG.limits.memoryMaxLines;
const memoryMaxChars = DOCS_CONFIG.limits.memoryMaxChars;
const memoryLineCount = memoryText.split("\n").length;
const memoryCharCount = memoryText.length;
if (memoryLineCount > memoryMaxLines) {
  warnings.push(
    `MEMORY.md tiene ${memoryLineCount} líneas (orientación: ≤${memoryMaxLines} líneas para no cargar contexto de inicio)`,
  );
}
if (memoryMaxChars > 0 && memoryCharCount > memoryMaxChars) {
  errors.push(
    `MEMORY.md tiene ${memoryCharCount} caracteres (máximo ${memoryMaxChars}: mueve detalle histórico a docs/)`,
  );
}
const agentsMaxLines = DOCS_CONFIG.limits.agentsMaxLines;
const agentsMaxChars = DOCS_CONFIG.limits.agentsMaxChars;
const agentsMaxLineChars = DOCS_CONFIG.limits.agentsMaxLineChars;
const agentsRaw = await readFile(AGENTS_FILE, "utf8").catch(() => "");
if (agentsRaw) {
  const agentsNormalized = agentsRaw.replace(/\r\n/g, "\n");
  const agentsLines = agentsNormalized.split("\n");
  const agentsLineCount = agentsLines.length;
  const agentsCharCount = agentsNormalized.length;
  if (agentsLineCount > agentsMaxLines) {
    warnings.push(
      `AGENTS.md tiene ${agentsLineCount} líneas (orientación: ≤${agentsMaxLines} líneas)`,
    );
  }
  if (agentsMaxChars > 0 && agentsCharCount > agentsMaxChars) {
    errors.push(
      `AGENTS.md tiene ${agentsCharCount} caracteres (máximo ${agentsMaxChars}: mueve reglas de stack o procedimientos a comandos/docs/)`,
    );
  }
  if (agentsMaxLineChars > 0) {
    for (let i = 0; i < agentsLines.length; i += 1) {
      const line = agentsLines[i];
      if (line.trimStart().startsWith("|")) continue;
      if (line.length > agentsMaxLineChars) {
        errors.push(
          `AGENTS.md:${i + 1} tiene ${line.length} caracteres (máximo ${agentsMaxLineChars} por línea: divide el párrafo o mueve el detalle a un comando/doc)`,
        );
      }
    }
  }
}

// ------------------------------------------------------------------------ salida

for (const w of warnings) console.warn(`aviso: ${w}`);
if (errors.length > 0) {
  console.error(`\n${errors.length} problema(s):`);
  for (const e of errors) console.error(`- ${e}`);
  process.exit(1);
}
console.log("Documentación y memoria conformes.");

