import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Helpers compartidos por la suite troceada de docs-sync.mjs.
// Se extrajeron mecánicamente de docs-sync.test.mjs sin cambiar su lógica.

export const HERE = path.dirname(fileURLToPath(import.meta.url));

export const SCRIPT = path.join(HERE, "docs-sync.mjs");

export const READER = path.join(HERE, "artifact-review.mjs");

export const ENGINE_FILES = [
  "docs-sync.mjs",
  "docs-sync-runtime.mjs",
  "docs-sync-plan.mjs",
  "docs-sync-git.mjs",
  "docs-sync-state.mjs",
  "docs-sync-log.mjs",
  "docs-sync-decision.mjs",
];

export async function copyEngineTo(targetDir, { includeReader = true } = {}) {
  await mkdir(targetDir, { recursive: true });
  for (const file of ENGINE_FILES) {
    await cp(path.join(HERE, file), path.join(targetDir, file));
  }
  if (includeReader) await cp(READER, path.join(targetDir, "artifact-review.mjs"));
}

export async function copyEngine(root, options = {}) {
  await copyEngineTo(path.join(root, "scripts"), options);
}

export const CHANGE = "cambio-prueba";

export const LONG_RESULT = `texto de resultado muy largo ${"que se repite ".repeat(40)}`.trim();

export const TASKS_MD = `# Tareas

- [x] 9.9 Tarea con traza larga — [Agente: Test/Modelo (high) | Coste: ~1k tok] — Resultado: ${LONG_RESULT}
`;

// Formato canónico que escribe `renderHistoryFile`. El cuerpo de 1.1 contiene un
// `## Otra sección` que no debe truncarlo.

export const CANONICAL_HISTORY = `<!-- generado/actualizado por scripts/docs-sync.mjs; archivo histórico fuera del contexto por defecto -->

# Historial detallado de tareas (\`${CHANGE}\`)

Este archivo conserva las crónicas completas (\`Resultado\`, deltas y notas extensas de revisión) extraídas de \`tasks.md\` para mantener ligero el contexto de los agentes.

### 1.1

cuerpo de la tarea 1.1

## Otra sección

contenido que debe seguir ahí

### 1.2

cuerpo de la tarea 1.2

## Notas de revisión archivadas

nota archivada de revisión
`;

export const DUPLICATED_HISTORY = `### 1.1

primera sección

### 1.1

segunda sección con el mismo id
`;

export async function makeProject(history) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-test-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  const changeDir = path.join(root, "openspec", "changes", CHANGE);
  await mkdir(changeDir, { recursive: true });

  await copyEngine(root);
  await writeFile(
    path.join(root, "docs", "guia.md"),
    "---\ntype: guia\n---\n\n# Guía\n",
    "utf8",
  );
  await writeFile(path.join(root, "MEMORY.md"), "# Memoria\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(path.join(changeDir, "tasks.md"), TASKS_MD, "utf8");
  await writeFile(path.join(changeDir, "tasks-history.md"), history, "utf8");
  await writeFile(
    path.join(changeDir, "comandos.md"),
    "# Comandos\n\n| ID | Fecha y hora | Comando | Estado | Origen | Nota |\n|---|---|---|---|---|---|\n| C1 | 2026-01-01 00:00 | /opsx-propose | ejecutado | usuario | — |\n",
    "utf8",
  );
  return {
    root,
    tasks: path.join(changeDir, "tasks.md"),
    history: path.join(changeDir, "tasks-history.md"),
  };
}

export function runSync(root) {
  // Los proyectos temporales no son repositorios Git: el motor debe tratarlos
  // como un main aislado. Se neutraliza GITHUB_REF_NAME para que el CI de una PR
  // (rama feat/...) no los degrade a rama secundaria y omita docs/index.md.
  return spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_REF_NAME: "" },
  });
}

// ------------------------------------------------------------------ --plan

export const PLAN_TASKS = `# Tareas

## 1. Fundamentos

- [x] 1.1 Base
- [x] 1.2 Encima de 1.1

## 2. Datos

- [ ] 2.1 Primera del bloque
- [ ] 2.2 dep: 1.2
- [ ] 2.3
`;

