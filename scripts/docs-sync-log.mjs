import { readdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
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

export const COMMAND_LOG_FILE = "comandos.md";
export const COMMAND_LOG_PREAMBLE =
  "# Comandos\n\nTraza de los comandos del harness de este cambio: lo propuesto, lo ejecutado, lo bloqueado y lo omitido. Es auditoría, no la fuente de `--estado`.";
export const COMMAND_LOG_TABLE =
  "| ID | Fecha y hora | Comando | Estado | Origen | Autor | Nota |\n|---|---|---|---|---|---|---|";
export const COMMAND_LOG_STATES = new Set(["pendiente", "ejecutado", "bloqueado", "omitido"]);
export const COMMAND_LOG_ORIGINS = new Set(["usuario", "propuesto"]);

export function gitAuthor() {
  for (const key of ["user.name", "user.email"]) {
    const result = spawnSync("git", ["config", key], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const value = (result.stdout ?? "").trim();
    if (result.status === 0 && value) return value;
  }
  return "—";
}

export function nowStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Divide una fila por `|` no escapados y descarta los bordes vacíos.
export function splitCommandRow(line) {
  const cells = [];
  let current = "";
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\" && line[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (line[i] === "|") {
      cells.push(current);
      current = "";
      continue;
    }
    current += line[i];
  }
  cells.push(current);
  return cells.slice(1, -1).map((cell) => cell.trim());
}

export function parseCommandLog(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const headerIndex = lines.findIndex((line) => /^\|\s*ID\s*\|/.test(line));
  if (headerIndex === -1) return { hasHeader: false, preamble: text.trimEnd(), rows: [] };
  // La cabecera manda: los `comandos.md` anteriores a la columna `Autor` se
  // siguen leyendo sin migrarlos a mano.
  const header = splitCommandRow(lines[headerIndex]).map((cell) => cell.toLowerCase());
  const column = (name) => header.indexOf(name.toLowerCase());
  const columns = {
    id: column("ID"),
    when: column("Fecha y hora"),
    command: column("Comando"),
    estado: column("Estado"),
    origen: column("Origen"),
    autor: column("Autor"),
    nota: column("Nota"),
  };
  const rows = [];
  for (let i = headerIndex + 2; i < lines.length; i += 1) {
    if (!lines[i].startsWith("|")) break;
    const cells = splitCommandRow(lines[i]);
    const value = (key) => (columns[key] >= 0 ? (cells[columns[key]] ?? "") : "");
    const id = value("id");
    if (!id) continue;
    rows.push({
      id,
      when: value("when"),
      command: value("command"),
      estado: value("estado"),
      origen: value("origen"),
      autor: value("autor"),
      nota: value("nota"),
    });
  }
  return { hasHeader: true, preamble: lines.slice(0, headerIndex).join("\n").trimEnd(), rows };
}

export function renderCommandLog({ preamble, rows }) {
  const head = `${preamble || COMMAND_LOG_PREAMBLE}\n\n${COMMAND_LOG_TABLE}`;
  const body = rows.map(
    (row) =>
      `| ${[row.id, row.when, row.command, row.estado, row.origen, row.autor || "—", row.nota || "—"]
        .map((cell) => String(cell).replace(/\|/g, "\\|"))
        .join(" | ")} |`,
  );
  return body.length > 0 ? `${head}\n${body.join("\n")}\n` : `${head}\n`;
}

export function nextCommandId(rows) {
  const used = rows
    .map((row) => /^C(\d+)$/i.exec(row.id)?.[1])
    .filter(Boolean)
    .map(Number);
  return `C${used.length > 0 ? Math.max(...used) + 1 : 1}`;
}

