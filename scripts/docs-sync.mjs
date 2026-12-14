#!/usr/bin/env node
// Mantiene sincronizados los índices con sus fuentes:
//   - docs/index.md  ← frontmatter de docs/**/*.md
//   - MEMORY.md      ← columnas "hechas/total" de la tabla de avance, contadas en
//                      openspec/changes/*/tasks.md
//
//   node scripts/docs-sync.mjs           corrige lo que esté desfasado
//   node scripts/docs-sync.mjs --check   solo valida; falla si algo no cuadra
//   node scripts/docs-sync.mjs --estado  tabla determinista de estado, secuencia de
//                                        comandos del usuario y siguiente comando;
//                                        por defecto se acota al carril actual si se
//                                        ejecuta dentro de un worktree (auto);
//                                        flags: --self | --all | --lane <cambio> [bloque]
//                                               --json | --historial | --fetch
//   node scripts/docs-sync.mjs --siguiente [--self|--all|--lane <cambio> [bloque]] [--fetch]
//                                        siguiente comando recomendado y motivo
//   node scripts/docs-sync.mjs --decide  [--self|--all|--lane <cambio> [bloque]] [--fetch]
//                                        decisión determinista en JSON para el coordinador
//                                        (estado, acción, lote de tareas, modelo y prompt)
//   node scripts/docs-sync.mjs --registra <cambio> --comando "<texto>"
//                            --estado-registro <pendiente|ejecutado|bloqueado|omitido>
//                            [--origen <usuario|propuesto>] [--autor "<texto>"]
//                            [--nota "<texto>"] [--id <C1>]
//                                        traza de comandos en
//                                        openspec/changes/<cambio>/comandos.md
//   node scripts/docs-sync.mjs --cierre [<cambio>] --comando "<texto>"
//                            [--estado-registro <ejecutado|bloqueado|omitido>]
//                            [--origen <usuario|propuesto>] [--autor "<texto>"]
//                            [--nota "<texto>"] [--fetch]
//                                        cierra comando en 1 llamada: registra,
//                                        calcula --siguiente y anota pendiente
//
// Reglas:
// - Todo .md bajo docs/ lleva frontmatter con `type` (excepto index.md y los
//   directorios excluidos, que se indexan como carpeta).
// - `stale_after` es opcional; si existe y ya pasó, el documento está caducado.
// - En MEMORY.md solo se reescriben los números `hechas/total` de las filas que
//   casan con un cambio de openspec. No se toca nada más del fichero.
// - `docs/index.md` y `MEMORY.md` son ficheros compartidos: solo se escriben en
//   la rama principal (al cerrar/archivar el cambio con `/curar` o `/opsx-archive`).
//   En `--check`, su desfase emite aviso pero nunca rompe el CI.

