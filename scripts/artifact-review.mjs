// Lector puro de la puerta de artefactos.
//
// Interpreta las tablas `## Hallazgos` y `## Revisiones` de `tasks.md` sin
// ejecutar Git ni escribir nada: recibe el texto, lee columnas por cabecera y
// devuelve el estado de la puerta con los identificadores implicados.
//
// Estados de la puerta:
// - `invalid`: la tabla de hallazgos no permite leer alcance/disposición o una
//   fila de `artefactos` no declara disposición; falla cerrada.
// - `blocked`: hay hallazgos de alcance exacto `artefactos` con disposición
//   `Ahora`, aunque la revisión esté aprobada o ausente.
// - `pending-review`: hay correcciones marcadas `corregido (pendiente de
//   revisión)` que exigen una re-revisión aprobada.
// - `review-required`: no hay bloqueo propio, pero la última revisión de
//   alcance exacto `artefactos` falta o no está aprobada.
// - `clear`: sin bloqueo propio y con revisión exacta aprobada.
//
// Las filas `artefactos (delta)` no sustituyen la revisión exacta. Una tabla
// ausente o válida sin filas no bloquea por sí sola.

const FINDINGS_HEADING = /^##\s+Hallazgos\b/;
const REVIEWS_HEADING = /^##\s+Revisiones\b/;
const HEADING = /^##\s+/;
const AHORA = /^ahora\b/i;
const PENDING_REVIEW = /^corregido\s*\(\s*pendiente\s+de\s+revisión\s*\)/i;
const SEPARATOR_CELL = /^:?-{3,}:?$/;

export const ARTIFACT_SCOPE = "artefactos";

export function readArtifactGate(tasksText) {
  const lines = String(tasksText ?? "").replace(/\r\n/g, "\n").split("\n");
  const findings = readFindings(sectionLines(lines, FINDINGS_HEADING));
  const review = readReview(sectionLines(lines, REVIEWS_HEADING));

  return { state: gateState(findings, review), findings, review };
}

function sectionLines(lines, heading) {
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return null;

  const body = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (HEADING.test(lines[index])) break;
    body.push(lines[index]);
  }
  return body;
}

// Recorre una sección y extrae todas las tablas Markdown completas (cabecera y
// separador). `covered` marca las líneas de tablas válidas; `stray` conserva
// cualquier fila con pinta de tabla que no pertenezca a una, para que una
// sección de hallazgos con una tabla ilegible no se confunda con una ausencia.
function readTables(lines) {
  const tables = [];
  const covered = new Set();

  for (let index = 0; index < lines.length; index += 1) {
    if (!isTableRow(lines[index])) continue;

    const header = splitTableRow(lines[index]);
    const separatorLine = index + 1 < lines.length ? lines[index + 1] : "";
    if (!isTableRow(separatorLine)) continue;

    const separator = splitTableRow(separatorLine);
    if (separator.length !== header.length || !separator.every(isSeparatorCell)) continue;

    const rows = [];
    let cursor = index + 2;
    while (cursor < lines.length && isTableRow(lines[cursor])) {
      rows.push(splitTableRow(lines[cursor]));
      cursor += 1;
    }

    tables.push({ header, rows, start: index, end: cursor - 1 });
    for (let coveredIndex = index; coveredIndex < cursor; coveredIndex += 1) {
      covered.add(coveredIndex);
    }
    index = cursor - 1;
  }

  const stray = lines.filter((line, index) => isTableRow(line) && !covered.has(index));

  return { tables, stray };
}