// Acepta el nombre del cambio en `openspec/changes/` o, ya archivado, en
// `openspec/changes/archive/<fecha>-<cambio>` para poder registrar el cierre de
// `/opsx-archive` después de moverlo.
export async function resolveChangeDir(change) {
  const direct = path.join(CHANGES, change);
  if ((await readFile(path.join(direct, "tasks.md"), "utf8").catch(() => null)) !== null) return direct;
  for (const name of await readdir(path.join(CHANGES, "archive")).catch(() => [])) {
    if (name === change || name.endsWith(`-${change}`)) return path.join(CHANGES, "archive", name);
  }
  return null;
}

export async function registerCommand({ change, id, command, estado, origin, autor, note }) {
  // Git Bash (MSYS) convierte un argumento que empieza por `/` en una ruta de
  // Windows; se pasa sin la barra inicial y aquí se restaura.
  const normalized = command.replace(/\s+/g, " ").trim();
  if (/^[A-Za-z]:[\\/]/.test(normalized)) {
    console.error(
      'el comando llegó como ruta de Windows (Git Bash convierte los argumentos que empiezan por "/"): pásalo sin la barra inicial, por ejemplo "coordinar <cambio> <bloque>"',
    );
    process.exit(2);
  }
  command = normalized.startsWith("/") ? normalized : `/${normalized}`;
  if (!COMMAND_LOG_STATES.has(estado)) {
    console.error(`estado inválido: ${estado} (usa ${[...COMMAND_LOG_STATES].join(", ")})`);
    process.exit(2);
  }
  if (origin !== undefined && !COMMAND_LOG_ORIGINS.has(origin)) {
    console.error(`origen inválido: ${origin} (usa ${[...COMMAND_LOG_ORIGINS].join(", ")})`);
    process.exit(2);
  }
  const dir = await resolveChangeDir(change);
  if (dir === null) {
    console.error(`no existe el cambio ${change}`);
    process.exit(2);
  }
  const file = path.join(dir, COMMAND_LOG_FILE);
  const raw = await readFile(file, "utf8").catch(() => null);
  const log = raw === null ? parseCommandLog("") : parseCommandLog(raw);
  const stamp = nowStamp();
  const explicitAuthor = typeof autor === "string" && autor.trim().length > 0 ? autor.trim() : undefined;
  const author = explicitAuthor ?? gitAuthor();
  const key = (text) => text.replace(/\s+/g, " ").trim().replace(/^\/+/, "");
  let row;

  if (id) {
    row = log.rows.find((candidate) => candidate.id.toLowerCase() === id.toLowerCase());
    if (!row) {
      console.error(`${COMMAND_LOG_FILE} no tiene la fila ${id}`);
      process.exit(2);
    }
    row.estado = estado;
    row.when = stamp;
    if (origin) row.origen = origin;
    if (explicitAuthor !== undefined) row.autor = explicitAuthor;
    if (note !== undefined) row.nota = note;
  } else if (estado === "pendiente") {
    // Una propuesta nueva sustituye a la pendiente anterior.
    for (const pending of log.rows) {
      if (pending.estado === "pendiente") pending.estado = "omitido";
    }
    row = {
      id: nextCommandId(log.rows),
      when: stamp,
      command,
      estado,
      origen: origin ?? "propuesto",
      autor: author,
      nota: note ?? "",
    };
    log.rows.push(row);
  } else {
    row = [...log.rows]
      .reverse()
      .find((candidate) => candidate.estado === "pendiente" && key(candidate.command) === key(command));
    if (row) {
      row.estado = estado;
      row.when = stamp;
      if (origin) row.origen = origin;
      row.autor = author;
      if (note !== undefined) row.nota = note;
    } else {
      row = {
        id: nextCommandId(log.rows),
        when: stamp,
        command,
        estado,
        origen: origin ?? "usuario",
        autor: author,
        nota: note ?? "",
      };
      log.rows.push(row);
    }
  }

  await writeFile(file, renderCommandLog(log), "utf8");
  console.log(`${path.relative(ROOT, file).split(path.sep).join("/")}: ${row.id} ${estado}`);
}
