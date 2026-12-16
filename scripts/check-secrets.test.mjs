import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "check-secrets.mjs");
const FORBIDDEN_TERM = "termino-solo-para-el-test-de-check-secrets";
const FAKE_TOKEN = ["ghp", "a".repeat(24)].join("_");

function makeRepo() {
  const root = mkdtempSync(path.join(os.tmpdir(), "check-secrets-"));
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  mkdirSync(path.join(root, "data"), { recursive: true });
  copyFileSync(SCRIPT, path.join(root, "scripts", "check-secrets.mjs"));
  writeFileSync(
    path.join(root, "data", "forbidden.json"),
    JSON.stringify({ terms: [FORBIDDEN_TERM] }),
    "utf8",
  );
  return root;
}

function run(root, args = []) {
  return spawnSync(process.execPath, [path.join(root, "scripts", "check-secrets.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      OPENSPEC_FORBIDDEN_FILE: path.join(root, "sin-terminos-locales.json"),
    },
  });
}

function remove(root) {
  rmSync(root, { recursive: true, force: true });
}

test("check-secrets ignora worktrees y copias de revisión", () => {
  const root = makeRepo();
  try {
    mkdirSync(path.join(root, "paralelo", "cambio-1"), { recursive: true });
    mkdirSync(path.join(root, ".review", "cambio-rev1"), { recursive: true });
    const content = `texto con ${FORBIDDEN_TERM} y ${FAKE_TOKEN}\n`;
    writeFileSync(path.join(root, "paralelo", "cambio-1", "nota.md"), content, "utf8");
    writeFileSync(path.join(root, ".review", "cambio-rev1", "nota.md"), content, "utf8");

    const result = run(root);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Sin secretos ni datos privados/);
  } finally {
    remove(root);
  }
});

test("check-secrets usa git ls-files y respeta .gitignore", () => {
  const root = makeRepo();
  try {
    assert.equal(spawnSync("git", ["init", "-b", "main"], { cwd: root }).status, 0);
    writeFileSync(path.join(root, ".gitignore"), "paralelo/\n", "utf8");
    mkdirSync(path.join(root, "paralelo"), { recursive: true });
    writeFileSync(
      path.join(root, "paralelo", "ignorado.md"),
      `texto con ${FORBIDDEN_TERM}\n`,
      "utf8",
    );
    writeFileSync(path.join(root, "versionado.md"), "# limpio\n", "utf8");
    assert.equal(spawnSync("git", ["add", ".gitignore", "versionado.md"], { cwd: root }).status, 0);

    const result = run(root);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Sin secretos ni datos privados/);
  } finally {
    remove(root);
  }
});

test("check-secrets sigue detectando fuera de las exclusiones", () => {
  const root = makeRepo();
  try {
    writeFileSync(
      path.join(root, "visible.md"),
      `texto con ${FORBIDDEN_TERM}\n`,
      "utf8",
    );

    const result = run(root);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /término prohibido/);
    assert.match(result.stderr, /visible\.md:1/);
  } finally {
    remove(root);
  }
});

test("check-secrets escanea código y .env sin comillas", () => {
  const root = makeRepo();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "src", "app.ts"), `const x = "${FORBIDDEN_TERM}";\n`, "utf8");
    const ts = run(root);
    assert.equal(ts.status, 1, ts.stderr);
    assert.match(ts.stderr, /src\/app\.ts:1/);

    const envLine = ["API_SECRET", "valorSinComillas123"].join("=");
    writeFileSync(path.join(root, ".env"), `${envLine}\n`, "utf8");
    const env = run(root);
    assert.equal(env.status, 1, env.stderr);
    assert.match(env.stderr, /Secret env assignment/);
  } finally {
    remove(root);
  }
});

test("check-secrets --staged solo mira lo preparado para git", () => {
  const root = makeRepo();
  try {
    assert.equal(spawnSync("git", ["init", "-b", "main"], { cwd: root }).status, 0);
    const envLine = ["API_SECRET", "valorSinComillas123"].join("=");
    writeFileSync(path.join(root, ".env"), `${envLine}\n`, "utf8");
    const unstaged = run(root, ["--staged"]);
    assert.equal(unstaged.status, 0, unstaged.stderr);

    assert.equal(spawnSync("git", ["add", ".env"], { cwd: root }).status, 0);
    const staged = run(root, ["--staged"]);
    assert.equal(staged.status, 1, staged.stderr);
    assert.match(staged.stderr, /Secret env assignment/);
  } finally {
    remove(root);
  }
});