function readFindings(section) {
  const missing = emptyFindings("missing");
  if (section === null) return missing;

  const { tables, stray } = readTables(section);
  if (tables.length === 0) {
    return stray.length === 0 ? missing : invalidFindings();
  }

  const readable = [];
  for (const table of tables) {
    const scopeIndex = columnIndex(table.header, "alcance");
    const dispositionIndex = columnIndex(table.header, "disposicion");
    if (scopeIndex === -1 || dispositionIndex === -1) return invalidFindings();
    readable.push({
      table,
      scopeIndex,
      dispositionIndex,
      idIndex: columnIndex(table.header, "id"),
      roundIndex: columnIndex(table.header, "ronda"),
    });
  }
  if (stray.length > 0) return invalidFindings();

  const totalRows = readable.reduce((total, parsed) => total + parsed.table.rows.length, 0);
  if (totalRows === 0) return emptyFindings("empty");

  const blockIds = [];
  const pendingIds = [];
  const blockedFindings = [];
  const pendingReviewFindings = [];
  let position = 0;

  for (const parsed of readable) {
    for (const row of parsed.table.rows) {
      position += 1;
      if (normalizeCell(row[parsed.scopeIndex]) !== ARTIFACT_SCOPE) continue;

      const disposition = String(row[parsed.dispositionIndex] ?? "").trim();
      const id = String(row[parsed.idIndex] ?? "").trim() || `fila ${position}`;
      if (!disposition) {
        return invalidFindings(`La fila ${id} de artefactos no declara disposición.`);
      }

      const entry = {
        id,
        round: String(row[parsed.roundIndex] ?? "").trim() || null,
        position,
      };
      if (AHORA.test(disposition)) {
        blockIds.push(id);
        blockedFindings.push(entry);
      } else if (PENDING_REVIEW.test(disposition)) {
        pendingIds.push(id);
        pendingReviewFindings.push(entry);
      }
    }
  }

  if (blockIds.length > 0) {
    return {
      status: "blocked",
      blockIds,
      pendingIds,
      blockedFindings,
      pendingReviewFindings,
      problem: null,
    };
  }
  if (pendingIds.length > 0) {
    return {
      status: "pending-review",
      blockIds,
      pendingIds,
      blockedFindings,
      pendingReviewFindings,
      problem: null,
    };
  }
  return {
    status: "clear",
    blockIds,
    pendingIds,
    blockedFindings,
    pendingReviewFindings,
    problem: null,
  };
}

function invalidFindings(problem = "La tabla de Hallazgos no permite identificar alcance y disposición.") {
  return { ...emptyFindings("invalid"), problem };
}

function emptyFindings(status) {
  return {
    status,
    blockIds: [],
    pendingIds: [],
    blockedFindings: [],
    pendingReviewFindings: [],
    problem: null,
  };
}

function readReview(section) {
  const missing = { status: "missing", verdict: null };
  if (section === null) return missing;

  const { tables } = readTables(section);
  const parsedTables = new Map();

  for (const table of tables) {
    const scopeIndex = columnIndex(table.header, "alcance");
    const verdictIndex = columnIndex(table.header, "veredicto");
    if (scopeIndex !== -1 && verdictIndex !== -1) {
      parsedTables.set(table.start, { table, scopeIndex, verdictIndex });
    }
  }

  // Recorre toda la sección en orden: las tablas con cabecera reconocible se
  // leen por columna y cualquier otra fila con pinta de tabla conserva el
  // escaneo posicional histórico (`| artefactos | veredicto |`). Así una
  // revisión repartida en varias tablas, con o sin cabecera, mantiene el
  // último veredicto exacto de la sección.
  let lastVerdict = null;

  for (let index = 0; index < section.length; index += 1) {
    const parsed = parsedTables.get(index);
    if (parsed) {
      for (const row of parsed.table.rows) {
        if (normalizeCell(row[parsed.scopeIndex]) !== ARTIFACT_SCOPE) continue;
        lastVerdict = String(row[parsed.verdictIndex] ?? "").trim();
      }
      index = parsed.table.end;
      continue;
    }

    const match = /^\|\s*artefactos\s*\|\s*([^|]+?)\s*\|/i.exec(section[index].trim());
    if (match) lastVerdict = match[1].trim();
  }

  return lastVerdict === null ? missing : reviewFromVerdict(lastVerdict);
}

function reviewFromVerdict(verdict) {
  return {
    status: /^aprobado\b/i.test(verdict) ? "approved" : "changes",
    verdict: verdict || null,
  };
}

function gateState(findings, review) {
  if (findings.status === "invalid") return "invalid";
  if (findings.status === "blocked") return "blocked";
  if (findings.status === "pending-review") return "pending-review";
  if (review.status !== "approved") return "review-required";
  return "clear";
}

function columnIndex(header, column) {
  const wanted = normalizeCell(column);
  return header.findIndex((cell) => normalizeCell(cell) === wanted);
}

function normalizeCell(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isTableRow(line) {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.length > 1;
}

function isSeparatorCell(cell) {
  return SEPARATOR_CELL.test(cell.trim());
}

function splitTableRow(line) {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let current = "";

  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char === "\\" && inner[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  cells.push(current.trim());
  return cells;
}
