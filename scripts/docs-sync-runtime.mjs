import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// La raíz se resuelve desde el entrypoint (`docs-sync.mjs`) para conservar la
// ruta con la que se invocó aunque `scripts/` sea un enlace simbólico; los
// módulos importados pueden resolver su ruta real y perder esa referencia.
const ENTRY_FILE =
  process.argv[1] && path.basename(process.argv[1]).toLowerCase() === "docs-sync.mjs"
    ? path.resolve(process.argv[1])
    : fileURLToPath(import.meta.url);
export const ROOT = path.resolve(path.dirname(ENTRY_FILE), "..");
export const CONFIG_PATH = path.join(ROOT, "harness.config.json");

export const DEFAULT_AUTOMATION = {
  openPr: "ask",
  merge: "ask",
  pauseAfterHard: true,
  ambiguity: "fail",
  domainCollision: "stop",
};

export const DEFAULT_MODELS = {
  implementHard: null,
  implementNormal: null,
  implementFast: null,
  reviewHard: null,
  reviewNormal: null,
  reviewFast: null,
};

export const DEFAULT_DOCS_CONFIG = {
  dir: "docs",
  indexFile: "docs/index.md",
  memoryFile: "MEMORY.md",
  agentsFile: "AGENTS.md",
  changesDir: "openspec/changes",
  mainBranch: "main",
  commandLog: false,
  reviewCopyDir: ".review",
  automation: { ...DEFAULT_AUTOMATION },
  models: { ...DEFAULT_MODELS },
  excludedDirs: {},
  limits: {
    maxResultChars: 240,
    memoryMaxLines: 85,
    memoryMaxChars: 6500,
    agentsMaxLines: 125,
    agentsMaxChars: 14000,
    agentsMaxLineChars: 450,
  },
  mutationMarkerPattern: "\\b(Mutaci[oó]n temporal|TODO:\\s*revertir)\\b",
};

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Valida la configuración ya interpretada. Una configuración presente pero
// ilegible no se sustituye en silencio por los valores por defecto: la entrada
// canónica la rechaza (E08) y el CLI falla cerrado antes de cualquier modo.
export function validateDocsConfig(parsed) {
  if (!isPlainObject(parsed)) return "la raíz debe ser un objeto JSON";
  if (parsed.docs !== undefined && !isPlainObject(parsed.docs)) return "docs debe ser un objeto";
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
    if (parsed[key] !== undefined && !isPlainObject(parsed[key])) return `${key} debe ser un objeto`;
  }
  if (docs.excludedDirs !== undefined && !isPlainObject(docs.excludedDirs)) {
    return "docs.excludedDirs debe ser un objeto";
  }
  if (docs.limits !== undefined) {
    if (!isPlainObject(docs.limits)) return "docs.limits debe ser un objeto";
    for (const [key, value] of Object.entries(docs.limits)) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return `docs.limits.${key} debe ser un número`;
      }
    }
  }
  return null;
}

export async function loadDocsConfig() {
  let raw;
  try {
    raw = await readFile(CONFIG_PATH, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { config: DEFAULT_DOCS_CONFIG, error: null };
    return {
      config: DEFAULT_DOCS_CONFIG,
      error: `harness.config.json no se pudo leer: ${err.message}`,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      config: DEFAULT_DOCS_CONFIG,
      error: `harness.config.json no es JSON válido: ${err.message}`,
    };
  }
  const problem = validateDocsConfig(parsed);
  if (problem !== null) {
    return { config: DEFAULT_DOCS_CONFIG, error: `harness.config.json inválido: ${problem}` };
  }
  const docs = parsed?.docs ?? {};
  return {
    config: {
      ...DEFAULT_DOCS_CONFIG,
      ...docs,
      reviewCopyDir: parsed?.reviewCopyDir ?? docs.reviewCopyDir ?? DEFAULT_DOCS_CONFIG.reviewCopyDir,
      automation: {
        ...DEFAULT_AUTOMATION,
        ...(parsed?.automation ?? {}),
      },
      models: {
        ...DEFAULT_MODELS,
        ...(parsed?.models ?? {}),
      },
      excludedDirs: docs.excludedDirs ?? DEFAULT_DOCS_CONFIG.excludedDirs,
      limits: {
        ...DEFAULT_DOCS_CONFIG.limits,
        ...(docs.limits ?? {}),
      },
    },
    error: null,
  };
}

// La configuración y la rama se resuelven en initRuntime(); importar este
// módulo no lee disco ni lanza git. Los bindings exportados son live y se
// actualizan al llamar a initRuntime().
export let DOCS_CONFIG = DEFAULT_DOCS_CONFIG;
export let CONFIG_ERROR = null;
export let DOCS = path.join(ROOT, DOCS_CONFIG.dir);
export let INDEX = path.join(ROOT, DOCS_CONFIG.indexFile);
export let MEMORY = path.join(ROOT, DOCS_CONFIG.memoryFile);
export let AGENTS_FILE = path.join(ROOT, DOCS_CONFIG.agentsFile);
export let CHANGES = path.join(ROOT, DOCS_CONFIG.changesDir);
export let MAIN_BRANCH = DOCS_CONFIG.mainBranch || "main";
export let EXCLUDED_DIRS = DOCS_CONFIG.excludedDirs;

// Los índices compartidos (`docs/index.md` y `MEMORY.md`) solo se escriben en la
// rama principal. En un carril, en una PR o en HEAD detached local se validan,
// pero no se tocan: así dos carriles no chocan por el mismo fichero. Sin git
// (tests aislados, copia suelta) se mantiene el comportamiento de escritura.
export function gitBranchState() {
  const inside = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (inside.error || inside.status !== 0 || (inside.stdout ?? "").trim() !== "true") {
    return { inGit: false, branch: null };
  }
  const result = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status !== 0) return { inGit: true, branch: null };
  const branch = (result.stdout ?? "").trim();
  return { inGit: true, branch: branch && branch !== "HEAD" ? branch : null };
}

export let BRANCH_STATE = { inGit: false, branch: null };
export let CURRENT_BRANCH = null;
export let IS_MAIN_BRANCH = true;

export async function initRuntime() {
  const loaded = await loadDocsConfig();
  DOCS_CONFIG = loaded.config;
  CONFIG_ERROR = loaded.error;
  DOCS = path.join(ROOT, DOCS_CONFIG.dir);
  INDEX = path.join(ROOT, DOCS_CONFIG.indexFile);
  MEMORY = path.join(ROOT, DOCS_CONFIG.memoryFile);
  AGENTS_FILE = path.join(ROOT, DOCS_CONFIG.agentsFile);
  CHANGES = path.join(ROOT, DOCS_CONFIG.changesDir);
  MAIN_BRANCH = DOCS_CONFIG.mainBranch || "main";
  EXCLUDED_DIRS = DOCS_CONFIG.excludedDirs;
  BRANCH_STATE = gitBranchState();
  CURRENT_BRANCH = BRANCH_STATE.branch;
  IS_MAIN_BRANCH = !BRANCH_STATE.inGit
    ? !process.env.GITHUB_REF_NAME || process.env.GITHUB_REF_NAME === MAIN_BRANCH
    : CURRENT_BRANCH !== null
      ? CURRENT_BRANCH === MAIN_BRANCH
      : process.env.GITHUB_REF_NAME === MAIN_BRANCH;
  return loaded;
}