export function runPlan(root, change = CHANGE) {
  return spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--plan", change],
    { cwd: root, encoding: "utf8" },
  );
}

// ------------------------------------------------------------------ --estado
// `--estado` alinea la tabla y la secuencia con espacios; las aserciones
// comparan con un solo espacio para no depender del ancho de las columnas.

export const normalizeEstado = (stdout) => stdout.replace(/ {2,}/g, " ");

export const ESTADO_MEMORY = `# Memoria

| Cambio | Hechas/Total | Estado |
|---|---|---|
| \`completo\` | 2/2 | cerrado |
| \`pendiente\` | 1/3 | en curso |
`;

export async function makeEstadoProject() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes", "completo"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes", "pendiente"), { recursive: true });
  await copyEngine(root);
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "MEMORY.md"), ESTADO_MEMORY, "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(
    path.join(root, "openspec", "changes", "completo", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n- [x] 1.2 Hecha\n\n## Revisiones\n\n| Alcance | Veredicto | Agente | Coste | Fecha y hora |\n|---|---|---|---|---|\n| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |\n",
    "utf8",
  );
  await writeFile(
    path.join(root, "openspec", "changes", "pendiente", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n\n## 2. B\n\n- [ ] 2.1 Pendiente\n- [ ] 2.2 Pendiente\n",
    "utf8",
  );
  await mkdir(path.join(root, "openspec", "changes", "archive", "2026-11-01-viejo"), { recursive: true });
  await writeFile(
    path.join(root, "openspec", "changes", "archive", "2026-11-01-viejo", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n- [x] 1.2 Hecha\n",
    "utf8",
  );
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

export async function makeEstadoProjectSoloCura() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-cura-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes"), { recursive: true });
  await copyEngine(root);
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n## Pendiente\n\n- **Curación**: 2 filas pendientes (guard, fixtures); ejecuta `/curar`.\n",
    "utf8",
  );
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

export async function makeEstadoProjectNuevo() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-nuevo-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes", "nuevo"), { recursive: true });
  await copyEngine(root);
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n| Cambio | Hechas/Total | Estado |\n|---|---|---|\n| `nuevo` | 0/2 | en curso |\n",
    "utf8",
  );
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(
    path.join(root, "openspec", "changes", "nuevo", "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [ ] 1.1 Pendiente\n- [ ] 1.2 Pendiente\n",
    "utf8",
  );
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "README.md"), "# Prueba\n", "utf8");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "init"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

export async function makeEstadoProjectRevisado(verdict) {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [ ] 1.1 Pendiente",
    "- [ ] 1.2 Pendiente",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    `| artefactos | ${verdict} | Test/Modelo | ~1k tok | 2026-11-30 12:00 |`,
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  return root;
}

export async function makeEstadoProjectVacio() {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-estado-vacio-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "openspec", "changes"), { recursive: true });
  await copyEngine(root);
  await writeFile(path.join(root, "MEMORY.md"), "# Memoria\n", "utf8");
  spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

export async function makeEstadoProjectBloque2() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [x] 1.1 Hecha",
    "",
    "## 2. B",
    "",
    "- [ ] 2.1 Pendiente",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "rama.txt"), "x\n", "utf8");
  spawnSync("git", ["add", "rama.txt"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "rama"],
    { cwd: root, encoding: "utf8" },
  );
  spawnSync("git", ["switch", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

// ------------------------------------------------------------------- comandos.md

export async function makeCommandLogProject() {
  const root = await makeEstadoProjectNuevo();
  return { root, file: path.join(root, "openspec", "changes", "nuevo", "comandos.md") };
}

export function runRegistra(root, args) {
  // El autor se fija en el test para no depender del `git config` de la máquina.
  const withAuthor = args.includes("--autor") ? args : [...args, "--autor", "Test"];
  return spawnSync(
    process.execPath,
    [path.join(root, "scripts", "docs-sync.mjs"), "--registra", "nuevo", ...withAuthor],
    { cwd: root, encoding: "utf8" },
  );
}

export async function makeEstadoProjectCompleto() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [x] 1.1 Hecha",
    "- [x] 1.2 Hecha",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "rama.txt"), "x\n", "utf8");
  spawnSync("git", ["add", "rama.txt"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "rama"],
    { cwd: root, encoding: "utf8" },
  );
  spawnSync("git", ["switch", "main"], { cwd: root, encoding: "utf8" });
  return root;
}

