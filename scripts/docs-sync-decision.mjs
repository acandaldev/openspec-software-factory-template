import { spawnSync } from "node:child_process";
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
  artifactGateSummary,
  externalPendingReason,
  formatArtifactFindings,
} from "./docs-sync-state.mjs";

export const DECISION_STATES = Object.freeze(
  new Set([
    "no-active-change",
    "noop",
    "ambiguous",
    "blocked",
    "lane-merged",
    "remote-lane",
    "ci-pending",
    "artifacts-pending",
    "artifacts-changes",
    "task-missing",
    "wrong-lane",
    "task-blocked",
    "review-pending",
    "task-done",
    "external-pending",
    "lane-missing",
    "task-ready",
    "archivable",
    "plan-blocked",
    "block-complete",
    "ready-to-merge",
    "curation-pending",
    "review-copy",
    "detached",
    "fix",
    "other-branch",
    "fix-ready",
  ]),
);

export const DECISION_ACTIONS = Object.freeze(
  new Set([
    "noop",
    "stop",
    "ask",
    "curate",
    "cleanup-lane",
    "wait-ci",
    "review-artifacts",
    "review",
    "implement",
    "open-lane",
    "close-block",
    "merge",
    "curate-and-archive",
    "verify-external",
  ]),
);

export const DECISION_PROMPTS = Object.freeze(
  new Set([null, "select-change", "confirm-open-pr", "confirm-merge"]),
);

export function validateDecision(decision) {
  const errors = [];
  if (!isPlainObject(decision)) return ["la decisión debe ser un objeto"];
  if (!DECISION_STATES.has(decision.state)) {
    errors.push(`state inválido: ${JSON.stringify(decision.state)}`);
  }
  if (!DECISION_ACTIONS.has(decision.action)) {
    errors.push(`action inválida: ${JSON.stringify(decision.action)}`);
  }
  if (!DECISION_PROMPTS.has(decision.prompt ?? null)) {
    errors.push(`prompt inválido: ${JSON.stringify(decision.prompt)}`);
  }
  if (decision.action === "implement" && (!Array.isArray(decision.tasks) || decision.tasks.length === 0)) {
    errors.push("action implement exige tasks no vacío");
  }
  if (decision.action === "review" && !decision.reviewScope) {
    errors.push("action review exige reviewScope");
  }
  return errors;
}

function parseCommitTrailers(message) {
  const lines = String(message)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));
  let end = lines.length - 1;
  while (end >= 0 && lines[end].trim() === "") end -= 1;
  if (end < 0) return new Map();
  let start = end;
  while (start >= 0 && lines[start].trim() !== "") start -= 1;
  const hasEarlierParagraph = lines.slice(0, start + 1).some((line) => line.trim() !== "");
  if (!hasEarlierParagraph) return new Map();
  const trailers = new Map();
  for (const line of lines.slice(start + 1, end + 1)) {
    const match = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(line);
    if (match) trailers.set(match[1], match[2].trim());
  }
  return trailers;
}

function isReviewCommit(commit) {
  return /^chore:\s*registra revisión/i.test(commit.subject);
}

function readGitValue(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status !== 0) return null;
  return (result.stdout ?? "").trim() || null;
}

function isSecondParentOfMerge(cwd, headSha, mainBranch) {
  const out = readGitText(cwd, [
    "rev-list",
    "--merges",
    "--parents",
    `${headSha}..${mainBranch}`,
  ]);
  if (!out) return false;
  for (const line of out.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/).filter(Boolean);
    // parts[0] es el commit de merge; parts[1] el primer padre y parts[2] el segundo.
    if (parts.length >= 3 && parts[2] === headSha) return true;
  }
  return false;
}

function readGitText(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  return result.stdout ?? "";
}

