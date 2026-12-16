#!/usr/bin/env node
// Instala (o retira) hooks opcionales de Git en este repositorio.
//   node scripts/install-hooks.mjs [--force] [--remove]
// Los hooks son shims POSIX mínimos que delegan en scripts/run-hook.mjs.

import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MARKER = "# openspec-software-factory managed hook";
const HOOKS = ["pre-commit", "commit-msg"];

function git(args) {
  return spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
}

async function hooksDir() {
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || (inside.stdout ?? "").trim() !== "true") {
    throw new Error("el directorio del script no es un repositorio Git");
  }
  const result = git(["rev-parse", "--git-path", "hooks"]);
  if (result.status !== 0) throw new Error(result.stderr.trim() || "no se pudo resolver .git/hooks");
  return path.resolve(ROOT, (result.stdout ?? "").trim());
}

function shim(hook) {
  const nodePath = process.execPath.replace(/\\/g, "/");
  return [
    "#!/bin/sh",
    MARKER,
    'root="$(git rev-parse --show-toplevel)" || exit 1',
    'if [ ! -f "$root/scripts/run-hook.mjs" ]; then',
    `  echo "hook ${hook}: scripts/run-hook.mjs no existe en este worktree; se omite" >&2`,
    "  exit 0",
    "fi",
    "if command -v node >/dev/null 2>&1; then",
    `  exec node "$root/scripts/run-hook.mjs" ${hook} "$@"`,
    "fi",
    `exec "${nodePath}" "$root/scripts/run-hook.mjs" ${hook} "$@"`,
    "",
  ].join("\n");
}

async function isManaged(file) {
  if (!existsSync(file)) return false;
  return (await readFile(file, "utf8")).includes(MARKER);
}

async function removeHooks(dir) {
  for (const hook of HOOKS) {
    const file = path.join(dir, hook);
    if (await isManaged(file)) {
      await unlink(file);
      console.log(`hook retirado: ${path.relative(ROOT, file)}`);
    }
  }
}

async function installHooks(dir, { force }) {
  const conflicts = [];
  for (const hook of HOOKS) {
    const file = path.join(dir, hook);
    if (existsSync(file) && !(await isManaged(file)) && !force) conflicts.push(file);
  }
  if (conflicts.length > 0) {
    console.error("hay hooks ajenos que no se sobrescriben (usa --force):");
    for (const file of conflicts) console.error(`- ${file}`);
    return false;
  }
  await mkdir(dir, { recursive: true });
  for (const hook of HOOKS) {
    const file = path.join(dir, hook);
    await writeFile(file, shim(hook), "utf8");
    await chmod(file, 0o755);
    console.log(`hook instalado: ${path.relative(ROOT, file)}`);
  }
  return true;
}

const force = process.argv.includes("--force");
const remove = process.argv.includes("--remove");

try {
  const dir = await hooksDir();
  if (remove) {
    await removeHooks(dir);
  } else if (!(await installHooks(dir, { force }))) {
    process.exit(1);
  }
} catch (error) {
  console.error(`install-hooks: ${error.message}`);
  process.exit(2);
}
