// Parseo y validación del plan ejecutable de tasks.md.

import { DOCS_CONFIG } from "./docs-sync-runtime.mjs";

export const TASK_LINE_RE = /^- \[( |x|X)\]\s+([0-9]+(?:\.[0-9]+)*[a-z]?)(?:\s+(.*))?$/;
export const BLOCK_RE = /^##\s+(\d+)\.\s*(.+)$/;
export const TASK_DEP_RE = /\bdep:\s*([0-9A-Za-z.\s,;]+)/i;
export const TASK_LEVEL_RE = /\[(HARD|FAST)\]/;
export const TASK_TEST_RE = /(?<!\bsin\s)(?:\(\s*test:\s*([^)]+?)\s*\)|\btest:\s*([a-z0-9_+,-]+))/i;
export const TASK_EXTERNAL_RE = /\(\s*externa\s*\)/i;
export const VALID_TEST_LAYERS = new Set(["unit", "integration", "e2e", "none"]);

export function parseTaskTestLayers(head) {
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

export function parseBlockMetadataLine(rawLine, block) {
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

export function buildBlockWarnings(blocks, tasks) {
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

export function parseTaskPlan(text, change) {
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

export function planProblems(plan) {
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