function readFixCommits(cwd, mainBranch) {
  const result = spawnSync(
    "git",
    ["log", "--no-merges", "--reverse", "--format=%H%x1f%s%x1f%b%x1e", `${mainBranch}..HEAD`],
    { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0) return [];
  const commits = [];
  for (const raw of (result.stdout ?? "").split("\x1e")) {
    const record = raw.replace(/^\r?\n/, "").trimEnd();
    if (!record) continue;
    const [hash, subject = "", ...rest] = record.split("\x1f");
    const body = rest.join("\x1f");
    commits.push({
      hash: hash.trim(),
      subject: subject.trim(),
      trailers: parseCommitTrailers(`${subject}\n\n${body}`),
    });
  }
  return commits;
}

function buildFixDecision(state, base, { config, automation, cwd }) {
  const branch = state.current?.branch ?? "";
  const topic = branch.startsWith("fix/") ? branch.slice(4) : branch;
  const context = state.contextStatus ?? {};
  const fixResult = (patch) => ({
    ...base,
    scope: "fix",
    change: null,
    block: null,
    command: "—",
    ...patch,
  });

  if (context.workspace === "dirty") {
    return fixResult({ state: "blocked", action: "stop", reason: "árbol sucio" });
  }
  if (context.workspace === "unknown") {
    return fixResult({
      state: "blocked",
      action: "stop",
      reason: "estado local desconocido; no se puede decidir la marcha rápida",
    });
  }
  if (state.fixCi === "rojo") {
    return fixResult({ state: "blocked", action: "stop", reason: "CI rojo" });
  }

  const mainBranch = config?.mainBranch ?? DOCS_CONFIG.mainBranch ?? MAIN_BRANCH ?? "main";
  const commits = readFixCommits(cwd, mainBranch);
  const headSha = readGitValue(cwd, ["rev-parse", "HEAD"]);
  const prMerged =
    context.pullRequest?.state === "merged" && context.additionalCommits !== true;
  const commitsIntegrated = commits.length > 0 && context.integration === "merged";
  const mergedAsSecondParent = headSha
    ? isSecondParentOfMerge(cwd, headSha, mainBranch)
    : false;
  const mergedLane = prMerged || commitsIntegrated || mergedAsSecondParent;

  if (mergedLane) {
    return fixResult({
      state: "lane-merged",
      action: "cleanup-lane",
      reason: `la rama ${branch} ya está integrada en ${mainBranch}; cierra el carril`,
      command: `node scripts/worktree-deps.mjs close --fix ${topic}`,
    });
  }

  if (commits.length === 0) {
    return fixResult({
      state: "fix-ready",
      action: "implement",
      tasks: ["fix"],
      level: "NORMAL",
      model: modelForLevel("implement", "NORMAL", config),
      reason: `rama ${branch} limpia sin commits propios; lista para implementar`,
      command: `/coordinar --fix ${topic}`,
    });
  }

  const last = commits[commits.length - 1];
  if (!isReviewCommit(last)) {
    return fixResult({
      state: "review-pending",
      action: "review",
      reviewScope: branch,
      level: "NORMAL",
      model: modelForLevel("review", "NORMAL", config),
      reason: `falta revisión tras el último commit de código en ${branch}`,
      command: `/revisar ${branch}`,
    });
  }

  const verdict = last.trailers.get("Review-Veredicto") ?? "";
  if (/CAMBIOS\s+NECESARIOS/i.test(verdict)) {
    let lastApprovedIndex = -1;
    commits.forEach((commit, index) => {
      if (
        isReviewCommit(commit) &&
        /^APROBADO\b/i.test(commit.trailers.get("Review-Veredicto") ?? "")
      ) {
        lastApprovedIndex = index;
      }
    });
    // La racha de CAMBIOS NECESARIOS se reinicia tras el último APROBADO.
    const streak = commits.slice(lastApprovedIndex + 1);
    const changes = streak.filter(
      (commit) =>
        isReviewCommit(commit) &&
        /CAMBIOS\s+NECESARIOS/i.test(commit.trailers.get("Review-Veredicto") ?? ""),
    );
    const parsedRound = Number(last.trailers.get("Review-Ronda"));
    const round = Number.isFinite(parsedRound) && parsedRound > 0 ? parsedRound : changes.length;
    const causes = changes
      .map((commit) => (commit.trailers.get("Review-Causa") ?? "").trim().toLowerCase())
      .filter(Boolean);
    const repeatedCause =
      causes.length >= 2 && causes[causes.length - 1] === causes[causes.length - 2];
    if (round >= 3 || repeatedCause) {
      return fixResult({
        state: "blocked",
        action: "stop",
        reason: repeatedCause
          ? `misma Review-Causa (${causes[causes.length - 1]}) en 2 rondas de ${branch}`
          : `tope de 3 rondas en revisión de ${branch}`,
      });
    }
    return fixResult({
      state: "fix-ready",
      action: "implement",
      tasks: ["fix"],
      level: "NORMAL",
      model: modelForLevel("implement", "NORMAL", config),
      reason: `revisión con CAMBIOS NECESARIOS en ronda ${round} para ${branch}; corrige y vuelve a revisar`,
      command: `/coordinar --fix ${topic}`,
    });
  }

  if (!/^APROBADO\b/i.test(verdict)) {
    return fixResult({
      state: "blocked",
      action: "stop",
      reason: `el último commit de revisión de ${branch} no declara un veredicto válido`,
    });
  }

  const pr = context.pullRequest;
  if (!pr || pr.state !== "open") {
    return fixResult({
      state: "block-complete",
      action: "close-block",
      prompt: automation.openPr === "ask" ? "confirm-open-pr" : null,
      reason: `corrección ${branch} revisada (APROBADO) lista para push y PR`,
    });
  }

  if (state.fixCi === "verde" || state.fixCi === "—") {
    return fixResult({
      state: "ready-to-merge",
      action: "merge",
      prompt: automation.merge === "ask" ? "confirm-merge" : null,
      reason: `PR #${pr.number} de ${branch} lista para mergear`,
    });
  }
  return fixResult({
    state: "ci-pending",
    action: "wait-ci",
    reason:
      state.fixCi === "en curso"
        ? `CI en curso para la PR #${pr.number}`
        : `CI pendiente o sin datos para la PR #${pr.number}`,
  });
}

export function modelForLevel(role, level, config = null) {
  const models = config?.models ?? DOCS_CONFIG.models ?? DEFAULT_MODELS;
  if (role === "implement") {
    if (level === "HARD") return models.implementHard;
    if (level === "FAST") return models.implementFast;
    return models.implementNormal;
  }
  if (level === "HARD") return models.reviewHard;
  if (level === "FAST") return models.reviewFast;
  return models.reviewNormal;
}

export function selectBatch(plan, blockNum) {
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

export function formatScopeRange(ids) {
  if (ids.length === 0) return null;
  if (ids.length === 1) return ids[0];
  return `${ids[0]}-${ids[ids.length - 1]}`;
}

export function pendingBlockReview(plan, taskReviews, blockNum) {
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

export function buildDecision(state, options = {}) {
  const config = options.config ?? null;
  const automation = config?.automation ?? DOCS_CONFIG.automation ?? DEFAULT_AUTOMATION;
  const taskId = options.taskId ?? null;
  const fixMode = Boolean(options.fix);
  const taskValue = taskId;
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
    testLayers: [],
    ...(taskValue ? { task: taskValue } : {}),
  };

  if (fixMode) {
    return buildFixDecision(state, base, {
      config,
      automation,
      cwd: options.cwd ?? process.cwd(),
    });
  }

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
      model: modelForLevel("review", "HARD", config),
      command: `/openspec-review ${row.change}`,
      reason: `hallazgos de artefactos corregidos: pendiente de re-revisión (${formatArtifactFindings(row.artifactsGate.pendingReviewFindings)})`,
    });
  }
  if (row.review.status !== "approved") {
    return withRow({
      state: row.review.status === "changes" ? "artifacts-changes" : "artifacts-pending",
      action: "review-artifacts",
      level: "HARD",
      model: modelForLevel("review", "HARD", config),
      command: `/openspec-review ${row.change}`,
    });
  }

  if (taskId) {
    const plan = row._plan;
    const task = (plan?.tareas ?? []).find((item) => item.id === taskId);
    const taskBlock = task?.bloque ?? null;
    const taskBase = {
      block: taskBlock,
      tasks: task ? [task.id] : [],
    };
    if (!task) {
      return withRow({
        ...taskBase,
        state: "task-missing",
        action: "stop",
        reason: `la tarea ${taskId} no existe en el plan de ${row.change}`,
        command: "—",
      });
    }
    if (state.current?.kind === "lane" && state.current.block !== taskBlock) {
      return withRow({
        ...taskBase,
        state: "wrong-lane",
        action: "stop",
        reason: `la tarea ${task.id} pertenece al bloque ${taskBlock} y el carril actual es el bloque ${state.current.block}`,
        command: "—",
      });
    }
    const unmergedOthers = (row.unmergedBlocks ?? []).filter((block) => block !== taskBlock);
    if (unmergedOthers.length > 0) {
      return withRow({
        ...taskBase,
        state: "task-blocked",
        action: "stop",
        reason: `hay bloques anteriores sin mergear (${unmergedOthers.join(", ")}); ejecuta su merge antes de ${task.id}`,
        command: "—",
      });
    }
    const earlierOpen = [...new Set((plan.tareas ?? [])
      .filter((item) => item.bloque !== null && item.bloque < taskBlock && !item.externa)
      .map((item) => item.bloque))]
      .filter((block) => {
        const implementable = plan.tareas.filter((item) => item.bloque === block && !item.externa);
        const pendingTasks = implementable.some((item) => item.estado !== "hecha");
        const pendingReview =
          pendingBlockReview(plan, row._taskReviews, block) !== null ||
          row.pendingHardReview?.bloque === block;
        return pendingTasks || pendingReview || (row.unmergedBlocks ?? []).includes(block);
      });
    if (earlierOpen.length > 0) {
      return withRow({
        ...taskBase,
        state: "task-blocked",
        action: "stop",
        reason: `el bloque ${earlierOpen[0]} no está cerrado; no se puede proponer ${task.id}`,
        command: "—",
      });
    }
    const taskReview = pendingBlockReview(plan, row._taskReviews, taskBlock);
    if (taskReview) {
      return withRow({
        ...taskBase,
        state: "review-pending",
        action: "review",
        reviewScope: taskReview.scope,
        level: taskReview.level,
        model: modelForLevel("review", taskReview.level, config),
        command: `/revisar ${row.change} ${taskReview.scope}`,
        reason: taskReview.reason,
      });
    }
    if (task.estado === "hecha") {
      return withRow({
        ...taskBase,
        state: "task-done",
        action: "noop",
        reason: `la tarea ${task.id} ya está hecha`,
        command: "—",
      });
    }
    if (task.externa) {
      return withRow({
        ...taskBase,
        state: "external-pending",
        action: "verify-external",
        reason: externalPendingReason([task.id]),
        command: "—",
      });
    }
    const doneIds = new Set(
      plan.tareas.filter((item) => item.estado === "hecha").map((item) => item.id),
    );
    const missingDeps = task.deps.filter((dep) => !doneIds.has(dep));
    if (missingDeps.length > 0) {
      return withRow({
        ...taskBase,
        state: "task-blocked",
        action: "stop",
        reason: `la tarea ${task.id} tiene dependencias pendientes (${missingDeps.join(", ")})`,
        command: "—",
      });
    }
    const taskLane = row._blockLanes?.get(taskBlock) ?? null;
    if (!taskLane) {
      return withRow({
        ...taskBase,
        state: "lane-missing",
        action: "open-lane",
        command: `node scripts/worktree-deps.mjs open ${row.change} ${taskBlock}`,
        reason: row.reason,
      });
    }
    return withRow({
      ...taskBase,
      state: "task-ready",
      action: "implement",
      level: task.nivel,
      model: modelForLevel("implement", task.nivel, config),
      testLayers: [...(task.test ?? [])],
      reason: `tarea ${task.id} lista (${task.nivel})`,
      command: `/coordinar ${row.change} ${task.id}`,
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
      model: modelForLevel("review", reviewDue.level, config),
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
      action: "verify-external",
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
      model: modelForLevel("implement", batch.level, config),
      testLayers: batch.testLayers ?? [],
      reason: `lote ${batch.level} listo (${batch.tasks.join(", ")})`,
    });
  }

  return withRow({ state: "noop", action: "noop" });
}
