#!/usr/bin/env node
// Configura el template en el proyecto actual: pide los datos, sustituye los
// placeholders de AGENTS.md y de los agentes, escribe harness.config.json y
// valida documentación y secretos.
//
//   node bootstrap.mjs                 # interactivo
//   node bootstrap.mjs --yes --name "Acme Notes" --slug acme-notes ...
//   node bootstrap.mjs --help
//
// No copia ficheros: el template ya está en el proyecto. Si vienes de otro
// repositorio, copia el contenido del template antes de ejecutarlo.

import { spawnSync } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const USAGE = `Uso:
  node bootstrap.mjs [opciones]

Opciones:
  --name <texto>              Nombre del proyecto
  --slug <texto>              Slug (por defecto, derivado del nombre)
  --description <texto>       Descripción corta
  --stack <texto>             Stack del proyecto
  --source-dirs <texto>       Directorios de código, separados por comas
  --build <comando>           Comando de build
  --test <comando>            Comando de tests
  --format <comando>          Comando de formato
  --implement-hard <modelo>   Modelo de implementación [HARD]
  --implement-normal <modelo> Modelo de implementación NORMAL
  --implement-fast <modelo>   Modelo de implementación [FAST]
  --review-hard <modelo>      Modelo de revisión [HARD]
  --review-normal <modelo>    Modelo de revisión NORMAL
  --review-fast <modelo>      Modelo de revisión [FAST]
  --review-copy-dir <ruta>    Directorio de copias de revisión
  --main-branch <rama>        Rama desplegable (por defecto, main)
  --skip-model-check          No valida los IDs de modelo contra 'opencode models'
  --yes                       No pide confirmación
  --force                     Sobrescribe harness.config.json si existe
  --help                      Muestra esta ayuda
`;

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`Argumento no reconocido: ${arg}`);
    const key = arg.slice(2);
    if (key === "yes" || key === "force" || key === "help" || key === "skip-model-check") {
      parsed[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Falta el valor de --${key}`);
    }
    parsed[key] = value;
    i += 1;
  }
  return parsed;
}

function slugify(value) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function assertNoPlaceholders(file, text) {
  const found = [...text.matchAll(/\{\{([\w.-]+)\}\}/g)].map((match) => match[1]);
  if (found.length > 0) {
    throw new Error(`Placeholder sin resolver en ${file}: ${[...new Set(found)].join(", ")}`);
  }
}

const MODEL_ID_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._:-]+)+(?:#[A-Za-z0-9._-]+)?$/;

function parseAndValidateModelSyntax(value, label) {
  const trimmed = String(value ?? "").trim();
  if (!MODEL_ID_RE.test(trimmed)) {
    throw new Error(
      `Formato de modelo inválido en "${label}" ("${trimmed}"): usa <proveedor>/<modelo>[#variante] sin espacios (p. ej. github-copilot/claude-sonnet-5.5#high).`,
    );
  }
  const [base, variant = null] = trimmed.split("#");
  return { full: trimmed, base, variant };
}

