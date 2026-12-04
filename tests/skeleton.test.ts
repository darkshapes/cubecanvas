import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

// Paths resolve from this file, so the test does not depend on the runner's cwd.
const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string): string => readFileSync(projectRoot + rel, "utf8");
const runOutput = (run: { stdout?: string; stderr?: string }): string =>
  `${run.stdout ?? ""}${run.stderr ?? ""}`;

// lattice/orbit/coordinate-input live in src/interface; the rest stay at the src root.
const srcModules = ["pick", "projection", "render", "main", "debug"];
const emptyPlaceholder = "src/projection.ts";

// Matches a real member access, not the word inside a comment or a string.
const domAccess = (source: string): string[] =>
  ["document", "window", "localStorage", "ctx"].filter((name) =>
    new RegExp(String.raw`(^|[^\w.$])${name}\s*\.`).test(source),
  );

const importSources = (source: string): string[] =>
  [...source.matchAll(/(?:^|[^\w./-])import\s*(?:type\s*)?[^;]*?from\s*["']([^"']+)["']/g)].map(
    (match) => match[1] ?? "",
  );

test("every src placeholder module exists", () => {
  const present = readdirSync(projectRoot + "src")
    .filter((name) => name.endsWith(".ts"))
    .map((name) => name.slice(0, -".ts".length));
  assert.deepEqual(
    srcModules.filter((name) => !present.includes(name)),
    [],
    "missing placeholder modules",
  );
});

test("only main.ts touches the DOM", () => {
  const headless = [
    ...srcModules.filter((name) => name !== "main" && name !== "render"),
    "interface/lattice",
    "interface/orbit",
    "interface/coordinate-input",
  ];
  const offenders = headless.filter((name) => domAccess(read(`src/${name}.ts`)).length > 0);
  assert.deepEqual(offenders, [], "interface/projection/debug modules must stay headless");
});

test("no module imports main.ts", () => {
  const importers = srcModules.filter((name) =>
    importSources(read(`src/${name}.ts`)).some((spec) => spec.includes("main")),
  );
  assert.deepEqual(importers, [], "only index.html may depend on main.ts");
});

test("index.html has exactly one canvas and loads main.ts as a module", () => {
  const html = read("index.html");
  assert.equal(html.match(/<canvas\b/gi)?.length ?? 0, 1, "index.html needs exactly one <canvas>");
  assert.match(
    html,
    /<script\s+type="module"\s+src="(?:\.\/|\/)src\/main\.ts"\s*><\/script>/,
    "module script must point at src/main.ts",
  );
});

test("package.json keeps the scripts, no runtime deps, typescript dev-only", () => {
  const pkg = JSON.parse(read("package.json")) as {
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.scripts?.test, "node --test tests/");
  assert.equal(pkg.scripts?.typecheck, "tsc --noEmit");
  assert.deepEqual(pkg.dependencies ?? {}, {}, "runtime dependencies are not allowed");
  assert.ok(pkg.devDependencies?.typescript, "typescript must be a dev dependency");
});

test("main.ts is reachable as a module and fails only because there is no DOM", () => {
  const run = spawnSync(process.execPath, ["src/main.ts"], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  const message = runOutput(run);
  assert.doesNotMatch(
    message,
    /SyntaxError|ERR_MODULE_NOT_FOUND|Cannot find module|ERR_UNKNOWN_FILE_EXTENSION|Type Stripping|ERR_TYPES_NOT_SUPPORTED/,
    `module graph or type-stripping broken:\n${message}`,
  );
  assert.match(
    message,
    /(?:document|window) is not defined/,
    `headless failure was not the missing DOM:\n${message}`,
  );
});

test("tsc --noEmit exits 0 on a tree of empty placeholder modules", () => {
  // Phase 0 promises the typecheck passes before any application code exists.
  // An isolated tree proves it without depending on what later phases add.
  const dir = mkdtempSync(tmpdir() + "/cubecanvas-empty-");
  try {
    mkdirSync(dir + "/src");
    writeFileSync(dir + "/tsconfig.json", read("tsconfig.json"));
    for (const name of srcModules) writeFileSync(dir + `/src/${name}.ts`, "");
    const run = spawnSync(
      process.execPath,
      // --typeRoots keeps the isolated tree's `types: ["node"]` resolving to the
      // real @types package; a bare temp dir has no node_modules to walk up into.
      ["node_modules/typescript/bin/tsc", "--noEmit", "-p", dir, "--typeRoots", projectRoot + "node_modules/@types"],
      { cwd: projectRoot, encoding: "utf8" },
    );
    assert.equal(run.status, 0, `empty tree must typecheck:\n${runOutput(run)}`);
    assert.equal(readFileSync(dir + "/" + emptyPlaceholder, "utf8"), "", "placeholders stay empty");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tsc --noEmit exits 0 on the skeleton", () => {
  // The typecheck script itself; running `npm test` from here would nest infinitely.
  const run = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `tsc --noEmit failed:\n${runOutput(run)}`);
});
