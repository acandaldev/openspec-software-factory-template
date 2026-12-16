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
  const secrets = runNode("scripts/check-secrets.mjs");
  if (secrets !== 0) return secrets;
  return runNode("scripts/docs-sync.mjs", ["--check"]);
}

export function parseTrailers(message) {
  const trailers = new Map();
  for (const line of String(message).split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const match = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(line);
    if (match) trailers.set(match[1], match[2].trim());
  }
  return trailers;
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

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const [hook, ...args] = process.argv.slice(2);
  let status;
  if (hook === "pre-commit") {
    status = runPreCommit();
  } else if (hook === "commit-msg") {
    status = runCommitMsg(args[0]);
  } else {
    console.error(`hook desconocido: ${hook ?? "(vacío)"} (usa pre-commit o commit-msg)`);
    status = 2;
  }
  process.exit(status);
}