function discoverOpenCodeModels() {
  const bin = process.env.OPENCODE_BIN || "opencode";
  const res = spawnSync(bin, ["models"], {
    encoding: "utf8",
    shell: process.platform === "win32",
    timeout: 15000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.error || res.status !== 0) {
    return { available: null, list: [], byProvider: new Map() };
  }
  const list = (res.stdout ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("/") && !line.startsWith("#") && !/\s/.test(line));
  const unique = [...new Set(list)].sort();
  const byProvider = new Map();
  for (const id of unique) {
    const provider = id.split("/")[0];
    if (!byProvider.has(provider)) byProvider.set(provider, []);
    byProvider.get(provider).push(id);
  }
  return { available: new Set(unique), list: unique, byProvider };
}

function suggestModels(base, list) {
  const needle = (base.split("/").pop() || base).toLowerCase();
  if (!needle) return [];
  return list.filter((item) => item.toLowerCase().includes(needle)).slice(0, 5);
}

async function askInteractiveModel(rl, label, catalog, skipCheck) {
  let lastMatches = catalog.list.length > 0 && catalog.list.length <= 25 ? catalog.list : [];
  while (true) {
    const raw = (await rl.question(`${label}: `)).trim();
    if (!raw) {
      process.stdout.write(`  El campo "${label}" es obligatorio.\n`);
      continue;
    }

    if (catalog.list.length > 0) {
      if (raw === "?") {
        lastMatches = catalog.list;
        lastMatches.forEach((m, idx) => process.stdout.write(`  ${idx + 1}) ${m}\n`));
        process.stdout.write("  Elige número (ej. 1 o 1#high) o escribe parte del nombre para filtrar.\n");
        continue;
      }

      const numMatch = /^(\d+)(#[A-Za-z0-9._-]+)?$/.exec(raw);
      if (numMatch && lastMatches.length > 0) {
        const chosenBase = lastMatches[Number(numMatch[1]) - 1];
        if (!chosenBase) {
          process.stdout.write(`  Número fuera de rango (1-${lastMatches.length}).\n`);
          continue;
        }
        const resolved = `${chosenBase}${numMatch[2] ?? ""}`;
        process.stdout.write(`  -> ${resolved}\n`);
        return resolved;
      }

      if (!raw.includes("/")) {
        const q = raw.toLowerCase();
        const matches = catalog.list.filter((m) => m.toLowerCase().includes(q));
        if (matches.length === 0) {
          process.stdout.write(
            `  Sin coincidencias para "${raw}" en 'opencode models'. Prueba otro texto o '?' para listar todos.\n`,
          );
          continue;
        }
        lastMatches = matches.slice(0, 30);
        lastMatches.forEach((m, idx) => process.stdout.write(`  ${idx + 1}) ${m}\n`));
        if (matches.length > 30) {
          process.stdout.write(`  ... (${matches.length - 30} más; afina el filtro)\n`);
        }
        process.stdout.write("  Elige número (ej. 1 o 1#high) o escribe otro filtro.\n");
        continue;
      }
    }

    let parsed;
    try {
      parsed = parseAndValidateModelSyntax(raw, label);
    } catch (err) {
      process.stdout.write(`  ${err.message}\n`);
      continue;
    }

    if (!skipCheck && catalog.available && !catalog.available.has(parsed.base)) {
      const hints = suggestModels(parsed.base, catalog.list);
      const hintMsg = hints.length > 0 ? ` Similares: ${hints.join(", ")}.` : "";
      process.stdout.write(
        `  El modelo "${parsed.base}" no figura en 'opencode models'. Ejecuta '/connect' en OpenCode (p. ej. GitHub Copilot) o escribe parte del nombre para filtrar.${hintMsg}\n`,
      );
      continue;
    }

    return parsed.full;
  }
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function runNode(label, args) {
  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(`\n[${label}] falló\n`);
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    process.exit(result.status ?? 1);
  }
  process.stdout.write(`[${label}] OK\n`);
}

function resetHarnessHistoryForAdoption(text) {
  const sectionStart = text.indexOf("## 2. Registro de refinamientos");
  const nextSection = text.indexOf("\n## 3.", sectionStart);
  if (sectionStart === -1 || nextSection === -1) return text;
  const freshSection = [
    "## 2. Registro de refinamientos",
    "",
    "Solo entran decisiones que cambiaron el comportamiento del sistema. Un ajuste de presupuesto, una versión de paquete o una preferencia no entran. `/curar` propone 0–3 filas por tanda; el humano aprueba antes de cambiar una regla.",
    "",
    "*(El historial de refinamientos del template de origen puede consultarse en `openspec-software-factory-template/docs/harness.md`; esta tabla registra solo las decisiones de este proyecto.)*",
    "",
    "| Fecha | Origen | Hueco | Decisión | Dónde | Commit |",
    "|---|---|---|---|---|---|",
    "",
  ].join("\n");
  return text.slice(0, sectionStart) + freshSection + text.slice(nextSection + 1);
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(USAGE);
    return;
  }

  const values = {
    name: flags.name ?? "",
    slug: flags.slug ?? "",
    description:
      flags.description ??
      "Proyecto gestionado con OpenSpec, subagentes, gates, traza y curador.",
    stack: flags.stack ?? "",
    sourceDirs: flags["source-dirs"] ?? "",
    build: flags.build ?? "",
    test: flags.test ?? "",
    format: flags.format ?? "",
    implementHard: flags["implement-hard"] ?? "",
    implementNormal: flags["implement-normal"] ?? "",
    implementFast: flags["implement-fast"] ?? "",
    reviewHard: flags["review-hard"] ?? "",
    reviewNormal: flags["review-normal"] ?? "",
    reviewFast: flags["review-fast"] ?? "",
    reviewCopyDir: flags["review-copy-dir"] ?? ".review",
    mainBranch: flags["main-branch"] ?? "main",
  };

  const projectRequired = [
    ["name", "Nombre del proyecto"],
    ["stack", "Stack del proyecto"],
    ["sourceDirs", "Directorios de código"],
    ["build", "Comando de build"],
    ["test", "Comando de tests"],
    ["format", "Comando de formato"],
  ];
  const modelRequired = [
    ["implementHard", "Modelo de implementación [HARD]"],
    ["implementNormal", "Modelo de implementación NORMAL"],
    ["implementFast", "Modelo de implementación [FAST]"],
    ["reviewHard", "Modelo de revisión [HARD]"],
    ["reviewNormal", "Modelo de revisión NORMAL"],
    ["reviewFast", "Modelo de revisión [FAST]"],
  ];
  const required = [...projectRequired, ...modelRequired];

  const missing = required.filter(([key]) => !values[key]);
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  if (missing.length > 0 && (!interactive || flags.yes)) {
    throw new Error(
      `Faltan valores: ${missing.map(([, label]) => label).join(", ")}. Usa --help para ver las opciones.`,
    );
  }

  const skipModelCheck = Boolean(flags["skip-model-check"]);
  const catalog = skipModelCheck
    ? { available: null, list: [], byProvider: new Map() }
    : discoverOpenCodeModels();

  if (interactive && !flags.yes) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      for (const [key, label] of projectRequired) {
        if (!values[key]) {
          const answer = (await rl.question(`${label}: `)).trim();
          if (!answer) throw new Error(`El campo "${label}" es obligatorio.`);
          values[key] = answer;
        }
      }

      if (modelRequired.some(([key]) => !values[key])) {
        if (catalog.available && catalog.list.length > 0) {
          const summary = [...catalog.byProvider.entries()]
            .map(([prov, items]) => `${prov} (${items.length})`)
            .join(", ");
          process.stdout.write(`\nModelos detectados en 'opencode models': ${summary}\n`);
          const externalProviders = [...catalog.byProvider.keys()].filter((p) => p !== "opencode");
          if (externalProviders.length === 0) {
            process.stdout.write(
              "Aviso: aún no hay proveedores externos enganchados. Si vas a usar una suscripción (p. ej. GitHub Copilot), abre antes 'opencode', lanza '/connect' y repite el bootstrap.\n",
            );
          }
          if (catalog.list.length <= 25) {
            catalog.list.forEach((m, idx) => process.stdout.write(`  ${idx + 1}) ${m}\n`));
          }
          process.stdout.write(
            "Puedes escribir el ID (<proveedor>/<modelo>[#variante]), un número (ej. 1 o 1#high), '?' para listar todos o texto para filtrar (ej. copilot, sonnet, gpt).\n\n",
          );
        } else if (!skipModelCheck) {
          process.stdout.write(
            "\nAviso: no se pudo consultar 'opencode models'. Asegúrate de instalar OpenCode y conectar tu proveedor con '/connect' (p. ej. GitHub Copilot).\n\n",
          );
        }

        for (const [key, label] of modelRequired) {
          if (!values[key]) {
            values[key] = await askInteractiveModel(rl, label, catalog, skipModelCheck);
          }
        }
      }

      // Opcionales: se muestran con su valor por defecto; Enter lo conserva.
      values.slug = values.slug || slugify(values.name);
      const optional = [
        ["slug", `Slug [${values.slug}]`],
        ["description", `Descripción [${values.description}]`],
        ["reviewCopyDir", `Directorio de copias de revisión [${values.reviewCopyDir}]`],
        ["mainBranch", `Rama principal [${values.mainBranch}]`],
      ];
      for (const [key, label] of optional) {
        const answer = (await rl.question(`${label}: `)).trim();
        if (answer) values[key] = answer;
      }
    } finally {
      rl.close();
    }
  }

  for (const [key, label] of modelRequired) {
    const parsed = parseAndValidateModelSyntax(values[key], label);
    values[key] = parsed.full;
    if (!skipModelCheck && catalog.available && !catalog.available.has(parsed.base)) {
      const hints = suggestModels(parsed.base, catalog.list);
      const hintMsg = hints.length > 0 ? ` Similares disponibles: ${hints.join(", ")}.` : "";
      throw new Error(
        `El modelo "${parsed.full}" (${label}) no figura en 'opencode models'. Conecta antes el proveedor en OpenCode con '/connect' (p. ej. GitHub Copilot), verifica con 'opencode models' o añade --skip-model-check.${hintMsg}`,
      );
    }
  }
  if (!skipModelCheck && catalog.available === null && (!interactive || flags.yes)) {
    process.stderr.write(
      "Aviso: no se pudo consultar 'opencode models'; se omitió la validación contra proveedores conectados.\n",
    );
  }

  values.slug = values.slug || slugify(values.name);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(values.slug)) {
    throw new Error(`Slug no válido: "${values.slug}". Usa minúsculas, números y guiones.`);
  }

  const configPath = path.join(ROOT, "harness.config.json");
  if ((await exists(configPath)) && !flags.force) {
    throw new Error(
      "harness.config.json ya existe. Revisa la configuración o usa --force para sobrescribirla.",
    );
  }

  const replacements = {
    projectName: values.name,
    projectSlug: values.slug,
    projectDescription: values.description,
    stackDescription: values.stack,
    sourceDirs: values.sourceDirs,
    buildCommand: values.build,
    testCommand: values.test,
    formatCommand: values.format,
    modelImplementHard: values.implementHard,
    modelImplementNormal: values.implementNormal,
    modelImplementFast: values.implementFast,
    modelReviewHard: values.reviewHard,
    modelReviewNormal: values.reviewNormal,
    modelReviewFast: values.reviewFast,
    reviewCopyDir: values.reviewCopyDir,
    mainBranch: values.mainBranch,
  };

  process.stdout.write("\nConfiguración:\n");
  for (const [key, value] of Object.entries(replacements)) {
    process.stdout.write(`  ${key}: ${value}\n`);
  }

  if (!flags.yes && !interactive) {
    throw new Error("Entorno no interactivo: añade --yes para aplicar los cambios.");
  }

  if (!flags.yes) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = (await rl.question("\n¿Aplicar estos cambios? [y/N]: ")).trim().toLowerCase();
      if (answer !== "y" && answer !== "sí" && answer !== "si") {
        process.stdout.write("Cancelado.\n");
        return;
      }
    } finally {
      rl.close();
    }
  }

  const files = [
    "AGENTS.md",
    ".opencode/agents/implementer.md",
    ".opencode/agents/reviewer.md",
    ".opencode/agents/openspec-reviewer.md",
    ".opencode/commands/coordinar.md",
    ".opencode/commands/revisar.md",
    "MEMORY.md",
    "docs/harness.md",
  ];

  for (const file of files) {
    const full = path.join(ROOT, file);
    if (!(await exists(full))) continue;
    let text = await readFile(full, "utf8");
    for (const [key, value] of Object.entries(replacements)) {
      text = text.replaceAll(`{{${key}}}`, value);
    }
    if (file === "docs/harness.md") {
      text = resetHarnessHistoryForAdoption(text);
    }
    assertNoPlaceholders(file, text);
    await writeFile(full, text, "utf8");
  }

  const config = {
    project: { slug: values.slug, displayName: values.name },
    stack: {
      description: values.stack,
      sourceDirs: values.sourceDirs,
      buildCommand: values.build,
      testCommand: values.test,
      formatCommand: values.format,
    },
    worktree: {
      sharedDirs: [],
    },
    models: {
      implementHard: values.implementHard,
      implementNormal: values.implementNormal,
      implementFast: values.implementFast,
      reviewHard: values.reviewHard,
      reviewNormal: values.reviewNormal,
      reviewFast: values.reviewFast,
    },
    reviewCopyDir: values.reviewCopyDir,
    automation: {
      openPr: "ask",
      merge: "ask",
      pauseAfterHard: true,
      ambiguity: "fail",
      domainCollision: "stop",
    },
    docs: {
      dir: "docs",
      indexFile: "docs/index.md",
      memoryFile: "MEMORY.md",
      agentsFile: "AGENTS.md",
      changesDir: "openspec/changes",
      mainBranch: values.mainBranch,
      commandLog: false,
      excludedDirs: {},
      limits: {
        maxResultChars: 240,
        memoryMaxLines: 85,
        memoryMaxChars: 6500,
        agentsMaxLines: 125,
        agentsMaxChars: 14000,
        agentsMaxLineChars: 450,
      },
      mutationMarkerPattern: "\\b(Mutaci[oó]n temporal|TODO:\\s*revertir)\\b",
    },
  };
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

  await mkdir(path.join(ROOT, "openspec", "changes"), { recursive: true });
  await mkdir(path.join(ROOT, "openspec", "specs"), { recursive: true });
  await mkdir(path.join(ROOT, "docs"), { recursive: true });

  await runNode("docs-sync", ["scripts/docs-sync.mjs"]);
  await runNode("docs-sync --check", ["scripts/docs-sync.mjs", "--check"]);
  await runNode("check-secrets", ["scripts/check-secrets.mjs"]);

  process.stdout.write(`
Listo. Siguientes pasos:
1. Revisa AGENTS.md y .opencode/agents/*.md.
2. Si el proyecto aún no usa OpenSpec: openspec init.
3. Crea el primer cambio con /opsx-propose <cambio>.
4. Implementa con /coordinar (tarea o bloque), revisa con /revisar y cura con /curar al cerrar el cambio.
`);
}

main().catch((error) => {
  process.stderr.write(`\nError: ${error.message}\n`);
  process.exit(1);
});