import { lstatSync, realpathSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = path.join(ROOT, "harness.config.json");

const DEFAULT_AUTOMATION = {
  openPr: "ask",
  merge: "ask",
  pauseAfterHard: true,
  ambiguity: "fail",
  domainCollision: "stop",
};

const DEFAULT_MODELS = {
  implementHard: null,
  implementNormal: null,
  implementFast: null,
  reviewHard: null,
  reviewNormal: null,
  reviewFast: null,
};

const DEFAULT_DOCS_CONFIG = {
  dir: "docs",
  indexFile: "docs/index.md",
  memoryFile: "MEMORY.md",
  agentsFile: "AGENTS.md",
  changesDir: "openspec/changes",
  mainBranch: "main",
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

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Valida la configuración ya interpretada. Una configuración presente pero
// ilegible no se sustituye en silencio por los valores por defecto: la entrada
// canónica la rechaza (E08) y el CLI falla cerrado antes de cualquier modo.
function validateDocsConfig(parsed) {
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

async function loadDocsConfig() {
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

const { config: DOCS_CONFIG, error: CONFIG_ERROR } = await loadDocsConfig();
const DOCS = path.join(ROOT, DOCS_CONFIG.dir);
const INDEX = path.join(ROOT, DOCS_CONFIG.indexFile);
const MEMORY = path.join(ROOT, DOCS_CONFIG.memoryFile);
const AGENTS_FILE = path.join(ROOT, DOCS_CONFIG.agentsFile);
const CHANGES = path.join(ROOT, DOCS_CONFIG.changesDir);
const MAIN_BRANCH = DOCS_CONFIG.mainBranch || "main";
const EXCLUDED_DIRS = DOCS_CONFIG.excludedDirs;

// Los índices compartidos (`docs/index.md` y `MEMORY.md`) solo se escriben en la
// rama principal. En un carril, en una PR o en HEAD detached local se validan,
// pero no se tocan: así dos carriles no chocan por el mismo fichero. Sin git
// (tests aislados, copia suelta) se mantiene el comportamiento de escritura.
function gitBranchState() {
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

const BRANCH_STATE = gitBranchState();
const CURRENT_BRANCH = BRANCH_STATE.branch;
const IS_MAIN_BRANCH = !BRANCH_STATE.inGit
  ? !process.env.GITHUB_REF_NAME || process.env.GITHUB_REF_NAME === MAIN_BRANCH
  : CURRENT_BRANCH !== null
    ? CURRENT_BRANCH === MAIN_BRANCH
    : process.env.GITHUB_REF_NAME === MAIN_BRANCH;

// ---------------------------------------------------------------- plan (vista ejecutable)
//   node scripts/docs-sync.mjs --plan <cambio>
// Imprime a stdout un JSON con las tareas de tasks.md (bloque, nivel, estado,
// dependencias) y las que están listas para empezar. No escribe nada.
// Dependencias: se declaran en la línea como `dep: 8.9a, 9.15`; sin declaración,
// cada tarea depende de la anterior de su bloque.

const TASK_LINE_RE = /^- \[( |x|X)\]\s+([0-9]+(?:\.[0-9]+)*[a-z]?)(?:\s+(.*))?$/;
const BLOCK_RE = /^##\s+(\d+)\.\s*(.+)$/;
const TASK_DEP_RE = /\bdep:\s*([0-9A-Za-z.\s,;]+)/i;
const TASK_LEVEL_RE = /\[(HARD|FAST)\]/;
const TASK_TEST_RE = /(?<!\bsin\s)(?:\(\s*test:\s*([^)]+?)\s*\)|\btest:\s*([a-z0-9_+,-]+))/i;
const TASK_EXTERNAL_RE = /\(\s*externa\s*\)/i;
const VALID_TEST_LAYERS = new Set(["unit", "integration", "e2e", "none"]);

function parseTaskTestLayers(head) {
  const m = TASK_TEST_RE.exec(head);
  if (!m) return { layers: null, invalid: null };
  const raw = (m[1] ?? m[2] ?? "").trim();
  const parts = raw
    .split("+")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return { layers: null, invalid: raw || "(vacío)" };
  const unique = [...new Set(parts)];
  const hasInvalid = unique.some((p) => !VALID_TEST_LAYERS.has(p));
  const mixesNone = unique.includes("none") && unique.length > 1;
  if (hasInvalid || mixesNone) return { layers: null, invalid: raw };
  return { layers: unique, invalid: null };
}

function parseBlockMetadataLine(rawLine, block) {
  const content = rawLine.trim().replace(/^>\s*/, "");
  for (const segment of content.split(/\s*(?:·|\||;)\s*/)) {
    const entregaMatch = /^entrega:\s*(.+)$/i.exec(segment);
    if (entregaMatch) {
      block.entrega = entregaMatch[1].trim();
      continue;
    }
    const domMatch = /^dominios?:\s*(.+)$/i.exec(segment);
    if (domMatch) {
      block.dominios = domMatch[1]
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
  }
}

function buildBlockWarnings(blocks, tasks) {
  const warnings = [];
  for (const blk of blocks) {
    if (!blk.entrega || blk.dominios.length === 0) {
      warnings.push(
        `bloque ${blk.numero}: falta '> Entrega: ... · Dominios: ...' bajo el encabezado`,
      );
    }
    if (blk.totalTareas > 8) {
      warnings.push(
        `bloque ${blk.numero}: ${blk.totalTareas} tareas (>8); divide el bloque o justifica en Entrega que es un barrido homogéneo`,
      );
    } else if (blk.tareasRevisionBloque > 6) {
      warnings.push(
        `bloque ${blk.numero}: ${blk.tareasRevisionBloque} tareas NORMAL/[FAST] acumuladas en una sola revisión de bloque (>6)`,
      );
    }
    if (blk.totalTareas === 1 && blocks.length > 1) {
      const onlyTask = tasks.find((t) => t.bloque === blk.numero);
      if (onlyTask?.nivel === "FAST") {
        warnings.push(
          `bloque ${blk.numero}: micro-bloque de 1 sola tarea [FAST]; valora agruparla en un bloque adyacente afín`,
        );
      }
    }
    const missingTest = tasks
      .filter((t) => t.bloque === blk.numero && t.estado === "pendiente" && !t.test && !t.testInvalido)
      .map((t) => t.id);
    if (missingTest.length > 0) {
      warnings.push(
        `bloque ${blk.numero}: tareas pendientes sin capa (test: unit|integration|e2e|none): ${missingTest.join(", ")}`,
      );
    }
  }
  return warnings;
}

function parseTaskPlan(text, change) {
  const blocks = [];
  const tasks = [];
  let block = null;
  for (const rawLine of text.replace(/\r\n/g, "\n").split("\n")) {
    const b = BLOCK_RE.exec(rawLine);
    if (b) {
      block = {
        numero: Number(b[1]),
        titulo: b[2].trim(),
        entrega: null,
        dominios: [],
        totalTareas: 0,
        tareasRevisionBloque: 0,
        dependeDeBloques: [],
      };
      blocks.push(block);
      continue;
    }
    if (/^##\s+/.test(rawLine)) {
      block = null;
      continue;
    }
    if (block && rawLine.trim().startsWith(">")) {
      parseBlockMetadataLine(rawLine, block);
      continue;
    }
    const m = TASK_LINE_RE.exec(rawLine);
    if (!m) continue;
    const [, mark, id, rest = ""] = m;
    const head = rest.split("— [Agente:")[0];
    const explicit = (TASK_DEP_RE.exec(head)?.[1] ?? "")
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter((s) => /^[0-9]+(\.[0-9]+)*[a-z]?$/.test(s));
    const parsedTest = parseTaskTestLayers(head);
    const externa = TASK_EXTERNAL_RE.test(head);
    const body = head
      .replace(TASK_DEP_RE, "")
      .replace(TASK_TEST_RE, "")
      .replace(TASK_EXTERNAL_RE, "")
      .replace(/\s+/g, " ")
      .trim();
    const task = {
      id,
      bloque: block ? block.numero : null,
      nivel: TASK_LEVEL_RE.exec(head)?.[1] ?? "NORMAL",
      test: parsedTest.layers,
      externa,
      estado: mark.trim() === "" ? "pendiente" : "hecha",
      deps: explicit,
      depsExplicitas: [...explicit],
      texto: body.slice(0, 160),
    };
    if (parsedTest.invalid !== null) task.testInvalido = parsedTest.invalid;
    tasks.push(task);
  }
  // Dependencia implícita: dentro de un bloque, la tarea anterior.
  for (let i = 1; i < tasks.length; i += 1) {
    const prev = tasks[i - 1];
    const cur = tasks[i];
    if (cur.bloque !== null && cur.bloque === prev.bloque && !cur.deps.includes(prev.id)) {
      cur.deps.push(prev.id);
    }
  }
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const blk of blocks) {
    const blkTasks = tasks.filter((t) => t.bloque === blk.numero);
    blk.totalTareas = blkTasks.length;
    blk.tareasRevisionBloque = blkTasks.filter((t) => t.nivel !== "HARD").length;
    const depBlocks = new Set();
    for (const t of blkTasks) {
      for (const d of t.deps) {
        const depTask = byId.get(d);
        if (depTask && depTask.bloque !== null && depTask.bloque !== blk.numero) {
          depBlocks.add(depTask.bloque);
        }
      }
    }
    blk.dependeDeBloques = [...depBlocks].sort((a, b) => a - b);
  }
  const siguientes = tasks
    .filter(
      (t) =>
        !t.externa &&
        t.estado === "pendiente" &&
        t.deps.every((d) => byId.get(d)?.estado === "hecha"),
    )
    .map((t) => ({ id: t.id, bloque: t.bloque, nivel: t.nivel, test: t.test }));
  const externas = tasks.filter((t) => t.externa && t.estado === "pendiente").map((t) => t.id);
  const avisos = buildBlockWarnings(blocks, tasks);
  return {
    cambio: change,
    fuente: `${DOCS_CONFIG.changesDir}/${change}/tasks.md`.replace(/\\/g, "/"),
    generadoPor: "scripts/docs-sync.mjs --plan",
    bloques: blocks,
    tareas: tasks,
    siguientes,
    externas,
    avisos,
  };
}

function planProblems(plan) {
  const problems = [];
  const seenBlocks = new Set();
  for (const blk of plan.bloques) {
    if (seenBlocks.has(blk.numero)) {
      problems.push(`bloque repetido: ## ${blk.numero}.`);
    }
    seenBlocks.add(blk.numero);
    if (blk.totalTareas === 0) {
      problems.push(`bloque vacío sin tareas: ## ${blk.numero}. ${blk.titulo}`);
    }
  }
  const ids = new Set();
  for (const t of plan.tareas) {
    if (ids.has(t.id)) problems.push(`id repetido: ${t.id}`);
    ids.add(t.id);
    if (t.bloque === null) problems.push(`tarea fuera de un bloque "## N.": ${t.id}`);
    if (t.testInvalido) {
      problems.push(
        `tarea ${t.id}: etiqueta test inválida "${t.testInvalido}" (usa unit, integration, e2e o none; combinables con +, sin mezclar none)`,
      );
    }
    const onlyNone = Array.isArray(t.test) && t.test.length === 1 && t.test[0] === "none";
    if (t.externa && !onlyNone) {
      problems.push(
        `tarea ${t.id}: la etiqueta (externa) exige (test: none); una verificación externa no se prueba en local`,
      );
    }
  }
  const byId = new Map(plan.tareas.map((t) => [t.id, t]));
  for (const t of plan.tareas) {
    for (const d of t.deps) {
      const target = byId.get(d);
      if (!target) {
        problems.push(`${t.id} depende de ${d}, que no existe`);
      } else if (t.bloque !== null && target.bloque !== null && target.bloque > t.bloque) {
        problems.push(
          `dependencia invertida entre bloques: ${t.id} (bloque ${t.bloque}) depende de ${d} (bloque ${target.bloque})`,
        );
      } else if (!t.externa && target.externa) {
        const explicita = (t.depsExplicitas ?? []).includes(d);
        problems.push(
          explicita
            ? `tarea ${t.id}: no puede depender explícitamente de la verificación externa ${d}; se verifica tras desplegar y no bloquea tareas implementables`
            : `tarea ${t.id}: hereda la dependencia implícita de la verificación externa ${d} (mismo bloque); la verificación externa va al final del bloque`,
        );
      }
    }
  }
  const state = new Map(plan.tareas.map((t) => [t.id, 0]));
  const visit = (id, trail) => {
    const s = state.get(id);
    if (s === 2) return;
    if (s === 1) {
      problems.push(`ciclo de dependencias: ${[...trail, id].join(" > ")}`);
      return;
    }
    state.set(id, 1);
    for (const d of byId.get(id)?.deps ?? []) {
      if (byId.has(d)) visit(d, [...trail, id]);
    }
    state.set(id, 2);
  };
  for (const t of plan.tareas) visit(t.id, []);
  return [...new Set(problems)];
}

// ---------------------------------------------------------------- estado (vista determinista)
//   node scripts/docs-sync.mjs --estado
// Tabla fija por cambio activo y una única línea `COMANDO:`. No escribe nada.
// Solo lee tasks.md, MEMORY.md, git y gh; un bloqueo deja el comando en `—`.

function safeRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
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

function asciiCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function runCommandIn(cwd, command, args, allowStatus = [0]) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status === null) return null;
  if (!allowStatus.includes(result.status)) return null;
  return (result.stdout ?? "").trim();
}

function runCommand(command, args, allowStatus = [0]) {
  return runCommandIn(ROOT, command, args, allowStatus);
}

function gitOutput(args) {
  return runCommand("git", args);
}

// ---------------------------------------------------------- entrada canónica (D2)
// La entrada `--estado --canonical-status` repite, antes de consultar,
// refrescar o construir el estado, las comprobaciones del adaptador: mismo
// repositorio por directorio común, motor del árbol principal, rama
// configurada, archivos versionados y limpios, rutas reales dentro del árbol y
// configuración interpretable. Es una lectura puntual: no repara, no cambia
// ramas ni refs y no escribe; cualquier fallo termina con código 2.
function lstatOrNull(targetPath) {
  try {
    return lstatSync(targetPath);
  } catch {
    return null;
  }
}

function assertCanonicalStatus() {
  const reject = (message) => {
    console.error(`--canonical-status rechazado: ${message}`);
    process.exit(2);
  };

  if (CONFIG_ERROR) reject(CONFIG_ERROR);

  const engineFile = fileURLToPath(import.meta.url);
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
  const cleanPaths = ["scripts/docs-sync.mjs"];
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
function mainBranchBehindOrigin(mainRoot) {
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

function engineRootPath() {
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
function staleMainState(staleness, scope, gitCtx) {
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

function ghOutput(args) {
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
function resolveGitContext(cwd = process.cwd()) {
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

function detectCurrentContext(gitCtx, changes, reviewCopyDir) {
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

function memoryOrder(text) {
  const order = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (m) order.push(m[1]);
  }
  return order;
}

function sortChanges(changes, order) {
  return [...changes].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia === -1 && ib === -1) return asciiCompare(a, b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

function laneFor(change, branches, mergedBranches = [], worktrees = new Map()) {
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
function laneForBlock(change, block, branches) {
  const names = [`feat/${change}-${block}`, `paralelo/${change}-${block}`];
  return branches.find((branch) => names.includes(branch)) ?? null;
}

/** Ramas de `origin` sin el prefijo, para ver carriles de otros clones. */
function remoteBranchNames(merged = false) {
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

function fetchOriginIfRequested(shouldFetch) {
  if (!shouldFetch) return "not-requested";
  if (gitOutput(["remote", "get-url", "origin"]) === null) return "no-remote";
  const out = gitOutput(["fetch", "--prune", "origin"]);
  if (out === null) {
    console.error("aviso: no se pudo actualizar origin con --fetch; se usa el estado local");
    return "failed";
  }
  return "ok";
}

function worktreePaths() {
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

function openPullRequests() {
  const out = ghOutput(["pr", "list", "--state", "open", "--limit", "100", "--json", "number,headRefName"]);
  if (out === null) return null;
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

function pullRequestFor(lane, prs) {
  if (!lane || !prs) return null;
  return prs
    .filter((pr) => pr.headRefName === lane)
    .sort((a, b) => a.number - b.number)[0] ?? null;
}

function evaluateCheckStates(states) {
  if (states.length === 0) return "—";
  const failed = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
  const pending = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "EXPECTED", "REQUESTED"]);
  if (states.some((state) => failed.has(state))) return "rojo";
  if (states.some((state) => pending.has(state))) return "en curso";
  if (states.every((state) => ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(state))) return "verde";
  return "?";
}

function ciState(prNumber, lane = null) {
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

function laneDirty(lane, worktrees) {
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
function workspaceState(dir) {
  if (!dir) return "unknown";
  const out = runCommandIn(dir, "git", ["status", "--porcelain"]);
  if (out === null) return "unknown";
  return out.length > 0 ? "dirty" : "clean";
}

// `merge-base --is-ancestor` devuelve 1 para "no es ancestro": es evidencia
// negativa, no un fallo. Cualquier otro código o error es consulta desconocida.
function gitExitCode(args) {
  const result = spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status === null) return null;
  return result.status;
}

const PR_STATE_LABEL = { open: "abierta", merged: "integrada", closed: "cerrada sin integrar" };
const FIX_PR_STATE_RANK = { open: 0, merged: 1, closed: 2 };

// PRs de la corrección enfocada: consulta acotada por rama y base concretas.
// No descarga el historial completo ni consulta carriles ajenos; un fallo del
// proveedor o un JSON inválido es `unavailable`, nunca "sin PR".
function queryFixPullRequests(branch) {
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
function pickFixPullRequest(prs, tip) {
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
function fixContextStatus(branch, worktree) {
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
function fixReason(contextStatus, sourceLabel) {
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
function fetchWarning(fetchState) {
  if (fetchState === "failed") return "no se pudo actualizar origin";
  if (fetchState === "no-remote") return "sin remoto configurado";
  if (fetchState !== "ok") return "referencia local sin actualizar (sin --fetch)";
  return null;
}

// Advertencias legibles del contexto de corrección: reutiliza las mismas frases
// que la ficha humana para que el JSON y el texto no diverjan.
function fixContextWarnings(contextStatus, fetchState) {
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

function planSummary(plan) {
  const done = plan.tareas.filter((task) => task.estado === "hecha").length;
  const total = plan.tareas.length;
  const pending = plan.tareas.filter((task) => task.estado === "pendiente");
  const block = pending.length > 0
    ? Math.min(...pending.map((task) => task.bloque).filter(Number.isFinite))
    : Math.max(...plan.bloques.map((b) => b.numero).filter(Number.isFinite));
  // Una tarea `(externa)` no la ejecuta el implementer: no cuenta para dar un
  // bloque por hecho ni para decidir el merge/archivo.
  const implementables = plan.tareas.filter((task) => !task.externa);
  return {
    done,
    total,
    block: Number.isFinite(block) ? String(block) : "—",
    implementablesDone: implementables.filter((task) => task.estado === "hecha").length,
    implementablesTotal: implementables.length,
    externas: plan.externas ?? [],
  };
}

function externalPendingReason(ids) {
  return `verificación externa pendiente (${ids.join(", ")})`;
}

function nextTaskCommand(row, plan) {
  const next = plan.siguientes[0];
  if (!next) return null;
  // Una tarea `[HARD]` se ejecuta sola; el resto se encadena por bloque. El
  // único comando de implementación es `/coordinar`, con tarea o con bloque.
  if (next.nivel === "HARD") return `/coordinar ${row.change} ${next.id}`;
  return `/coordinar ${row.change} ${next.bloque}`;
}

function rowCommand(row, plan) {
  // La puerta de artefactos manda: `Ahora` o una tabla ilegible detienen la
  // recomendación; una corrección pendiente exige re-revisión aunque el
  // veredicto anterior estuviera aprobado.
  const gateState = row.artifactsGate?.state ?? "clear";
  if (gateState === "invalid" || gateState === "blocked") return "—";
  if (gateState === "pending-review") {
    // D4/D5: si el contador automático de rondas exige decisión humana, la
    // re-revisión no se recomienda; humano, JSON y decisor comparten la parada.
    if (row.reviewBlock) return "—";
    return `/openspec-review ${row.change}`;
  }
  // El archivo exige la revisión de artefactos aprobada: un cambio completo sin
  // `APROBADO` vuelve a revisión en vez de saltar al archivo.
  if (row.review.status !== "approved") return `/openspec-review ${row.change}`;
  if (
    row.estado === "bloqueado" ||
    row.estado === "esperando" ||
    row.estado === "aparcado" ||
    row.estado === "mergear"
  ) {
    return "—";
  }
  if (row.pendingHardReview) return `/revisar ${row.change} ${row.pendingHardReview.id}`;
  if (row.estado === "externo") return "—";
  if (row.estado === "completo") return `/opsx-archive ${row.change}`;
  return nextTaskCommand(row, plan) ?? "—";
}

function commandReason(row, plan) {
  if (row.estado === "bloqueado" || row.estado === "esperando" || row.estado === "mergear") {
    return row.motivo;
  }
  if (row.artifactsGate?.state === "pending-review") {
    return `hallazgos de artefactos corregidos: pendiente de re-revisión (${formatArtifactFindings(row.artifactsGate.pendingReviewFindings)})`;
  }
  if (row.estado === "aparcado") return "sin tarea lista: revisa dependencias o divide la tarea";
  if (row.review.status !== "approved") {
    return row.review.status === "changes"
      ? "revisión con CAMBIOS NECESARIOS: corrige los artefactos y repite /openspec-review"
      : "artefactos sin revisar";
  }
  if (row.pendingHardReview) {
    return row.pendingHardReview.status === "changes"
      ? `revisión [HARD] ${row.pendingHardReview.id} con CAMBIOS NECESARIOS: corrige y repite /revisar`
      : `revisión pendiente de tarea [HARD] ${row.pendingHardReview.id}`;
  }
  if (row.estado === "completo") {
    return row.pendingCloseBlock !== null
      ? `todas las tareas están hechas (al archivar se retira el carril mergeado del bloque ${row.pendingCloseBlock})`
      : "todas las tareas están hechas";
  }
  if (row.estado === "externo") return externalPendingReason(row.externas ?? []);
  const next = plan.siguientes[0];
  if (!next) return "—";
  if (row.pendingCloseBlock !== null && row.needsLane) {
    return `siguiente tarea lista del bloque ${next.bloque} (cerrará el carril ${row.pendingCloseBlock} y abrirá el ${next.bloque})`;
  }
  if (row.needsLane) {
    return `siguiente tarea lista del bloque ${next.bloque} (abrirá el carril)`;
  }
  return `siguiente tarea lista del bloque ${next.bloque}`;
}

// Secuencia de acciones del usuario, con su estado. Se dibuja un tramo por
// bloque del plan: revisión de artefactos, implementación de cada bloque (que
// abre el carril y retira el anterior mergeado automáticamente), merge humano
// de la PR del bloque (`mergear bloque N`) y archivo (que retira cualquier
// carril mergeado pendiente). Un bloque está hecho cuando lo están todas sus
// tareas y su merge cuando la rama ya entró en la rama principal, así que los
// bloques ya cerrados siguen visibles (`[hecho]`) en vez de desaparecer al
// avanzar. `[siguiente]` marca el `COMANDO` recomendado o el `mergear bloque N`
// cuando `ESTADO === "mergear"`; en estado `bloqueado`, `esperando` o `aparcado`
// no se marca ninguno. Las tareas `(externa)` no cuentan para dar el bloque por
// hecho y añaden un paso `verificación externa (<ids>)` antes del archivo.
// La verificación (`/opsx-verify`) es advisory y la cubren
// la revisión y los gates del cierre de bloque más el CI de la PR; la curación
// se registra en el commit de archivo. Los comandos de git, carril, gates y PR
// los ejecuta el coordinador y no aparecen aquí. `comandos.md` es auditoría y
// no se lee: el plan de tareas es la fuente de verdad.
function userSequence(row, plan) {
  const blocks = [...new Set(plan.tareas.map((task) => task.bloque))]
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const next = plan.siguientes[0];
  const nextBlock = next?.bloque;
  const unmergedBlocks = row.unmergedBlocks ?? [];
  const blockPrs = row.blockPrs ?? new Map();
  const reviewCommand = `/openspec-review ${row.change}`;
  // Una revisión aprobada solo cierra su paso cuando la puerta de artefactos
  // está clara: con `Ahora`, corrección pendiente o tabla ilegible, el paso de
  // revisión vuelve a quedar pendiente.
  const reviewClear =
    row.review.status === "approved" && (row.artifactsGate?.state ?? "clear") === "clear";
  const steps = [
    {
      command: reviewCommand,
      done: reviewClear,
      isNext: !reviewClear && row.command === reviewCommand,
    },
  ];
  for (const block of blocks) {
    const tasks = plan.tareas.filter((task) => task.bloque === block);
    const implementationTasks = tasks.filter((task) => !task.externa);
    const pendingReviewInBlock = row.pendingHardReview?.bloque === block;
    // Un bloque está hecho cuando lo están todas sus tareas implementables: la
    // verificación externa se ejecuta tras desplegar y no la cierra el implementer.
    const done =
      !pendingReviewInBlock &&
      implementationTasks.length > 0 &&
      implementationTasks.every((task) => task.estado === "hecha");
    const merged = done && !unmergedBlocks.includes(block);
    // El tramo del bloque en curso usa el comando real (`/coordinar` con tarea
    // `[HARD]` o con bloque, o `/revisar` si queda pendiente revisar una `[HARD]`);
    // los bloques cerrados se resumen como `/coordinar`, que es la unidad de bloque.
    const implementation = pendingReviewInBlock
      ? row.command
      : block === nextBlock && /^\/coordinar\b/.test(row.command)
        ? row.command
        : `/coordinar ${row.change} ${block}`;
    steps.push({
      command: implementation,
      done,
      isNext: !done && row.command === implementation,
    });
    const prNumber = blockPrs.get(block);
    const mergeLabel = prNumber ? `mergear bloque ${block} (#${prNumber})` : `mergear bloque ${block}`;
    steps.push({
      command: mergeLabel,
      done: merged,
      isNext: !merged && row.estado === "mergear" && row.mergeBlock === block,
    });
  }
  // La verificación externa va antes del archivo: mientras quede alguna tarea
  // `(externa)` pendiente no se propone `/opsx-archive`.
  const externalBlocks = [
    ...new Set(plan.tareas.filter((task) => task.externa).map((task) => task.bloque)),
  ]
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const externalsNext =
    plan.siguientes.length === 0 && !["bloqueado", "esperando", "aparcado"].includes(row.estado);
  for (const block of externalBlocks) {
    const externalTasks = plan.tareas.filter((task) => task.externa && task.bloque === block);
    const pendingTasks = externalTasks.filter((task) => task.estado === "pendiente");
    const ids = (pendingTasks.length > 0 ? pendingTasks : externalTasks).map((task) => task.id);
    steps.push({
      command: `verificación externa (${ids.join(", ")})`,
      done: pendingTasks.length === 0,
      isNext: pendingTasks.length > 0 && externalsNext,
    });
  }
  const archiveCmd = `/opsx-archive ${row.change}`;
  steps.push({
    command: archiveCmd,
    done: false,
    isNext: row.command === archiveCmd,
  });

  const nextIndex = steps.findIndex((step) => !step.done && step.isNext);
  return steps.map(({ command, done }, index) => ({
    command,
    done,
    status: done ? "hecho" : index === nextIndex ? "siguiente" : "pendiente",
  }));
}

async function archivedChangeNames(changesDir = CHANGES) {
  const entries = await readdir(path.join(changesDir, "archive"), { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(asciiCompare);
}

// Filas de los cambios ya archivados: solo tareas y bloque, sin carril, PR ni
// secuencia. Se añaden al final con `--estado --historial`.
async function archivedRows(changesDir = CHANGES) {
  const names = await archivedChangeNames(changesDir);
  const rows = [];
  for (const change of names) {
    const raw = await readFile(path.join(changesDir, "archive", change, "tasks.md"), "utf8").catch(() => null);
    if (raw === null) continue;
    const { done, total, block } = planSummary(parseTaskPlan(raw, change));
    rows.push({
      change,
      done,
      total,
      block,
      lane: null,
      pr: null,
      prUnknown: false,
      ci: "—",
      estado: "archivado",
      motivo: "—",
    });
  }
  return rows;
}

function curationPending(memory) {
  const match = memory.match(/^\s*[-*]\s+\*\*Curación\*\*:\s*(.+)$/m);
  return match ? match[1].trim() : null;
}

// Lector compartido de la puerta de artefactos. Se carga una sola vez: la
// entrada canónica lo importa después de validarlo (H13) y los modos locales
// usan la copia de su propio motor. No se duplica el parser ni hay fallback a
// otra copia cuando la canónica falla.
let artifactGateModule = null;

async function ensureArtifactGate(readerPath = path.join(ROOT, "scripts", "artifact-review.mjs")) {
  if (artifactGateModule) return artifactGateModule;
  try {
    artifactGateModule = await import(pathToFileURL(readerPath).href);
  } catch (error) {
    console.error(`no se pudo cargar el lector de artefactos (${readerPath}): ${error.message}`);
    process.exit(2);
  }
  return artifactGateModule;
}

// Identifica los hallazgos bloqueantes. Un ID repetido en varias filas o rondas
// se distingue con la ronda cuando consta y, si no, con la posición de la fila.
function formatArtifactFindings(findings) {
  const counts = new Map();
  for (const finding of findings) counts.set(finding.id, (counts.get(finding.id) ?? 0) + 1);
  return findings
    .map((finding) => {
      if ((counts.get(finding.id) ?? 0) === 1) return finding.id;
      if (finding.round) return `${finding.id} (ronda ${finding.round})`;
      return `${finding.id} (fila ${finding.position})`;
    })
    .join(", ");
}

function artifactGateSummary(gate) {
  if (!gate) return null;
  return {
    state: gate.state,
    blockIds: gate.blockIds ?? [],
    pendingIds: gate.pendingIds ?? [],
    problem: gate.problem ?? null,
  };
}

// Lee la tabla `## Revisiones` para comprobar el último veredicto de cada tarea
// (soporta IDs sueltos, `(delta)`, listas `1.1, 1.2`, rangos `1.1-1.3` / `1.1–1.3`
// y alcances de bloque `bloque N`). Se usa para exigir `/revisar` en tareas `[HARD]`
// hechas dentro del bloque en curso o sin mergear.
function readTaskReviews(tasksText, plan) {
  const lines = tasksText.replace(/\r\n/g, "\n").split("\n");
  const orderedIds = plan.tareas.map((task) => task.id);
  const verdicts = new Map();
  let inRevisiones = false;
  for (const line of lines) {
    if (/^##\s+Revisiones\b/.test(line)) {
      inRevisiones = true;
      continue;
    }
    if (inRevisiones && /^##\s+/.test(line)) break;
    if (!inRevisiones || !line.startsWith("|")) continue;
    const match = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/.exec(line);
    if (!match) continue;
    const rawScope = match[1].trim();
    const rawVerdict = match[2].trim();
    if (/^alcance$/i.test(rawScope) || /^-+$/.test(rawScope) || /^artefactos$/i.test(rawScope)) {
      continue;
    }
    const status = /^aprobado\b/i.test(rawVerdict) ? "approved" : "changes";
    const cleaned = rawScope.replace(/\s*\(delta\)\s*/gi, " ").trim();
    const blockMatch = /\bbloque\s+(\d+)\b/i.exec(cleaned);
    if (blockMatch) {
      const blockNum = Number(blockMatch[1]);
      for (const task of plan.tareas) {
        if (task.bloque === blockNum) verdicts.set(task.id, status);
      }
    }
    for (const part of cleaned.split(/[,;/+]+/)) {
      const token = part.trim();
      if (!token) continue;
      const rangeMatch = /^([0-9]+(?:\.[0-9]+)*[a-z]?)\s*[-–]\s*([0-9]+(?:\.[0-9]+)*[a-z]?)$/.exec(token);
      if (rangeMatch) {
        const startIdx = orderedIds.indexOf(rangeMatch[1]);
        const endIdx = orderedIds.indexOf(rangeMatch[2]);
        if (startIdx !== -1 && endIdx !== -1 && startIdx <= endIdx) {
          for (let i = startIdx; i <= endIdx; i += 1) {
            verdicts.set(orderedIds[i], status);
          }
        }
        continue;
      }
      for (const idMatch of token.matchAll(/\b([0-9]+\.[0-9]+[a-z]?)\b/g)) {
        verdicts.set(idMatch[1], status);
      }
    }
  }
  return verdicts;
}

// Detecta bloqueo de revisión en `## Revisiones`: 3 rondas consecutivas de
// `CAMBIOS NECESARIOS` sobre el mismo alcance, o 2 rondas consecutivas con la
// misma `causa: <brief|regla|test|alcance>` (corta antes de quemar una 3.ª).
function readReviewBlock(tasksText) {
  const lines = tasksText.replace(/\r\n/g, "\n").split("\n");
  const historyByScope = new Map();
  let inRevisiones = false;
  for (const line of lines) {
    if (/^##\s+Revisiones\b/.test(line)) {
      inRevisiones = true;
      continue;
    }
    if (inRevisiones && /^##\s+/.test(line)) break;
    if (!inRevisiones || !line.startsWith("|")) continue;
    const match = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/.exec(line);
    if (!match) continue;
    const rawScope = match[1].trim();
    const rawVerdict = match[2].trim();
    if (/^alcance$/i.test(rawScope) || /^-+$/.test(rawScope) || /^artefactos$/i.test(rawScope)) {
      continue;
    }
    const scopeKey = rawScope.replace(/\s*\(delta\)\s*/gi, "").replace(/\s+/g, " ").trim();
    if (!historyByScope.has(scopeKey)) historyByScope.set(scopeKey, []);
    const approved = /^aprobado\b/i.test(rawVerdict);
    const causeMatch = /\bcausa:\s*([a-z0-9_-]+)/i.exec(rawVerdict);
    historyByScope.get(scopeKey).push({
      approved,
      cause: causeMatch ? causeMatch[1].toLowerCase() : null,
    });
  }

  for (const [scope, rounds] of historyByScope) {
    let trailingChanges = 0;
    const trailingCauses = [];
    for (let i = rounds.length - 1; i >= 0; i -= 1) {
      if (rounds[i].approved) break;
      trailingChanges += 1;
      trailingCauses.push(rounds[i].cause);
    }
    if (trailingChanges >= 3) {
      return { scope, rounds: trailingChanges, cause: trailingCauses[0] };
    }
    if (trailingChanges >= 2 && trailingCauses[0] && trailingCauses[0] === trailingCauses[1]) {
      return { scope, rounds: trailingChanges, cause: trailingCauses[0] };
    }
  }
  return null;
}

function pendingHardReviewFor(plan, taskReviews, unmergedBlocks, currentBlock, done, total) {
  const activeBlock = Number(currentBlock);
  for (const task of plan.tareas) {
    if (task.externa) continue;
    if (task.nivel !== "HARD" || task.estado !== "hecha") continue;
    const inUnmergedBlock = unmergedBlocks.includes(task.bloque);
    const inActiveIncompleteBlock = done < total && Number.isFinite(activeBlock) && task.bloque === activeBlock;
    if (!inUnmergedBlock && !inActiveIncompleteBlock) continue;
    const status = taskReviews.get(task.id);
    if (status !== "approved") {
      return { id: task.id, bloque: task.bloque, status: status ?? "missing" };
    }
  }
  return null;
}

function archivedHint(names) {
  if (names.length === 0) return null;
  return `ARCHIVADOS: ${names.length} (último: ${names[names.length - 1]}) — usa --historial para verlos`;
}

function formatOtherLane(other) {
  const blockPart = other.block && other.block !== "—" ? `bloque ${other.block}` : "sin bloque";
  const lanePart = other.lane ? other.lane : "sin carril";
  const prPart = other.pr ? ` · #${other.pr}` : "";
  const statePart = other.remoteOnly ? `${other.estado} (origin)` : other.estado;
  return `- ${other.change} · ${blockPart} · ${lanePart}${prPart} · ${statePart} · ${other.motivo ?? "—"}`;
}

function formatEstado(rows, command, reason = "—", hint = null, curation = null, extra = {}) {
  const { headerLine = null, others = [] } = extra;
  // Las etiquetas de estado se alinean a la más larga (`[pendiente]`).
  const statusWidth = Math.max(
    ...rows.flatMap((row) => (row.sequence ?? []).map((step) => step.status.length + 2)),
    8,
  );
  const sequences = rows
    .filter((row) => Array.isArray(row.sequence) && row.sequence.length > 0)
    .map((row) => {
      const progress = row.total > 0 ? ` · ${row.done}/${row.total}` : "";
      return [
        `SECUENCIA ${row.change}${progress}`,
        ...row.sequence.map((step) => `[${step.status}]`.padEnd(statusWidth + 1) + step.command),
      ].join("\n");
    });
  const summaryLines = [
    `COMANDO: ${command}`,
    `MOTIVO: ${reason}`,
    ...(curation ? [`CURACIÓN: ${curation}`] : []),
    ...(hint ? [hint] : []),
  ];
  const sections = [summaryLines.join("\n")];
  if (sequences.length > 0) sections.push(sequences.join("\n\n"));
  if (others.length > 0) {
    sections.push(["OTROS CARRILES", ...others.map(formatOtherLane)].join("\n"));
  }
  const footer = sections.join("\n\n");
  const prefix = headerLine ? `${headerLine}\n\n` : "";
  // Sin filas no se dibuja tabla: la cabecera (ficha de corrección o explicación
  // del contexto) y el pie describen el estado. Una fila de guiones simularía
  // tareas inexistentes; solo se pinta tabla cuando hay datos reales.
  if (rows.length === 0) {
    return `${prefix}\`\`\`text\n${footer}\n\`\`\`\n`;
  }
  // Tabla con anchos fijos: en Markdown vale igual, pero en la terminal
  // monospaciada deja las columnas alineadas.
  const header = ["CAMBIO", "TAREAS", "BLOQUE", "CARRIL", "PR", "CI", "ESTADO", "MOTIVO"];
  const body = rows.map((row) => {
    const tasks = row.total === 0 ? "—" : `${row.done}/${row.total}`;
    const lane = row.lane ? `\`${row.lane}\`` : "—";
    const pr = row.pr ? `#${row.pr}` : row.prUnknown ? "?" : "—";
    return [`\`${row.change}\``, tasks, row.block, lane, pr, row.ci, row.estado, row.motivo];
  });
  const widths = header.map((title, index) =>
    Math.max(title.length, ...body.map((cells) => cells[index].length)),
  );
  const renderRow = (cells) => `| ${cells.map((cell, i) => cell.padEnd(widths[i])).join(" | ")} |`;
  const table = [renderRow(header), `|${widths.map((w) => "-".repeat(w + 2)).join("|")}|`, ...body.map(renderRow)];
  return `${prefix}${table.join("\n")}\n\n\`\`\`text\n${footer}\n\`\`\`\n`;
}

function formatEstadoJson(state) {
  const serializeRow = (row) => ({
    change: row.change,
    done: row.done,
    total: row.total,
    block: row.block,
    lane: row.lane,
    pr: row.pr,
    prUnknown: row.prUnknown,
    ci: row.ci,
    estado: row.estado,
    motivo: row.motivo,
    command: row.command ?? "—",
    reason: row.reason ?? "—",
    sequence: row.sequence ?? [],
    artifacts: artifactGateSummary(row.artifactsGate),
  });
  return `${JSON.stringify(
    {
      scope: state.scope,
      current: state.current,
      engine: state.engine,
      contextStatus: state.contextStatus ?? null,
      warnings: state.warnings ?? [],
      automation: DOCS_CONFIG.automation,
      rows: state.rows.map(serializeRow),
      others: state.others,
      command: state.command,
      reason: state.reason,
      hint: state.hint,
      curation: state.curation,
      // Aditivo y solo en la parada canónica: el resto de la salida conserva
      // exactamente sus claves.
      ...(state.freshness ? { freshness: state.freshness } : {}),
    },
    null,
    2,
  )}\n`;
}

async function listActiveChangesFrom(changesDir) {
  const entries = await readdir(changesDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && entry.name !== "archive")
    .map((entry) => entry.name);
}

function exitScopeError(message, candidates = []) {
  console.error(message);
  if (candidates.length > 0) {
    console.error("Cambios/carriles activos:");
    for (const item of candidates) console.error(`- ${item}`);
  }
  process.exit(2);
}

async function buildEstado(historico = false, options = {}) {
  // La entrada canónica ya validó e importó su lector; aquí solo se consume. En
  // los modos locales se carga la copia del propio motor.
  const gateReader = await ensureArtifactGate();
  const requestedScope = options.scope ?? "auto";
  const requestedChange = options.laneChange ?? null;
  const requestedBlock = options.laneBlock ?? null;
  // Procedencia de las refs Git compartida por la ficha humana y `warnings`.
  const fetchState = options.fetchState ?? "not-requested";
  const gitCtx = resolveGitContext(options.cwd ?? process.cwd());
  // D2: la consulta canónica lee el checkout del árbol principal; con esa copia
  // por detrás de su referencia remota no se evalúa nada (ni filas, ni PRs, ni
  // comando) y se explica la parada. Sin refs frescas la comprobación refleja
  // el último fetch (solo `--fetch` actualiza refs; no hay fetch implícito). Los
  // modos locales no pasan `engineMode` y conservan su comportamiento.
  if (options.engineMode === "canonical") {
    const staleness = mainBranchBehindOrigin(gitCtx.mainRoot);
    if (staleness !== null) return staleMainState(staleness, requestedScope, gitCtx);
  }
  // D2: la consulta canónica lee el checkout del árbol principal; con esa copia
  // por detrás de su referencia remota no se evalúa nada (ni filas, ni PRs, ni
  // comando) y se explica la parada. Sin refs frescas la comprobación refleja
  // el último fetch (solo `--fetch` actualiza refs; no hay fetch implícito). Los
  // modos locales no pasan `engineMode` y conservan su comportamiento.
  const mainChangesDir = path.join(gitCtx.mainRoot, DOCS_CONFIG.changesDir);
  const currentChangesDir = path.join(gitCtx.currentWorktree, DOCS_CONFIG.changesDir);
  const mainMemoryPath = path.join(gitCtx.mainRoot, DOCS_CONFIG.memoryFile);
  const memory =
    (await readFile(mainMemoryPath, "utf8").catch(() => null)) ??
    (await readFile(MEMORY, "utf8").catch(() => ""));
  const order = memoryOrder(memory);
  const discovered = new Set([
    ...(await listActiveChangesFrom(mainChangesDir)),
    ...(samePath(currentChangesDir, mainChangesDir) ? [] : await listActiveChangesFrom(currentChangesDir)),
  ]);
  const changes = sortChanges([...discovered], order);
  const localBranches = (gitOutput(["branch", "--format=%(refname:short)"]) ?? "")
    .split("\n")
    .filter(Boolean);
  const localBranchSet = new Set(localBranches);
  const localMergedIntoMain = (gitOutput(["branch", "--merged", MAIN_BRANCH, "--format=%(refname:short)"]) ?? "")
    .split("\n")
    .filter(Boolean);
  const localMergedIntoOriginMain = (
    gitOutput(["branch", "--merged", `origin/${MAIN_BRANCH}`, "--format=%(refname:short)"]) ?? ""
  )
    .split("\n")
    .filter(Boolean);
  // Un carril puede existir solo en `origin` (otro clon). Se une a las ramas
  // locales para que `--estado` no lo trate como inexistente, pero el estado
  // mergeado de `origin/*` solo aplica a ramas sin copia local: una rama local
  // con commits sin empujar nunca queda marcada como mergeada por un `origin/*` atrasado.
  const remoteOnlyMerged = remoteBranchNames(true).filter((name) => !localBranchSet.has(name));
  const branches = [...new Set([...localBranches, ...remoteBranchNames()])];
  const mergedBranches = [
    ...new Set([...localMergedIntoMain, ...localMergedIntoOriginMain, ...remoteOnlyMerged]),
  ];
  const worktrees = worktreePaths();
  const ctx = detectCurrentContext(gitCtx, changes, DOCS_CONFIG.reviewCopyDir);

  let effectiveScope = "all";
  let focusChange = null;
  let focusBlock = null;
  if (requestedScope === "all") {
    effectiveScope = "all";
  } else if (requestedScope === "lane" || requestedScope === "lane-if-active") {
    if (!requestedChange || !changes.includes(requestedChange)) {
      if (requestedScope === "lane-if-active") {
        effectiveScope = ctx.kind === "lane" ? "self" : ctx.kind === "main" ? "all" : ctx.kind;
        if (effectiveScope === "self") {
          focusChange = ctx.change;
          focusBlock = ctx.block;
        }
      } else {
        exitScopeError(`no existe el cambio activo "${requestedChange ?? ""}"`, changes);
      }
    } else {
      effectiveScope = "lane";
      focusChange = requestedChange;
      focusBlock = requestedBlock;
    }
  } else if (requestedScope === "self") {
    if (ctx.kind !== "lane") {
      const detail =
        ctx.kind === "review-copy"
          ? "estás en una copia de revisión, no en un carril de implementación"
          : ctx.kind === "detached"
            ? "HEAD está detached; no se puede resolver un carril"
            : ctx.kind === "fix"
              ? `la rama ${ctx.branch} es una urgencia fuera de OpenSpec`
              : ctx.kind === "main"
                ? `estás en ${MAIN_BRANCH}; usa --all o --lane <cambio> [bloque]`
                : `la rama ${ctx.branch ?? "actual"} no corresponde a ningún carril OpenSpec`;
      exitScopeError(`--self requiere estar dentro de un carril: ${detail}`, changes);
    }
    effectiveScope = "self";
    focusChange = ctx.change;
    focusBlock = ctx.block;
  } else {
    // Modo auto: en un carril usa `self`; en la rama principal usa `all`; en
    // copia de revisión, HEAD detached, fix/<tema> o rama ajena no propone comando.
    if (ctx.kind === "lane") {
      effectiveScope = "self";
      focusChange = ctx.change;
      focusBlock = ctx.block;
    } else if (ctx.kind === "main") {
      effectiveScope = "all";
    } else {
      effectiveScope = ctx.kind;
    }
  }

  const lanes = changes
    .map((change) => laneFor(change, branches, mergedBranches, worktrees))
    .filter(Boolean);
  const needPrs = lanes.length > 0 || ctx.kind === "fix";
  const prs = needPrs ? openPullRequests() : [];
  const allRows = [];
  for (const change of changes) {
    const isFocused = effectiveScope === "all" || change === focusChange;
    const lane =
      (effectiveScope === "self" && change === focusChange && ctx.branch ? ctx.branch : null) ??
      (effectiveScope === "lane" && change === focusChange && focusBlock !== null
        ? laneForBlock(change, focusBlock, branches)
        : null) ??
      laneFor(change, branches, mergedBranches, worktrees);
    // Si el carril activo del cambio tiene worktree abierto y aún no está
    // mergeado, lee el `tasks.md` del worktree para mostrar el avance real
    // aunque `/estado` se invoque desde la raíz (`main`).
    const activeWorktree = lane && !mergedBranches.includes(lane) ? worktrees.get(lane) : null;
    const remoteOnlyLane = Boolean(lane && !mergedBranches.includes(lane) && !localBranchSet.has(lane) && !activeWorktree);
    const worktreeTasksPath = activeWorktree
      ? path.join(activeWorktree, DOCS_CONFIG.changesDir, change, "tasks.md")
      : null;
    const remoteTasksSpec = remoteOnlyLane
      ? `origin/${lane}:${DOCS_CONFIG.changesDir.replace(/\\/g, "/")}/${change}/tasks.md`
      : null;
    const raw =
      (worktreeTasksPath ? await readFile(worktreeTasksPath, "utf8").catch(() => null) : null) ??
      (remoteTasksSpec ? gitOutput(["show", remoteTasksSpec]) : null) ??
      (await readFile(path.join(mainChangesDir, change, "tasks.md"), "utf8").catch(() => null)) ??
      (await readFile(path.join(currentChangesDir, change, "tasks.md"), "utf8").catch(() => null));
    if (raw === null) continue;
    const plan = parseTaskPlan(raw, change);
    const gate = gateReader.readArtifactGate(raw);
    const review = { status: gate.review.status, verdict: gate.review.verdict };
    const artifactsGate = {
      state: gate.state,
      blockIds: gate.findings.blockIds,
      pendingIds: gate.findings.pendingIds,
      problem: gate.findings.problem,
      blockedFindings: gate.findings.blockedFindings,
      pendingReviewFindings: gate.findings.pendingReviewFindings,
    };
    const taskReviews = readTaskReviews(raw, plan);
    const {
      done,
      total,
      block,
      implementablesDone,
      implementablesTotal,
      externas,
    } = planSummary(plan);
    const implementationComplete =
      implementablesTotal > 0 && implementablesDone === implementablesTotal;
    const next = plan.siguientes[0];
    const blockLane = next ? laneForBlock(change, next.bloque, branches) : null;
    const needsLane = Boolean(next) && !blockLane;
    const allBlocks = [...new Set(plan.tareas.map((task) => task.bloque))]
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    if (effectiveScope === "lane" && change === focusChange && focusBlock !== null && !allBlocks.includes(focusBlock)) {
      exitScopeError(
        `el cambio "${change}" no tiene bloque ${focusBlock}`,
        allBlocks.map((b) => `${change} ${b}`),
      );
    }
    const openMergedBlocks = [];
    const unmergedBlocks = [];
    const blockPrs = new Map();
    for (const b of allBlocks) {
      const bLane = laneForBlock(change, b, branches);
      if (!bLane) continue;
      const bPr = pullRequestFor(bLane, prs);
      if (bPr) blockPrs.set(b, bPr.number);
      if (mergedBranches.includes(bLane)) {
        if (worktrees.has(bLane)) openMergedBlocks.push(b);
      } else {
        unmergedBlocks.push(b);
      }
    }
    const pendingCloseBlock = openMergedBlocks[0] ?? null;
    let previousBlock = null;
    let previousBlockUnmerged = false;
    if (next && next.bloque > 1) {
      previousBlock = next.bloque - 1;
      const previousBranch = laneForBlock(change, previousBlock, branches);
      previousBlockUnmerged = previousBranch !== null && !mergedBranches.includes(previousBranch);
    }
    // Un cambio con todas las tareas hechas no se archiva hasta que su carril
    // está en la rama principal: la PR y el merge son decisión humana y el
    // estado entra en `mergear` hasta que la rama llega a `mainBranch`.
    let blockUnmerged = false;
    if (implementationComplete) {
      const completeLane = laneForBlock(change, block, branches);
      blockUnmerged = completeLane !== null && !mergedBranches.includes(completeLane);
    }
    const pendingHardReview = pendingHardReviewFor(plan, taskReviews, unmergedBlocks, block, done, total);
    const reviewBlock = readReviewBlock(raw);
    const pr = pullRequestFor(lane, prs);
    // En vistas focalizadas (`self` / `lane`), no consulta el CI de los otros carriles.
    const ci = !isFocused ? "—" : pr ? ciState(pr.number, lane) : lane && prs === null ? "?" : "—";
    const dirty = laneDirty(lane, worktrees);
    let estado = "listo";
    let motivo = "—";
    let mergeBlock = null;
    const focusedBlockTasks =
      ctx.block !== null ? plan.tareas.filter((task) => task.bloque === ctx.block) : [];
    const focusedBlockDone =
      focusedBlockTasks.length > 0 &&
      focusedBlockTasks.filter((task) => !task.externa).every((task) => task.estado === "hecha");
    const isCurrentMergedLane =
      effectiveScope === "self" &&
      change === focusChange &&
      ctx.branch &&
      focusedBlockDone &&
      mergedBranches.includes(ctx.branch);
    if (unmergedBlocks.length > 1) {
      estado = "bloqueado";
      motivo = "dos bloques sin mergear del mismo cambio";
    } else if (isCurrentMergedLane) {
      estado = "mergeado";
      motivo = `carril ya mergeado (cierra el worktree desde ${MAIN_BRANCH})`;
      if (externas.length > 0) motivo = `${motivo}; ${externalPendingReason(externas)}`;
    } else if (artifactsGate.state === "invalid") {
      estado = "bloqueado";
      motivo = `tabla de hallazgos ilegible: ${artifactsGate.problem ?? "no permite identificar alcance y disposición"}`;
    } else if (artifactsGate.state === "blocked") {
      estado = "bloqueado";
      motivo = `hallazgos de artefactos «Ahora» pendientes de corrección (${formatArtifactFindings(artifactsGate.blockedFindings)})`;
    } else if (reviewBlock) {
      estado = "bloqueado";
      motivo =
        reviewBlock.rounds >= 3
          ? `tope de 3 rondas en revisión de ${reviewBlock.scope}`
          : `misma Review-Causa (${reviewBlock.cause}) en 2 rondas de ${reviewBlock.scope}`;
    } else if (ci === "rojo" || dirty === true) {
      estado = "bloqueado";
      motivo = ci === "rojo" ? "CI rojo" : "árbol sucio";
    } else if (ci === "en curso") {
      estado = "esperando";
      motivo = "CI en curso";
    } else if (remoteOnlyLane && !(implementationComplete && blockUnmerged)) {
      estado = "esperando";
      motivo = "carril remoto en origin (otro clon)";
    } else if (pendingHardReview) {
      estado = "listo";
    } else if (implementationComplete) {
      const openMergeBlock = unmergedBlocks[0] ?? null;
      if (openMergeBlock !== null) {
        estado = "mergear";
        mergeBlock = openMergeBlock;
        const mergePr = blockPrs.get(mergeBlock);
        motivo = mergePr
          ? `mergea el bloque ${openMergeBlock} (#${mergePr})`
          : `mergea el bloque ${openMergeBlock}`;
      } else if (externas.length > 0) {
        estado = "externo";
        motivo = externalPendingReason(externas);
      } else {
        estado = "completo";
      }
    } else if (previousBlockUnmerged) {
      estado = "mergear";
      mergeBlock = previousBlock;
      const mergePr = blockPrs.get(mergeBlock);
      motivo = mergePr
        ? `mergea el bloque ${previousBlock} (#${mergePr})`
        : `mergea el bloque ${previousBlock}`;
    } else if (plan.siguientes.length === 0) {
      if (externas.length > 0) {
        estado = "externo";
        motivo = externalPendingReason(externas);
      } else {
        estado = "aparcado";
        motivo = "sin tarea lista";
      }
    }
    const row = {
      change,
      done,
      total,
      block: focusBlock !== null && change === focusChange ? String(focusBlock) : block,
      lane,
      pr: pr?.number ?? null,
      prUnknown: lane !== null && prs === null,
      ci,
      estado,
      motivo,
      mergeBlock,
      blockPrs,
      review,
      reviewBlock,
      artifactsGate,
      pendingHardReview,
      blockLane,
      needsLane,
      previousBlock,
      previousBlockUnmerged,
      openMergedBlocks,
      unmergedBlocks,
      pendingCloseBlock,
      externas,
      remoteOnly: remoteOnlyLane,
      _plan: plan,
      _taskReviews: taskReviews,
    };
    row.command = row.estado === "mergeado" ? "—" : rowCommand(row, plan);
    row.reason = row.estado === "mergeado" ? row.motivo : commandReason(row, plan);
    row.sequence = userSequence(row, plan);
    allRows.push(row);
  }

  const curation = curationPending(memory);
  const toOtherSummary = (row) => ({
    change: row.change,
    block: row.block,
    lane: row.lane,
    pr: row.pr,
    estado: row.estado,
    motivo: row.motivo,
    remoteOnly: Boolean(row.remoteOnly),
  });

  let rows = allRows;
  let others = [];
  let headerLine = null;
  let contextStatus = null;
  let command;
  let reason;
  let current = {
    kind: ctx.kind,
    change: focusChange,
    block: focusBlock,
    branch: ctx.branch,
    worktree: gitCtx.currentWorktree,
  };

  if (effectiveScope === "all") {
    const chosen = rows.find((row) => row.command !== "—") ?? rows[0] ?? null;
    command = chosen?.command ?? (curation ? "/curar" : '/opsx-propose "<descripción>"');
    reason = chosen?.reason ?? (curation ? "hay una tanda de curación pendiente en MEMORY.md" : "no hay ningún cambio activo");
  } else if (effectiveScope === "self" || effectiveScope === "lane") {
    rows = allRows.filter((row) => row.change === focusChange);
    others = allRows.filter((row) => row.change !== focusChange).map(toOtherSummary);
    const focused = rows[0] ?? null;
    const blockLabel = focusBlock ?? focused?.block ?? "—";
    const branchLabel = focused?.lane ?? ctx.branch ?? "sin rama";
    headerLine = `CARRIL: ${focusChange} ${blockLabel} (${branchLabel})`;
    current = {
      kind: effectiveScope === "self" ? "lane" : "explicit-lane",
      change: focusChange,
      block: focusBlock ?? (Number.isFinite(Number(focused?.block)) ? Number(focused.block) : null),
      branch: focused?.lane ?? ctx.branch,
      worktree: effectiveScope === "self" ? gitCtx.currentWorktree : (focused?.lane ? worktrees.get(focused.lane) ?? null : null),
    };
    command = focused?.command ?? "—";
    reason = focused?.reason ?? `sin tareas activas para ${focusChange}`;
  } else {
    // Contextos especiales: review-copy, detached, fix/<tema>, other-branch.
    rows = [];
    others = allRows.map(toOtherSummary);
    command = "—";
    if (effectiveScope === "review-copy") {
      const label = ctx.change ? `${ctx.change} bloque ${ctx.block ?? "?"}` : path.basename(ctx.worktree);
      headerLine = `COPIA DE REVISIÓN: ${label}`;
      reason = "copia congelada de revisión (solo lectura)";
    } else if (effectiveScope === "detached") {
      headerLine = "CARRIL: — (HEAD detached)";
      // Un HEAD desacoplado no demuestra que haya un rebase en curso.
      reason = "HEAD está desacoplado (detached); no implica un rebase en curso. Vuelve a una rama para continuar";
    } else if (effectiveScope === "fix") {
      const fixContext = fixContextStatus(
        ctx.branch,
        worktrees.get(ctx.branch) ?? ctx.worktree,
      );
      contextStatus = fixContext.status;
      const sourceLabel =
        contextStatus.source === "pull-request"
          ? `la PR #${contextStatus.pullRequest.number}`
          : contextStatus.source === "origin-main"
            ? `origin/${MAIN_BRANCH}`
            : MAIN_BRANCH;
      const parts = [ctx.branch];
      if (contextStatus.pullRequest) {
        const pr = contextStatus.pullRequest;
        parts.push(`PR #${pr.number} ${PR_STATE_LABEL[pr.state]}`);
        // CI solo de esta PR y solo si su commit de cabeza es el tip consultado.
        if (fixContext.prHeadMatchesTip) {
          const fixCi = ciState(pr.number, ctx.branch);
          if (fixCi !== "—") parts.push(`CI ${fixCi}`);
        }
      } else if (contextStatus.prLookup === "unavailable") {
        parts.push("información remota no disponible");
      }
      if (contextStatus.integration === "merged") {
        parts.push(
          contextStatus.source === "pull-request"
            ? `integrada por la PR #${contextStatus.pullRequest.number}`
            : `integrada en ${sourceLabel}`,
        );
      } else if (contextStatus.integration === "not-merged") {
        parts.push(`integración pendiente en ${sourceLabel}`);
      } else {
        parts.push("integración sin confirmar");
      }
      if (contextStatus.additionalCommits === true) {
        parts.push("commits posteriores pendientes de integración");
      }
      if (contextStatus.workspace === "dirty") {
        parts.push("trabajo local pendiente");
      } else if (contextStatus.workspace === "unknown") {
        parts.push("estado local desconocido");
      } else if (contextStatus.integration === "merged") {
        parts.push("sin trabajo local pendiente");
      } else {
        parts.push("carpeta limpia");
      }
      // F09: la procedencia de las refs Git es local; sin `--fetch` no se
      // afirma que estén actualizadas y no se hace un fetch implícito. Solo un
      // fetch correcto retira la etiqueta; sin remoto o con fallo se explicita.
      const fetchPhrase = fetchWarning(fetchState);
      if (fetchPhrase) parts.push(fetchPhrase);
      headerLine = `CORRECCIÓN: ${parts.join(" · ")}`;
      reason = fixReason(contextStatus, sourceLabel);
    } else {
      headerLine = `CARRIL: — (${ctx.branch ?? "sin rama"})`;
      reason = `la rama ${ctx.branch ?? "actual"} no corresponde a ningún carril OpenSpec`;
    }
  }

  const archivedNames = await archivedChangeNames(mainChangesDir);
  const hint = historico || effectiveScope !== "all" ? null : archivedHint(archivedNames);
  if (historico && effectiveScope === "all") rows.push(...(await archivedRows(mainChangesDir)));
  // El motor se identifica por su ruta real y por el modo de entrada: `local`
  // cuando se ejecuta la copia del propio worktree, `canonical` cuando el
  // adaptador invocó el motor del árbol principal con `--canonical-status`.
  // Las advertencias reutilizan las mismas frases que la ficha humana para que
  // ambas representaciones coincidan.
  const warnings = contextStatus ? fixContextWarnings(contextStatus, fetchState) : [];
  return {
    scope: effectiveScope,
    current,
    engine: { mode: options.engineMode === "canonical" ? "canonical" : "local", root: engineRootPath() },
    contextStatus,
    warnings,
    headerLine,
    rows,
    others,
    command,
    reason,
    hint,
    curation: effectiveScope === "all" ? curation : null,
  };
}

// ---------------------------------------------------------------- comandos.md (traza por cambio)
//   node scripts/docs-sync.mjs --registra <cambio> --comando "<texto>" \
//        --estado-registro <pendiente|ejecutado|bloqueado|omitido> \
//        [--origen <usuario|propuesto>] [--nota "<texto>"] [--id <C1>]
// Traza de auditoría de los comandos del harness de un cambio. No es la fuente
// de `--estado`: si el registro falta, la secuencia no se rompe.

const COMMAND_LOG_FILE = "comandos.md";
const COMMAND_LOG_PREAMBLE =
  "# Comandos\n\nTraza de los comandos del harness de este cambio: lo propuesto, lo ejecutado, lo bloqueado y lo omitido. Es auditoría, no la fuente de `--estado`.";
const COMMAND_LOG_TABLE =
  "| ID | Fecha y hora | Comando | Estado | Origen | Autor | Nota |\n|---|---|---|---|---|---|---|";
const COMMAND_LOG_STATES = new Set(["pendiente", "ejecutado", "bloqueado", "omitido"]);
const COMMAND_LOG_ORIGINS = new Set(["usuario", "propuesto"]);

function gitAuthor() {
  for (const key of ["user.name", "user.email"]) {
    const result = spawnSync("git", ["config", key], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const value = (result.stdout ?? "").trim();
    if (result.status === 0 && value) return value;
  }
  return "—";
}

function nowStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Divide una fila por `|` no escapados y descarta los bordes vacíos.
function splitCommandRow(line) {
  const cells = [];
  let current = "";
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\" && line[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (line[i] === "|") {
      cells.push(current);
      current = "";
      continue;
    }
    current += line[i];
  }
  cells.push(current);
  return cells.slice(1, -1).map((cell) => cell.trim());
}

function parseCommandLog(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const headerIndex = lines.findIndex((line) => /^\|\s*ID\s*\|/.test(line));
  if (headerIndex === -1) return { hasHeader: false, preamble: text.trimEnd(), rows: [] };
  // La cabecera manda: los `comandos.md` anteriores a la columna `Autor` se
  // siguen leyendo sin migrarlos a mano.
  const header = splitCommandRow(lines[headerIndex]).map((cell) => cell.toLowerCase());
  const column = (name) => header.indexOf(name.toLowerCase());
  const columns = {
    id: column("ID"),
    when: column("Fecha y hora"),
    command: column("Comando"),
    estado: column("Estado"),
    origen: column("Origen"),
    autor: column("Autor"),
    nota: column("Nota"),
  };
  const rows = [];
  for (let i = headerIndex + 2; i < lines.length; i += 1) {
    if (!lines[i].startsWith("|")) break;
    const cells = splitCommandRow(lines[i]);
    const value = (key) => (columns[key] >= 0 ? (cells[columns[key]] ?? "") : "");
    const id = value("id");
    if (!id) continue;
    rows.push({
      id,
      when: value("when"),
      command: value("command"),
      estado: value("estado"),
      origen: value("origen"),
      autor: value("autor"),
      nota: value("nota"),
    });
  }
  return { hasHeader: true, preamble: lines.slice(0, headerIndex).join("\n").trimEnd(), rows };
}

function renderCommandLog({ preamble, rows }) {
  const head = `${preamble || COMMAND_LOG_PREAMBLE}\n\n${COMMAND_LOG_TABLE}`;
  const body = rows.map(
    (row) =>
      `| ${[row.id, row.when, row.command, row.estado, row.origen, row.autor || "—", row.nota || "—"]
        .map((cell) => String(cell).replace(/\|/g, "\\|"))
        .join(" | ")} |`,
  );
  return body.length > 0 ? `${head}\n${body.join("\n")}\n` : `${head}\n`;
}

function nextCommandId(rows) {
  const used = rows
    .map((row) => /^C(\d+)$/i.exec(row.id)?.[1])
    .filter(Boolean)
    .map(Number);
  return `C${used.length > 0 ? Math.max(...used) + 1 : 1}`;
}

// Acepta el nombre del cambio en `openspec/changes/` o, ya archivado, en
// `openspec/changes/archive/<fecha>-<cambio>` para poder registrar el cierre de
// `/opsx-archive` después de moverlo.
async function resolveChangeDir(change) {
  const direct = path.join(CHANGES, change);
  if ((await readFile(path.join(direct, "tasks.md"), "utf8").catch(() => null)) !== null) return direct;
  for (const name of await readdir(path.join(CHANGES, "archive")).catch(() => [])) {
    if (name === change || name.endsWith(`-${change}`)) return path.join(CHANGES, "archive", name);
  }
  return null;
}

async function registerCommand({ change, id, command, estado, origin, autor, note }) {
  // Git Bash (MSYS) convierte un argumento que empieza por `/` en una ruta de
  // Windows; se pasa sin la barra inicial y aquí se restaura.
  const normalized = command.replace(/\s+/g, " ").trim();
  if (/^[A-Za-z]:[\\/]/.test(normalized)) {
    console.error(
      'el comando llegó como ruta de Windows (Git Bash convierte los argumentos que empiezan por "/"): pásalo sin la barra inicial, por ejemplo "coordinar <cambio> <bloque>"',
    );
    process.exit(2);
  }
  command = normalized.startsWith("/") ? normalized : `/${normalized}`;
  if (!COMMAND_LOG_STATES.has(estado)) {
    console.error(`estado inválido: ${estado} (usa ${[...COMMAND_LOG_STATES].join(", ")})`);
    process.exit(2);
  }
  if (origin !== undefined && !COMMAND_LOG_ORIGINS.has(origin)) {
    console.error(`origen inválido: ${origin} (usa ${[...COMMAND_LOG_ORIGINS].join(", ")})`);
    process.exit(2);
  }
  const dir = await resolveChangeDir(change);
  if (dir === null) {
    console.error(`no existe el cambio ${change}`);
    process.exit(2);
  }
  const file = path.join(dir, COMMAND_LOG_FILE);
  const raw = await readFile(file, "utf8").catch(() => null);
  const log = raw === null ? parseCommandLog("") : parseCommandLog(raw);
  const stamp = nowStamp();
  const explicitAuthor = typeof autor === "string" && autor.trim().length > 0 ? autor.trim() : undefined;
  const author = explicitAuthor ?? gitAuthor();
  const key = (text) => text.replace(/\s+/g, " ").trim().replace(/^\/+/, "");
  let row;

  if (id) {
    row = log.rows.find((candidate) => candidate.id.toLowerCase() === id.toLowerCase());
    if (!row) {
      console.error(`${COMMAND_LOG_FILE} no tiene la fila ${id}`);
      process.exit(2);
    }
    row.estado = estado;
    row.when = stamp;
    if (origin) row.origen = origin;
    if (explicitAuthor !== undefined) row.autor = explicitAuthor;
    if (note !== undefined) row.nota = note;
  } else if (estado === "pendiente") {
    // Una propuesta nueva sustituye a la pendiente anterior.
    for (const pending of log.rows) {
      if (pending.estado === "pendiente") pending.estado = "omitido";
    }
    row = {
      id: nextCommandId(log.rows),
      when: stamp,
      command,
      estado,
      origen: origin ?? "propuesto",
      autor: author,
      nota: note ?? "",
    };
    log.rows.push(row);
  } else {
    row = [...log.rows]
      .reverse()
      .find((candidate) => candidate.estado === "pendiente" && key(candidate.command) === key(command));
    if (row) {
      row.estado = estado;
      row.when = stamp;
      if (origin) row.origen = origin;
      row.autor = author;
      if (note !== undefined) row.nota = note;
    } else {
      row = {
        id: nextCommandId(log.rows),
        when: stamp,
        command,
        estado,
        origen: origin ?? "usuario",
        autor: author,
        nota: note ?? "",
      };
      log.rows.push(row);
    }
  }

  await writeFile(file, renderCommandLog(log), "utf8");
  console.log(`${path.relative(ROOT, file).split(path.sep).join("/")}: ${row.id} ${estado}`);
}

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

// `--canonical-status` es el marcador técnico del adaptador `/estado`: solo
// acompaña a una consulta de estado y nunca activa ni redirige acciones de
// escritura o decisión. Se valida antes de despachar para no ejecutar nada.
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

// Una configuración presente pero inválida no se reemplaza por defaults: se
// falla cerrado antes de despachar cualquier modo (E08).
if (CONFIG_ERROR) {
  console.error(CONFIG_ERROR);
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
  if (change && command) {
    await registerCommand({ change, command, estado, origin, autor, note });
  }
  if (nextCommand && nextCommand !== "—") {
    const chosen = rows.find((row) => row.command === nextCommand) ?? null;
    if (chosen) {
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
    const canonicalReader = assertCanonicalStatus();
    try {
      artifactGateModule = await import(pathToFileURL(canonicalReader).href);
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

function modelForLevel(role, level) {
  const models = DOCS_CONFIG.models ?? DEFAULT_MODELS;
  if (role === "implement") {
    if (level === "HARD") return models.implementHard;
    if (level === "FAST") return models.implementFast;
    return models.implementNormal;
  }
  if (level === "HARD") return models.reviewHard;
  if (level === "FAST") return models.reviewFast;
  return models.reviewNormal;
}

function selectBatch(plan, blockNum) {
  if (!plan || !Number.isFinite(blockNum)) return null;
  const blockTasks = plan.tareas.filter((t) => t.bloque === blockNum);
  const doneIds = new Set(plan.tareas.filter((t) => t.estado === "hecha").map((t) => t.id));
  const first = blockTasks.find(
    (t) => !t.externa && t.estado === "pendiente" && t.deps.every((d) => doneIds.has(d)),
  );
  if (!first) return null;

  const level = first.nivel;
  const limit = level === "HARD" ? 1 : level === "FAST" ? 5 : 3;
  const batch = [];
  const simulatedDone = new Set(doneIds);
  for (const task of blockTasks) {
    if (batch.length >= limit) break;
    if (task.externa || task.estado !== "pendiente" || task.nivel !== level) continue;
    if (!task.deps.every((d) => simulatedDone.has(d))) continue;
    batch.push(task);
    simulatedDone.add(task.id);
  }
  if (batch.length === 0) return null;
  return {
    level,
    tasks: batch.map((t) => t.id),
    testLayers: [...new Set(batch.flatMap((t) => t.test ?? []))],
  };
}

function formatScopeRange(ids) {
  if (ids.length === 0) return null;
  if (ids.length === 1) return ids[0];
  return `${ids[0]}-${ids[ids.length - 1]}`;
}

function pendingBlockReview(plan, taskReviews, blockNum) {
  if (!plan || !taskReviews || !Number.isFinite(blockNum)) return null;
  const blockTasks = plan.tareas.filter((t) => t.bloque === blockNum);
  if (blockTasks.length === 0) return null;

  // 1. Toda tarea [HARD] hecha exige revisión inmediata antes de seguir.
  for (const task of blockTasks) {
    if (task.externa) continue;
    if (task.nivel === "HARD" && task.estado === "hecha" && taskReviews.get(task.id) !== "approved") {
      return {
        scope: task.id,
        level: "HARD",
        reason: `revisión obligatoria de tarea [HARD] ${task.id}`,
      };
    }
  }

  const doneNonHard = blockTasks.filter(
    (t) => !t.externa && t.estado === "hecha" && t.nivel !== "HARD",
  );
  const unreviewed = doneNonHard.filter((t) => taskReviews.get(t.id) !== "approved");
  if (unreviewed.length === 0) return null;

  const level = unreviewed.some((t) => t.nivel === "NORMAL") ? "NORMAL" : "FAST";
  const allBlockDone = blockTasks.filter((t) => !t.externa).every((t) => t.estado === "hecha");
  if (allBlockDone) {
    return {
      scope: formatScopeRange(unreviewed.map((t) => t.id)),
      level,
      reason: `revisión pendiente de cierre del bloque ${blockNum}`,
    };
  }

  // Excepción de AGENTS.md: el primer lote del carril se revisa antes de seguir.
  const anyApprovedInBlock = blockTasks.some((t) => taskReviews.get(t.id) === "approved");
  if (!anyApprovedInBlock) {
    return {
      scope: formatScopeRange(unreviewed.map((t) => t.id)),
      level,
      reason: `revisión del primer lote del carril (bloque ${blockNum})`,
    };
  }

  return null;
}

function buildDecision(state) {
  const automation = DOCS_CONFIG.automation ?? DEFAULT_AUTOMATION;
  const base = {
    scope: state.scope,
    change: null,
    block: null,
    state: "noop",
    action: "noop",
    tasks: [],
    reviewScope: null,
    level: null,
    model: null,
    prompt: null,
    candidates: [],
    reason: state.reason,
    command: state.command,
    automation,
    artifacts: null,
  };

  if (state.rows.length === 0) {
    if (["review-copy", "detached", "fix", "other-branch"].includes(state.scope)) {
      return { ...base, state: state.scope, action: "stop" };
    }
    if (state.curation) {
      return { ...base, state: "curation-pending", action: "curate", command: "/curar" };
    }
    return { ...base, state: "no-active-change", action: "noop" };
  }

  if (state.scope === "all" && state.rows.length > 1) {
    const candidates = state.rows.map((r) => r.change);
    return {
      ...base,
      state: "ambiguous",
      action: automation.ambiguity === "ask" ? "ask" : "stop",
      prompt: automation.ambiguity === "ask" ? "select-change" : null,
      candidates,
      reason: "hay varios cambios activos; indica --lane <cambio> [bloque] o entra en un carril",
      command: "—",
    };
  }

  const row = state.rows[0];
  const activeBlock = Number.isFinite(Number(row.block)) ? Number(row.block) : null;
  const withRow = (patch) => ({
    ...base,
    change: row.change,
    block: activeBlock,
    command: row.command,
    reason: row.reason,
    artifacts: artifactGateSummary(row.artifactsGate),
    ...patch,
  });

  if (row.estado === "bloqueado") {
    return withRow({ state: "blocked", action: "stop", reason: row.motivo, command: "—" });
  }
  if (row.estado === "mergeado") {
    return withRow({ state: "lane-merged", action: "cleanup-lane", reason: row.motivo, command: "—" });
  }
  if (row.estado === "esperando") {
    return withRow({
      state: row.remoteOnly ? "remote-lane" : "ci-pending",
      action: row.remoteOnly ? "noop" : "wait-ci",
      reason: row.motivo,
      command: "—",
    });
  }
  if (row.artifactsGate?.state === "pending-review") {
    return withRow({
      state: "artifacts-pending",
      action: "review-artifacts",
      level: "HARD",
      model: modelForLevel("review", "HARD"),
      command: `/openspec-review ${row.change}`,
      reason: `hallazgos de artefactos corregidos: pendiente de re-revisión (${formatArtifactFindings(row.artifactsGate.pendingReviewFindings)})`,
    });
  }
  if (row.review.status !== "approved") {
    return withRow({
      state: row.review.status === "changes" ? "artifacts-changes" : "artifacts-pending",
      action: "review-artifacts",
      level: "HARD",
      model: modelForLevel("review", "HARD"),
      command: `/openspec-review ${row.change}`,
    });
  }
  if (row.estado === "completo") {
    return withRow({
      state: "archivable",
      action: "curate-and-archive",
      command: `/opsx-archive ${row.change}`,
    });
  }
  if (row.estado === "aparcado") {
    return withRow({ state: "plan-blocked", action: "stop", command: "—" });
  }

  const reviewDue = pendingBlockReview(row._plan, row._taskReviews, activeBlock);
  if (reviewDue) {
    return withRow({
      state: "review-pending",
      action: "review",
      reviewScope: reviewDue.scope,
      level: reviewDue.level,
      model: modelForLevel("review", reviewDue.level),
      command: `/revisar ${row.change} ${reviewDue.scope}`,
      reason: reviewDue.reason,
    });
  }

  if (row.estado === "mergear") {
    if (!row.pr) {
      return withRow({
        state: "block-complete",
        action: "close-block",
        prompt: automation.openPr === "ask" ? "confirm-open-pr" : null,
        reason: `bloque ${row.mergeBlock ?? activeBlock} listo para push y PR`,
        command: "—",
      });
    }
    if (row.ci === "verde" || row.ci === "—") {
      return withRow({
        state: "ready-to-merge",
        action: "merge",
        prompt: automation.merge === "ask" ? "confirm-merge" : null,
        reason: row.motivo,
        command: "—",
      });
    }
    return withRow({ state: "ci-pending", action: "wait-ci", reason: row.motivo, command: "—" });
  }

  // Sin tareas implementables listas, una `(externa)` pendiente es el único
  // trabajo restante: se verifica tras desplegar y no se delega al implementer.
  if (row._plan.siguientes.length === 0 && (row._plan.externas ?? []).length > 0) {
    const ids = row._plan.externas;
    return withRow({
      state: "external-pending",
      action: "noop",
      tasks: ids,
      reason: externalPendingReason(ids),
      command: "—",
    });
  }

  if (row.needsLane) {
    return withRow({
      state: "lane-missing",
      action: "open-lane",
      command: `node scripts/worktree-deps.mjs open ${row.change} ${activeBlock}`,
      reason: row.reason,
    });
  }

  const batch = selectBatch(row._plan, activeBlock);
  if (batch) {
    return withRow({
      state: "task-ready",
      action: "implement",
      tasks: batch.tasks,
      level: batch.level,
      model: modelForLevel("implement", batch.level),
      reason: `lote ${batch.level} listo (${batch.tasks.join(", ")})`,
    });
  }

  return withRow({ state: "noop", action: "noop" });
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
  const scopeOptions = {
    ...parseScopeOptions(process.argv),
    fetchState: fetchOriginIfRequested(fetchFlag),
  };
  const state = await buildEstado(false, scopeOptions);
  const decision = buildDecision(state);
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

// `comandos.md` es la traza de auditoría del cambio: todo cambio activo debe
// tenerla, con cabecera, filas válidas y como mucho una pendiente.
async function checkCommandLogs() {
  const entries = await readdir(CHANGES, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const rel = `openspec/changes/${entry.name}/${COMMAND_LOG_FILE}`;
    const raw = await readFile(path.join(CHANGES, entry.name, COMMAND_LOG_FILE), "utf8").catch(() => null);
    if (raw === null) {
      errors.push(`${rel} no existe: todo cambio activo registra sus comandos (--registra)`);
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
