import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readAgent(name) {
  return readFile(path.join(ROOT, ".opencode", "agents", `${name}.md`), "utf8");
}

test("reviewer deniega las escrituras de PowerShell", async () => {
  const text = await readAgent("reviewer");
  const commands = [
    "Remove-Item",
    "Move-Item",
    "Copy-Item",
    "Rename-Item",
    "New-Item",
    "Set-Content",
    "Add-Content",
    "Clear-Content",
    "Out-File",
    "Set-Item",
    "Remove-ItemProperty",
    "Set-ItemProperty",
    "New-ItemProperty",
    "Tee-Object",
    "Start-Process",
    "Invoke-Expression",
  ];

  for (const command of commands) {
    assert.ok(
      text.includes(`resource: "${command} *"`),
      `reviewer no deniega ${command}`,
    );
  }
});

test("reviewer deniega los alias y lanzadores que escriben", async () => {
  const text = await readAgent("reviewer");
  const commands = [
    "del",
    "erase",
    "rmdir",
    "rd",
    "move",
    "copy",
    "ren",
    "ni",
    "sc",
    "clc",
    "ac",
    "tee",
    "start",
    "saps",
    "iex",
    "pwsh",
    "powershell",
    "cmd /c",
    "bash -c",
    "sh -c",
  ];

  for (const command of commands) {
    assert.ok(
      text.includes(`resource: "${command} *"`),
      `reviewer no deniega ${command}`,
    );
  }
});

test("implementer deniega el borrado recursivo de PowerShell", async () => {
  const text = await readAgent("implementer");
  assert.ok(text.includes('resource: "Remove-Item *"'), "implementer no deniega Remove-Item");
});

test("openspec-reviewer mantiene el shell en whitelist y permite consultar --plan", async () => {
  const text = await readAgent("openspec-reviewer");
  assert.match(text, /- action: shell\n\s+resource: "\*"\n\s+effect: deny/);
  assert.match(
    text,
    /- action: shell\n\s+resource: "node scripts\/docs-sync\.mjs --plan \*"\n\s+effect: allow/,
  );
});

test("implementer deniega editar contratos del harness y opencode.jsonc exige confirmación", async () => {
  const protectedPaths = [
    "AGENTS.md",
    "**/AGENTS.md",
    ".opencode/**",
    ".agents/**",
    "harness.config.json",
  ];
  const implementer = await readAgent("implementer");
  for (const resource of protectedPaths) {
    assert.match(
      implementer,
      new RegExp(`- action: edit\\n\\s+resource: "${resource.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\n\\s+effect: deny`),
      `implementer no deniega edit sobre ${resource}`,
    );
  }

  const config = JSON.parse(await readFile(path.join(ROOT, "opencode.jsonc"), "utf8"));
  const perms = config.permissions ?? [];
  for (const resource of protectedPaths) {
    assert.ok(
      perms.some((p) => p.action === "edit" && p.resource === resource && p.effect === "ask"),
      `opencode.jsonc no exige ask al editar ${resource}`,
    );
  }

  const reviewer = await readAgent("reviewer");
  assert.match(reviewer, /AGENTS\.md.*Brief-Ficheros.*CRITICAL/);
});

test("opencode.jsonc exige confirmación en puertas de PR y merge por defecto", async () => {
  const config = JSON.parse(await readFile(path.join(ROOT, "opencode.jsonc"), "utf8"));
  const perms = config.permissions ?? [];
  for (const resource of ["gh pr create*", "gh pr merge*"]) {
    assert.ok(
      perms.some((p) => p.action === "shell" && p.resource === resource && p.effect === "ask"),
      `opencode.jsonc no exige ask sobre ${resource}`,
    );
  }
});
