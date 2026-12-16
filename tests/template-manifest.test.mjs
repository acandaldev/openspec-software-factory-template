import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(path.join(ROOT, "template.json"), "utf8"));
const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));

test("template.json declara la versión del paquete y el harness", () => {
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, pkg.version);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.label, `v${manifest.version.split(".").slice(0, 2).join(".")}`);
  assert.equal(manifest.harness, "opencode");
  assert.match(manifest.repository, /^https:\/\/github\.com\//);
  assert.match(manifest.site, /^https:\/\//);
});

test("template.json solo referencia comandos y agentes que existen", async () => {
  assert.ok(manifest.commands.length > 0);
  assert.ok(manifest.agents.length > 0);

  for (const command of manifest.commands) {
    await stat(path.join(ROOT, ".opencode", "commands", `${command}.md`));
  }
  for (const agent of manifest.agents) {
    await stat(path.join(ROOT, ".opencode", "agents", `${agent}.md`));
  }
});

test("template.json lista todos los comandos y agentes del adaptador", async () => {
  const files = async (dir) =>
    (await readdir(path.join(ROOT, dir)))
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -3))
      .sort();

  assert.deepEqual([...manifest.commands].sort(), await files(".opencode/commands"));
  assert.deepEqual([...manifest.agents].sort(), await files(".opencode/agents"));
});

test("los comandos de carril no asumen rutas del proyecto de origen", async () => {
  const coordinar = await readFile(path.join(ROOT, ".opencode/commands/coordinar.md"), "utf8");
  const revisar = await readFile(path.join(ROOT, ".opencode/commands/revisar.md"), "utf8");
  const worktreeDeps = await readFile(path.join(ROOT, "scripts/worktree-deps.mjs"), "utf8");

  assert.doesNotMatch(coordinar, /front\/node_modules/);
  assert.doesNotMatch(revisar, /front\/node_modules/);
  assert.match(worktreeDeps, /hasCommand\("codegraph"\)/);
});

test("los comandos de coordinación y curado delegan en el script determinista", async () => {
  const coordinar = await readFile(path.join(ROOT, ".opencode/commands/coordinar.md"), "utf8");
  const curar = await readFile(path.join(ROOT, ".opencode/commands/curar.md"), "utf8");

  assert.match(coordinar, /worktree-deps\.mjs open/);
  assert.match(curar, /worktree-deps\.mjs close/);
});

test("la tabla de comandos vive en README.md", async () => {
  const readme = await readFile(path.join(ROOT, "README.md"), "utf8");

  for (const command of manifest.commands) {
    assert.match(readme, new RegExp(`\\| \`/${command}\` \\|`), `README no lista /${command}`);
  }
});

test("el gate de trailers vive en un workflow sin filtro paths y sin duplicarse en docs.yml", async () => {
  const trailers = await readFile(path.join(ROOT, ".github/workflows/trailers.yml"), "utf8");
  const docs = await readFile(path.join(ROOT, ".github/workflows/docs.yml"), "utf8");
  assert.match(trailers, /pull_request:/);
  assert.doesNotMatch(trailers, /paths:/);
  assert.match(trailers, /fetch-depth: 0/);
  assert.match(trailers, /startsWith\(github\.head_ref, 'feat\/'\)/);
  assert.match(trailers, /startsWith\(github\.head_ref, 'fix\/'\)/);
  assert.match(trailers, /check-range/);
  assert.doesNotMatch(docs, /check-range/);
});

test("opencode.jsonc deja codegraph desactivado por defecto", async () => {
  const config = JSON.parse(await readFile(path.join(ROOT, "opencode.jsonc"), "utf8"));
  const server = config.mcp?.servers?.codegraph;

  assert.ok(server, "falta el servidor codegraph");
  assert.equal(server.type, "local");
  assert.deepEqual(server.command, ["codegraph", "serve", "--mcp"]);
  assert.equal(server.disabled, true);
  assert.equal(server.codemode, false);
});

test("AGENTS.md y .opencode/ no contienen fugas del proyecto de origen ni de .NET", async () => {
  const files = [
    "AGENTS.md",
    ".opencode/agents/reviewer.md",
    ".opencode/commands/revisar.md",
    ".opencode/commands/curar.md",
  ];
  const forbidden = [
    /AddScoped|AddSingleton|AddTransient/,
    /\bServiceProvider\b/,
    /\bSupportedTypes\b|\bComposeAsync\b|\bIEmailSender\b|\boutbox_messages\b/,
    /los cuatro locales|\(es,\s*gl,\s*en,\s*fr\)/i,
    /data\/template\.json/,
  ];

  for (const rel of files) {
    const content = await readFile(path.join(ROOT, rel), "utf8");
    for (const pattern of forbidden) {
      assert.doesNotMatch(content, pattern, `${rel} contiene una fuga prohibida: ${pattern}`);
    }
  }
});
