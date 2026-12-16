import { lstatSync, realpathSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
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
import {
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
} from "./docs-sync-plan.mjs";
import {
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
} from "./docs-sync-git.mjs";

export function planSummary(plan) {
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

export function externalPendingReason(ids) {
  return `verificación externa pendiente (${ids.join(", ")})`;
}

export function nextTaskCommand(row, plan) {
  const next = plan.siguientes[0];
  if (!next) return null;
  // Una tarea `[HARD]` se ejecuta sola; el resto se encadena por bloque. El
  // único comando de implementación es `/coordinar`, con tarea o con bloque.
  if (next.nivel === "HARD") return `/coordinar ${row.change} ${next.id}`;
  return `/coordinar ${row.change} ${next.bloque}`;
}

export function rowCommand(row, plan) {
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

export function commandReason(row, plan) {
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
export function userSequence(row, plan) {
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

export async function archivedChangeNames(changesDir = CHANGES) {
  const entries = await readdir(path.join(changesDir, "archive"), { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(asciiCompare);
}

// Filas de los cambios ya archivados: solo tareas y bloque, sin carril, PR ni
// secuencia. Se añaden al final con `--estado --historial`.
export async function archivedRows(changesDir = CHANGES) {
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

export function curationPending(memory) {
  const match = memory.match(/^\s*[-*]\s+\*\*Curación\*\*:\s*(.+)$/m);
  return match ? match[1].trim() : null;
}

// Lector compartido de la puerta de artefactos. Se carga una sola vez: la
// entrada canónica lo importa después de validarlo (H13) y los modos locales
// usan la copia de su propio motor. No se duplica el parser ni hay fallback a
// otra copia cuando la canónica falla.
export let artifactGateModule = null;
let artifactGatePath = null;

export async function ensureArtifactGate(readerPath = path.join(ROOT, "scripts", "artifact-review.mjs")) {
  if (artifactGateModule && artifactGatePath === readerPath) return artifactGateModule;
  try {
    artifactGateModule = await import(pathToFileURL(readerPath).href);
    artifactGatePath = readerPath;
  } catch (error) {
    console.error(`no se pudo cargar el lector de artefactos (${readerPath}): ${error.message}`);
    process.exit(2);
  }
  return artifactGateModule;
}

// Identifica los hallazgos bloqueantes. Un ID repetido en varias filas o rondas
// se distingue con la ronda cuando consta y, si no, con la posición de la fila.
export function formatArtifactFindings(findings) {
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

export function artifactGateSummary(gate) {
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
export function readTaskReviews(tasksText, plan) {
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
export function readReviewBlock(tasksText) {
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

export function pendingHardReviewFor(plan, taskReviews, unmergedBlocks, currentBlock, done, total) {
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

export function archivedHint(names) {
  if (names.length === 0) return null;
  return `ARCHIVADOS: ${names.length} (último: ${names[names.length - 1]}) — usa --historial para verlos`;
}

export function formatOtherLane(other) {
  const blockPart = other.block && other.block !== "—" ? `bloque ${other.block}` : "sin bloque";
  const lanePart = other.lane ? other.lane : "sin carril";
  const prPart = other.pr ? ` · #${other.pr}` : "";
  const statePart = other.remoteOnly ? `${other.estado} (origin)` : other.estado;
  return `- ${other.change} · ${blockPart} · ${lanePart}${prPart} · ${statePart} · ${other.motivo ?? "—"}`;
}

export function formatEstado(rows, command, reason = "—", hint = null, curation = null, extra = {}) {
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

export function formatEstadoJson(state) {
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

export async function listActiveChangesFrom(changesDir) {
  const entries = await readdir(changesDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && entry.name !== "archive")
    .map((entry) => entry.name);
}

export function exitScopeError(message, candidates = []) {
  console.error(message);
  if (candidates.length > 0) {
    console.error("Cambios/carriles activos:");
    for (const item of candidates) console.error(`- ${item}`);
  }
  process.exit(2);
}

export async function buildEstado(historico = false, options = {}) {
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
    const blockLanes = new Map();
    for (const b of allBlocks) {
      const bLane = laneForBlock(change, b, branches);
      blockLanes.set(b, bLane);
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
      blockLanes,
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
      _blockLanes: blockLanes,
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
  let fixCi = null;
  let fixPrHeadMatchesTip = false;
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
          fixPrHeadMatchesTip = true;
          fixCi = ciState(pr.number, ctx.branch);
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
    fixCi,
    fixPrHeadMatchesTip,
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

export function setArtifactGateModule(module, readerPath = null) {
  artifactGateModule = module;
  artifactGatePath = readerPath;
}