export async function makeParallelLanesProject({ mainBranch = "main" } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-lanes-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await copyEngine(root);
  if (mainBranch !== "main") {
    await writeFile(
      path.join(root, "harness.config.json"),
      `${JSON.stringify({ docs: { mainBranch } }, null, 2)}\n`,
      "utf8",
    );
  }
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n| Cambio | Hechas/Total | Estado |\n|---|---|---|\n| `cambio-a` | 0/2 | en curso |\n| `cambio-b` | 0/2 | en curso |\n",
    "utf8",
  );
  const approvedTasks = (title) =>
    [
      `# Tareas ${title}`,
      "",
      "## 1. Núcleo",
      "> Entrega: base · Dominios: api",
      "",
      "- [ ] 1.1 Primera (test: unit)",
      "- [ ] 1.2 Segunda (test: unit)",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-07 10:00 |",
      "",
    ].join("\n");
  for (const name of ["cambio-a", "cambio-b"]) {
    const dir = path.join(root, "openspec", "changes", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "tasks.md"), approvedTasks(name), "utf8");
    await writeFile(
      path.join(dir, "comandos.md"),
      "# Comandos\n\n| ID | Fecha y hora | Comando | Estado | Origen | Autor | Nota |\n|---|---|---|---|---|---|---|\n| C1 | 2026-12-07 10:00 | /openspec-review " +
        name +
        " | ejecutado | usuario | Test | APROBADO |\n",
      "utf8",
    );
  }
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `git ${args.join(" ")} falló: ${res.stderr}`);
    return res.stdout.trim();
  };
  runGit(["init", "-b", mainBranch]);
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: base con dos cambios"]);

  const wtA = path.join(root, "paralelo", "cambio-a-1");
  const wtB = path.join(root, "paralelo", "cambio-b-1");
  runGit(["worktree", "add", "-b", "feat/cambio-a-1", wtA]);
  runGit(["worktree", "add", "-b", "feat/cambio-b-1", wtB]);

  // Crea cambio-c en main DESPUÉS de abrir ambos worktrees para comprobar que
  // `--estado` dentro de cambio-a lee el catálogo real desde MAIN_ROOT.
  const dirC = path.join(root, "openspec", "changes", "cambio-c");
  await mkdir(dirC, { recursive: true });
  await writeFile(path.join(dirC, "tasks.md"), approvedTasks("cambio-c"), "utf8");
  runGit(["add", "."]);
  runGit(["commit", "-m", "docs(openspec): añade cambio-c en main"]);

  return { root, wtA, wtB, runGit };
}

// Binario `gh` falso para los tests: sin red y con respuestas controladas.

