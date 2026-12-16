import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readAgent(name) {
  return readFile(path.join(ROOT, ".opencode", "agents", `${name}.md`), "utf8");
}

test("reviewer mantiene solo los bloqueos directos concisos contra accidentes", async () => {
  const text = await readAgent("reviewer");
  const blocked = [
    "git push*",
    "git commit*",
    "git reset*",
    "git clean*",
    "git checkout*",
    "git switch*",
    "git restore*",
    "git rebase*",
    "git merge*",
    "git stash*",
    "rm *",
    "Remove-Item *",
    "Remove-ItemProperty *",
  ];
  for (const resource of blocked) {
    const escaped = resource.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(
      text,
      new RegExp(`resource: "${escaped}"\\r?\\n\\s+effect: deny`),
      `reviewer no deniega ${resource}`,
    );
  }
  // La blacklist larga de alias/lanzadores ya no vive en el agente.
  assert.doesNotMatch(text, /resource: "pwsh \*"/);
  assert.doesNotMatch(text, /resource: "powershell \*"/);
  assert.doesNotMatch(text, /resource: "bash -c \*"/);
});

test("revisar exige la guarda determinista de HEAD y status antes y después de reviewer", async () => {
  const text = await readFile(path.join(ROOT, ".opencode", "commands", "revisar.md"), "utf8");
  assert.match(text, /git rev-parse HEAD/);
  assert.match(text, /git status --porcelain/);
  assert.match(text, /antes de lanzar a `reviewer`/);
  assert.match(text, /Al terminar la revisión/);
  assert.match(text, /invalida el veredicto/);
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
