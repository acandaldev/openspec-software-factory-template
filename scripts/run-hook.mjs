#!/usr/bin/env node
// Ejecuta la lógica de los hooks opcionales de Git desde Node.
// Uso: node scripts/run-hook.mjs <pre-commit|commit-msg> [args]

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const BRIEF_TRAILERS = [
  "Brief-Cambio",
  "Brief-Tareas",
  "Brief-Nivel",
  "Brief-Modelo",
  "Brief-Aceptacion",
];

const REVIEW_TRAILERS = [
  "Review-Veredicto",
  "Review-Modelo",
  "Review-Ronda",
  "Review-Hallazgos",
];

function runNode(script, args = []) {
  const result = spawnSync(process.execPath, [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`hook: no se pudo ejecutar ${script}: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function runPreCommit() {
  const secrets = runNode("scripts/check-secrets.mjs", ["--staged"]);
  if (secrets !== 0) return secrets;
  return runNode("scripts/docs-sync.mjs", ["--check"]);
}

function messageLines(message) {
  return String(message)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));
}

// Git solo reconoce trailers en el último párrafo, separado del asunto/cuerpo
// por una línea en blanco. Si no hay párrafo anterior, no hay bloque de trailers.
export function parseTrailers(message) {
  const lines = messageLines(message);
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

function misplacedTrailerKeys(message) {
  const trailers = parseTrailers(message);
  const misplaced = [];
  for (const line of messageLines(message)) {
    const match = /^((?:Brief|Review)-[A-Za-z0-9-]+):\s*(.*)$/.exec(line);
    if (match && !trailers.has(match[1])) misplaced.push(match[1]);
  }
  return misplaced;
}

export function validateCommitMessage(message) {
  const text = String(message).replace(/\r\n/g, "\n");
  const subject =
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "" && !line.startsWith("#")) ?? "";
  if (/^(Merge |Revert |fixup!|squash!)/.test(subject)) return [];

  const trailers = parseTrailers(text);
  const errors = [];
  const misplaced = misplacedTrailerKeys(text);
  if (misplaced.length > 0) {
    errors.push(`trailers fuera del último párrafo: ${[...new Set(misplaced)].join(", ")}`);
  }
  const hasBrief = [...trailers.keys()].some((key) => key.startsWith("Brief-"));
  const hasReview =
    subject.startsWith("chore: registra revisión") ||
    [...trailers.keys()].some((key) => key.startsWith("Review-"));

  if (hasBrief) {
    for (const key of BRIEF_TRAILERS) {
      if (!trailers.get(key)) errors.push(`falta el trailer obligatorio ${key}`);
    }
  }
  if (hasReview) {
    for (const key of REVIEW_TRAILERS) {
      if (!trailers.get(key)) errors.push(`falta el trailer obligatorio ${key}`);
    }
    const verdict = trailers.get("Review-Veredicto") ?? "";
    if (/CAMBIOS\s+NECESARIOS/i.test(verdict) && !trailers.get("Review-Causa")) {
      errors.push("Review-Veredicto CAMBIOS NECESARIOS exige Review-Causa");
    }
  }
  return errors;
}

function runCommitMsg(messageFile) {
  if (!messageFile) {
    console.error("hook commit-msg: falta la ruta del mensaje de commit");
    return 1;
  }
  const errors = validateCommitMessage(readFileSync(messageFile, "utf8"));
  if (errors.length === 0) return 0;
  console.error("hook commit-msg: mensaje de commit rechazado:");
  for (const error of errors) console.error(`- ${error}`);
  return 1;
}

function gitText(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) return null;
  return result.stdout ?? "";
}

function subjectOf(message) {
  return (
    String(message)
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "" && !line.startsWith("#")) ?? ""
  );
}

function hasCompleteBrief(message) {
  const trailers = parseTrailers(message);
  return BRIEF_TRAILERS.every((key) => Boolean(trailers.get(key)));
}

function checkRange(args) {
  let range = null;
  let branch = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--branch") {
      const value = args[i + 1];
      if (!value || value.startsWith("--")) {
        console.error("hook check-range: falta el valor de --branch");
        return 2;
      }
      branch = value;
      i += 1;
    } else if (arg.startsWith("--")) {
      console.error(`hook check-range: opción no reconocida ${arg}`);
      return 2;
    } else if (range === null) {
      range = arg;
    } else {
      console.error("hook check-range: solo se admite un rango");
      return 2;
    }
  }
  if (!range) {
    console.error("uso: node scripts/run-hook.mjs check-range <rango> [--branch <nombre>]");
    return 2;
  }

  const cwd = process.cwd();
  const revList = gitText(cwd, ["rev-list", "--no-merges", range]);
  if (revList === null) {
    console.error(`hook check-range: no se pudo resolver el rango ${range}`);
    return 1;
  }
  const shas = revList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (shas.length === 0) {
    console.log(`hook check-range: 0 commits en ${range}`);
    return 0;
  }

  let branchName = branch || process.env.GITHUB_HEAD_REF || "";
  if (!branchName) {
    branchName = (gitText(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "").trim();
  }
  if (branchName === "HEAD") branchName = "";
  const requireBrief = /^(?:feat|fix)\//.test(branchName);
  const errors = [];

  for (const sha of shas) {
    const short = sha.slice(0, 7);
    const message = gitText(cwd, ["show", "-s", "--format=%B", sha]);
    if (message === null) {
      errors.push(`${short}: no se pudo leer el mensaje de commit`);
      continue;
    }
    const messageErrors = validateCommitMessage(message);
    for (const error of messageErrors) errors.push(`${short}: ${error}`);

    if (!requireBrief) continue;
    const subject = subjectOf(message);
    if (/^chore:\s*registra revisión/i.test(subject)) {
      // validateCommitMessage ya exige Review-Veredicto/Modelo/Ronda/Hallazgos
      // (y Review-Causa en CAMBIOS NECESARIOS) por el asunto de revisión.
      continue;
    }
    if (/^docs\(openspec\):/i.test(subject)) continue;
    const filesOut = gitText(cwd, ["diff-tree", "--no-commit-id", "--name-only", "-r", sha]);
    const files = (filesOut ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/\\/g, "/"))
      .filter(Boolean);
    const touchesOutside = files.some((file) => !file.startsWith("openspec/"));
    if (touchesOutside && !hasCompleteBrief(message)) {
      errors.push(
        `${short}: toca ficheros fuera de openspec/ y no lleva el bloque Brief-* completo`,
      );
    }
  }

  if (errors.length > 0) {
    console.error("hook check-range: commits rechazados:");
    for (const error of errors) console.error(`- ${error}`);
    return 1;
  }
  console.log(`hook check-range: ${shas.length} commit(s) válidos en ${range}`);
  return 0;
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const [hook, ...args] = process.argv.slice(2);
  let status;
  if (hook === "pre-commit") {
    status = runPreCommit();
  } else if (hook === "commit-msg") {
    status = runCommitMsg(args[0]);
  } else if (hook === "check-range") {
    status = checkRange(args);
  } else {
    console.error(
      `hook desconocido: ${hook ?? "(vacío)"} (usa pre-commit, commit-msg o check-range)`,
    );
    status = 2;
  }
  process.exit(status);
}