export async function makeFakeGh(bodyLines) {
  const binDir = await mkdtemp(path.join(tmpdir(), "docs-sync-gh-"));
  const fakeScript = path.join(binDir, "fake-gh.mjs");
  await writeFile(fakeScript, bodyLines.join("\n"), "utf8");
  const ghBin = process.platform === "win32" ? path.join(binDir, "gh.cmd") : path.join(binDir, "gh");
  if (process.platform === "win32") {
    await writeFile(ghBin, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`, "utf8");
  } else {
    await writeFile(ghBin, `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`, {
      encoding: "utf8",
      mode: 0o755,
    });
  }
  return ghBin;
}

// `gh` falso guionizado para la PR del fix: responde a `pr list` con las PRs
// indicadas y a `pr view` con el rollup; puede fallar como proveedor caído y
// registra cada llamada para comprobar que no se consulta CI ajena.

export async function makeFixGh({ prs = [], rollup = [{ conclusion: "SUCCESS" }], fail = false, logFile = null } = {}) {
  const body = [];
  if (fail) {
    body.push("process.exit(1);");
  } else {
    if (logFile) body.push('import { appendFileSync } from "node:fs";');
    body.push('const args = process.argv.slice(2);');
    if (logFile) {
      body.push(`appendFileSync(${JSON.stringify(logFile)}, args.join(" ") + "\\n", "utf8");`);
    }
    body.push('if (args[0] === "pr" && args[1] === "list") {');
    body.push(`  process.stdout.write(${JSON.stringify(JSON.stringify(prs))});`);
    body.push('} else if (args[0] === "pr" && args[1] === "view") {');
    body.push(
      `  process.stdout.write(${JSON.stringify(JSON.stringify({ statusCheckRollup: rollup }))});`,
    );
    body.push("} else {");
    body.push('  process.stdout.write("[]");');
    body.push("}");
  }
  return makeFakeGh(body);
}

export function makeFixDocsRunner(root, ghBin) {
  return (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
}

export async function makeFixWorktree(root, runGit, name = "fix-login", branch = "fix/urgencia-login") {
  const fixDir = path.join(root, "paralelo", name);
  runGit(["worktree", "add", "-b", branch, fixDir]);
  await writeFile(path.join(fixDir, "nota-fix.md"), "cambio\n", "utf8");
  runGit(["add", "."], fixDir);
  runGit(["commit", "-m", "fix: cambia"], fixDir);
  return fixDir;
}

// --------------------------------------------------------------- (externa)
// Una tarea `(externa)` se verifica tras desplegar: no la puede cerrar el
// implementer y `docs-sync` no debe proponerla a `/coordinar` ni archivar el
// cambio mientras siga pendiente.

export const EXTERNAL_PLAN_TASKS = `# Tareas

## 1. Implementación
> Entrega: código · Dominios: backend

- [x] 1.1 Base
- [ ] 1.2 Siguiente
- [ ] 1.3 Verificar en pre (cubre escenario: despliegue). \`(test: none)\` \`(externa)\`
`;

export async function makeEstadoProjectExterna() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [x] 1.1 Implementada",
    "- [ ] 1.2 Verificar en pre (test: none) (externa)",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "| 1.1 (bloque 1) | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 13:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "externa"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

export async function makeEstadoProjectExternaMerged() {
  const root = await makeEstadoProjectExterna();
  spawnSync("git", ["switch", "-c", "feat/nuevo-1"], { cwd: root, encoding: "utf8" });
  await writeFile(path.join(root, "rama.txt"), "x\n", "utf8");
  spawnSync("git", ["add", "rama.txt"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "rama"],
    { cwd: root, encoding: "utf8" },
  );
  spawnSync("git", ["switch", "main"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "merge", "--no-ff", "feat/nuevo-1", "-m", "merge"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

export async function makeEstadoProjectSoloExterna() {
  const root = await makeEstadoProjectNuevo();
  const tasks = [
    "# Tareas",
    "",
    "## 1. A",
    "",
    "- [ ] 1.1 Verificar en pre (test: none) (externa)",
    "",
    "## Revisiones",
    "",
    "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
    "|---|---|---|---|---|",
    "| artefactos | APROBADO | Test/Modelo | ~1k tok | 2026-11-30 12:00 |",
    "",
  ].join("\n");
  await writeFile(path.join(root, "openspec", "changes", "nuevo", "tasks.md"), tasks, "utf8");
  spawnSync("git", ["add", "-A"], { cwd: root, encoding: "utf8" });
  spawnSync(
    "git",
    ["-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "-m", "externa"],
    { cwd: root, encoding: "utf8" },
  );
  return root;
}

// ------------------------------------------------------- 2.5 motor canónico
// Proyecto mínimo con rama principal configurable (`docs.mainBranch`), un carril
// en una ruta con espacios, dos cambios activos y un archivado para
// `--historial`. El motor del árbol principal es la copia real del script.

export async function makeCanonicalProject({
  mainBranch = "trunk",
  config = undefined,
  includeReader = true,
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-canonical-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await copyEngine(root, { includeReader });
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  if (config === undefined) {
    await writeFile(
      path.join(root, "harness.config.json"),
      `${JSON.stringify({ docs: { mainBranch } }, null, 2)}\n`,
      "utf8",
    );
  } else if (config !== null) {
    await writeFile(
      path.join(root, "harness.config.json"),
      typeof config === "string" ? config : JSON.stringify(config, null, 2),
      "utf8",
    );
  }
  await writeFile(
    path.join(root, "MEMORY.md"),
    "# Memoria\n\n| Cambio | Hechas/Total | Estado |\n|---|---|---|\n| `cambio-a` | 0/2 | en curso |\n| `cambio-b` | 0/2 | en curso |\n",
    "utf8",
  );
  const tasks = (done) =>
    [
      "# Tareas",
      "",
      "## 1. Núcleo",
      "> Entrega: base · Dominios: api",
      "",
      `- [${done}] 1.1 Primera (test: unit)`,
      "- [ ] 1.2 Segunda (test: unit)",
      "",
      "## Revisiones",
      "",
      "| Alcance | Veredicto | Agente | Coste | Fecha y hora |",
      "|---|---|---|---|---|",
      "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-10 10:00 |",
      "",
    ].join("\n");
  for (const name of ["cambio-a", "cambio-b"]) {
    const dir = path.join(root, "openspec", "changes", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "tasks.md"), tasks(" "), "utf8");
  }
  const archiveDir = path.join(root, "openspec", "changes", "archive", "2026-11-01-viejo");
  await mkdir(archiveDir, { recursive: true });
  await writeFile(
    path.join(archiveDir, "tasks.md"),
    "# Tareas\n\n## 1. A\n\n- [x] 1.1 Hecha\n- [x] 1.2 Hecha\n",
    "utf8",
  );
  const runGit = (args, cwd = root) => {
    const res = spawnSync(
      "git",
      ["-c", "user.email=test@example.test", "-c", "user.name=Test", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `git ${args.join(" ")} falló: ${res.stderr}`);
    return res.stdout.trim();
  };
  runGit(["init", "-b", mainBranch]);
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: base canónica"]);
  const laneDir = path.join(root, "paralelo con espacios", "cambio-a-1");
  runGit(["worktree", "add", "-b", "feat/cambio-a-1", laneDir]);
  return { root, laneDir, subDir: path.join(laneDir, "docs"), runGit, mainBranch };
}

export const normalizeRealPath = (target) => {
  const real = realpathSync(target);
  return process.platform === "win32" ? real.toLowerCase() : real;
};

// ------------------------------------------- D2 frescura de la principal local
// Proyecto canónico con remoto local real: el desfase se simula empujando un
// commit y rebobinando la principal, igual que tras mergear una PR desde otro
// clon. Las refs se mueven sin tocar la copia local de `docs-sync.mjs`, así que
// la validación canónica sigue aceptando el árbol.

export async function makeCanonicalProjectRemote() {
  const project = await makeCanonicalProject();
  const { root, mainBranch, runGit } = project;
  const remoteDir = await mkdtemp(path.join(tmpdir(), "docs-sync-canonical-bare-"));
  const remoteUrl = remoteDir.replace(/\\/g, "/");
  runGit(["init", "--bare", remoteUrl]);
  runGit(["remote", "add", "origin", remoteUrl]);
  runGit(["push", "origin", mainBranch]);
  const ghBin = await makeFixGh({ prs: [] });
  const runDocs = (cwd, args) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, OPENSPEC_GH_BIN: ghBin },
    });
  const advanceOrigin = async (name) => {
    await writeFile(path.join(root, name), "avance remoto\n", "utf8");
    runGit(["add", "."], root);
    runGit(["commit", "-m", `docs: avance en origin (${name})`]);
    runGit(["push", "origin", mainBranch]);
    runGit(["reset", "--hard", "HEAD~1"], root);
  };
  return { ...project, remoteDir, runDocs, advanceOrigin };
}

// --- Lector puro de la puerta de artefactos (scripts/artifact-review.mjs) ---

export const FINDINGS_HEADER = `| ID | Alcance | Severidad | Dónde | Disposición | Dueño | Ronda |
|---|---|---|---|---|---|---|`;

export const REVIEWS_HEADER = `| Alcance | Veredicto | Agente | Coste | Fecha y hora |
|---|---|---|---|---|`;

export const APPROVED_REVIEW = `| artefactos | APROBADO · 0 C · 0 W · 1 S | Test/Modelo (high) | ~1k tok | 2026-12-11 18:00 |`;

export const CHANGES_REVIEW = `| artefactos | CAMBIOS NECESARIOS · causa: alcance | Test/Modelo (high) | ~1k tok | 2026-12-11 18:00 |`;

export const DELTA_APPROVED_REVIEW = `| artefactos (delta) | APROBADO · 0 C · 0 W · 0 S | Test/Modelo (high) | ~1k tok | 2026-12-11 19:00 |`;

export const DELTA_CHANGES_REVIEW = `| artefactos (delta) | CAMBIOS NECESARIOS · causa: test | Test/Modelo (high) | ~1k tok | 2026-12-11 19:00 |`;

export function tasksForGate({ findings = null, reviews = null } = {}) {
  const parts = ["# Tareas", ""];
  if (findings !== null) {
    parts.push("## Hallazgos", "", FINDINGS_HEADER, ...findings, "");
  }
  if (reviews !== null) {
    parts.push("## Revisiones", "", REVIEWS_HEADER, ...reviews, "");
  }
  return parts.join("\n");
}

export function tasksWithFindings(section, reviews = [APPROVED_REVIEW]) {
  return `# Tareas

## Hallazgos

${section}

## Revisiones

${REVIEWS_HEADER}
${reviews.join("\n")}
`;
}

export const VALID_AHORA_FINDINGS = `| ID | Alcance | Disposición |
|---|---|---|
| W1 | artefactos | Ahora: pendiente |`;

export const VALID_NON_BLOCKING_FINDINGS = `| ID | Alcance | Disposición |
|---|---|---|
| S1 | artefactos | corregido (ronda 1) |`;

export const ILLEGIBLE_FINDINGS = `| ID | Alcance | Severidad | Dónde | Dueño | Ronda |
|---|---|---|---|---|---|
| W9 | artefactos | WARNING | tasks.md:10 | coordinador | 1 |`;

// Cinco «Ahora» de alcance exacto y un hallazgo diferido al bloque 2, todos
// con filas legibles.

export const AHORA_FINDINGS = [
  "| W1 | artefactos | WARNING | tasks.md:14-16 | Ahora: declarar la cobertura escenario → tarea. | coordinador | 1 |",
  "| W2 | artefactos | WARNING | tasks.md:14 | Ahora: comprobar los criterios de tamaño de la tarea. | coordinador | 1 |",
  "| W3 | artefactos | WARNING | specs/ejemplo/spec.md, design.md | Ahora: precisar el escenario de carga. | coordinador | 1 |",
  "| S1 | artefactos | SUGGESTION | specs/ejemplo/spec.md | Ahora: precisar el aviso en el texto normativo. | coordinador | 1 |",
  "| S2 | artefactos | SUGGESTION | design.md, tasks.md:7 | Ahora: fijar el inventario vacío válido. | coordinador | 1 |",
  "| W5 | artefactos | WARNING | specs/ejemplo/spec.md:7-20 | Bloque 2 | implementer bloque 2 | 1 |",
];

// --- Puerta de artefactos en la consulta y el decisor (tarea 2.2) ---
// Integración real del motor con el lector compartido: estado humano/JSON y
// `--decide` sobre trazas con `## Hallazgos` y `## Revisiones`. Los fixtures no
// son Git: el motor los trata como árbol principal y permite el alcance múltiple.

export const GATE_FINDINGS_HEADER = `| ID | Alcance | Severidad | Dónde | Disposición | Dueño | Ronda |
|---|---|---|---|---|---|---|`;

export const GATE_REVIEWS_HEADER = `| Alcance | Veredicto | Agente | Coste | Fecha y hora |
|---|---|---|---|---|`;

export const GATE_APPROVED = "| artefactos | APROBADO · 0 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-11 10:00 |";

export const GATE_CHANGES = "| artefactos | CAMBIOS NECESARIOS · causa: test | Test/Modelo | ~1k tok | 2026-12-11 09:00 |";

export const GATE_AHORA = "| H1 | artefactos | BLOCKER | tasks.md | Ahora: corrige la tabla | dueño | 1 |";

export const GATE_PENDING = "| H1 | artefactos | BLOCKER | tasks.md | corregido (pendiente de revisión) | dueño | 1 |";

export function gateTasks({ done = " ", findings = [], reviews = [] } = {}) {
  const lines = [
    "# Tareas",
    "",
    "## 1. Núcleo",
    "> Entrega: base · Dominios: api",
    "",
    `- [${done}] 1.1 Primera (test: unit)`,
    "- [ ] 1.2 Segunda (test: unit)",
  ];
  if (findings !== null) {
    lines.push("", "## Hallazgos", "", GATE_FINDINGS_HEADER, ...findings);
  }
  if (reviews !== null) {
    lines.push("", "## Revisiones", "", GATE_REVIEWS_HEADER, ...reviews);
  }
  return `${lines.join("\n")}\n`;
}

export async function makeArtifactGateProject(changes) {
  const root = await mkdtemp(path.join(tmpdir(), "docs-sync-gate-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  await copyEngine(root);
  await writeFile(path.join(root, "docs", "guia.md"), "---\ntype: guia\n---\n\n# Guía\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  const names = Object.keys(changes);
  await writeFile(
    path.join(root, "MEMORY.md"),
    [
      "# Memoria",
      "",
      "| Cambio | Hechas/Total | Estado |",
      "|---|---|---|",
      ...names.map((name) => `| \`${name}\` | 0/2 | en curso |`),
      "",
    ].join("\n"),
    "utf8",
  );
  for (const [name, tasks] of Object.entries(changes)) {
    const dir = path.join(root, "openspec", "changes", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "tasks.md"), tasks, "utf8");
    await writeFile(
      path.join(dir, "comandos.md"),
      "# Comandos\n\n| ID | Fecha y hora | Comando | Estado | Origen | Autor | Nota |\n|---|---|---|---|---|---|---|\n",
      "utf8",
    );
  }
  return root;
}

export function runGateDocs(root, args) {
  const env = { ...process.env };
  delete env.GITHUB_REF_NAME;
  return spawnSync(process.execPath, [path.join(root, "scripts", "docs-sync.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env,
  });
}

// --- Puerta de artefactos en el siguiente paso y su registro (tarea 2.2a) ---
// `--siguiente` y `--cierre` consumen la misma señal que la vista y el decisor:
// un cambio completo no se archiva sin la puerta clara y `--cierre` no anota
// como `pendiente` una recomendación bloqueada.

export const gateDelta = (cause) =>
  `| artefactos (delta) | CAMBIOS NECESARIOS · causa: ${cause} · 1 C · 0 W · 0 S | Test/Modelo | ~1k tok | 2026-12-11 12:00 |`;

export function gateCompleteTasks(options = {}) {
  return gateTasks({ ...options, done: "x" }).replace("- [ ] 1.2", "- [x] 1.2");
}

export const gateMalformedComplete = [
  "# Tareas",
  "",
  "## 1. Núcleo",
  "> Entrega: base · Dominios: api",
  "",
  "- [x] 1.1 Primera (test: unit)",
  "- [x] 1.2 Segunda (test: unit)",
  "",
  "## Hallazgos",
  "",
  "| ID | Alcance | Severidad |",
  "|---|---|---|",
  "| W1 | artefactos | BLOCKER |",
  "",
  "## Revisiones",
  "",
  GATE_REVIEWS_HEADER,
  GATE_APPROVED,
  "",
].join("\n");

export const trailingSiguiente = (stdout) => stdout.trimEnd().split("\n").slice(-2);

export const readGateCommandLog = (root, change = "cambio-a") =>
  readFile(path.join(root, "openspec", "changes", change, "comandos.md"), "utf8").catch(() => "");
