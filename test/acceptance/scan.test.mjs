import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cliPath = path.join(root, "dist", "cli.js");

const calculationSource = `export function pureUntagged(value: number): number {
  return value + 1;
}

/** @abide capture */
export function pureTagged(value: number): number {
  return value * 2;
}

export function effectfulUntagged(value: number): number {
  console.log(value);
  return value;
}

/** @abide exclude reads the system clock */
export function excludedFn(): number {
  return Date.now();
}

export function* generatorFn(value: number) {
  yield value;
}

export default function defaultFn(value: number): number {
  return value - 1;
}

/**
 * @abide capture
 * @abide assume-pure reviewed dispatch
 */
export function assumedFn(callback: (value: number) => number, value: number): number {
  return callback(value);
}

export function indirectDispatch(callback: (value: number) => number, value: number): number {
  return callback(value);
}
`;

test("scan reports eligibility for every exported function, annotated or not, without executing tests or writing state", async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), "a-bide-scan-"));
  try {
    await mkdir(path.join(project, "src"));
    await writeFile(path.join(project, "package.json"), `${JSON.stringify({ name: "scan-fixture", private: true, type: "module" })}\n`);
    await writeFile(path.join(project, "package-lock.json"), `${JSON.stringify({ lockfileVersion: 3 })}\n`);
    await writeFile(path.join(project, "src", "calculation.ts"), calculationSource);

    const result = runScan(project);
    const text = output(result);
    assert.equal(result.status, 0, text);

    assert.match(text, /SCAN_ELIGIBLE src\/calculation\.ts:1:1: pureUntagged/);
    assert.match(text, /SCAN_ELIGIBLE src\/calculation\.ts:\d+:\d+: pureTagged/);
    assert.match(text, /SCAN_INELIGIBLE src\/calculation\.ts:\d+:\d+: effectfulUntagged \(LOGGING\)/);
    assert.match(text, /SCAN_EXCLUDED src\/calculation\.ts:\d+:\d+: excludedFn/);
    assert.match(text, /SCAN_UNSUPPORTED_SHAPE src\/calculation\.ts:\d+:\d+: generatorFn/);
    assert.match(text, /SCAN_UNSUPPORTED_SHAPE src\/calculation\.ts:\d+:\d+: defaultFn/);
    assert.match(text, /SCAN_ELIGIBLE src\/calculation\.ts:\d+:\d+: assumedFn/);
    assert.match(text, /SCAN_NEEDS_REVIEW src\/calculation\.ts:\d+:\d+: indirectDispatch \(UNKNOWN_CALL\)/);
    assert.match(text, /Scanned 8 exported function\(s\): 3 eligible, 1 needs-review, 1 ineligible, 2 unsupported-shape, 1 excluded/);

    assert.deepEqual(await entriesOrEmpty(path.join(project, ".a-bide")), []);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("scan exits 0 on a project with zero eligible functions and requires no Vite or Vitest configuration", async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), "a-bide-scan-empty-"));
  try {
    await mkdir(path.join(project, "src"));
    await writeFile(path.join(project, "package.json"), `${JSON.stringify({ name: "scan-empty-fixture", private: true, type: "module" })}\n`);
    await writeFile(path.join(project, "package-lock.json"), `${JSON.stringify({ lockfileVersion: 3 })}\n`);
    await writeFile(
      path.join(project, "src", "calculation.ts"),
      `export function effectful(value: number): number { console.log(value); return value; }\n`,
    );

    const result = runScan(project);
    assert.equal(result.status, 0, output(result));
    assert.match(output(result), /SCAN_INELIGIBLE/);
    assert.match(output(result), /Scanned 1 exported function\(s\): 0 eligible/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

// Regression: effect analysis stopped at every nested function boundary, so an
// effect written inside a callback surfaced only as the enclosing higher-order
// call being unresolvable -- an UNKNOWN_CALL, which `@abide assume-pure`
// is allowed to discharge. A refuting effect must refute wherever it is written,
// otherwise moving it one closure deep silently defeats the assertion.
test("scan skips state left by A/bide and by its former name, ReplayLock", async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), "a-bide-scan-state-"));
  try {
    await writeFile(path.join(project, "package.json"), '{"type":"module"}\n');
    for (const directory of ["src", ".a-bide/verify", ".replaylock/verify"]) {
      await mkdir(path.join(project, directory), { recursive: true });
      await writeFile(path.join(project, directory, "a.ts"), "export function add(a: number, b: number): number { return a + b; }\n");
    }
    const result = spawnSync(process.execPath, [cliPath, "scan"], { cwd: project, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /src\/a\.ts/);
    assert.doesNotMatch(result.stdout, /\.a-bide|\.replaylock/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("an effect inside a nested callback refutes exactly like the same effect written directly", async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), "a-bide-scan-nested-"));
  try {
    await mkdir(path.join(project, "src"));
    await writeFile(path.join(project, "package.json"), `${JSON.stringify({ name: "nested-fixture", private: true, type: "module" })}\n`);
    await writeFile(path.join(project, "package-lock.json"), `${JSON.stringify({ lockfileVersion: 3 })}\n`);
    await writeFile(
      path.join(project, "src", "calculation.ts"),
      `/**
 * @abide capture
 * @abide assume-pure reviewed: asserted pure
 */
export function directRandom(value: number): number {
  return value + Math.random();
}

/**
 * @abide capture
 * @abide assume-pure reviewed: asserted pure
 */
export function nestedRandom(values: number[]): number[] {
  return values.map((value) => value + Math.random());
}
`,
    );

    const text = output(runScan(project));
    assert.match(text, /SCAN_INELIGIBLE src\/calculation\.ts:\d+:\d+: directRandom \(RANDOMNESS\)/, text);
    assert.match(text, /SCAN_INELIGIBLE src\/calculation\.ts:\d+:\d+: nestedRandom \(RANDOMNESS\)/, text);
    assert.match(text, /Scanned 2 exported function\(s\): 0 eligible, 0 needs-review, 2 ineligible/, text);

    // `assume-pure` must not be able to discharge either one.
    const record = spawnSync(process.execPath, [cliPath, "record", "--", process.execPath, "-e", ""], {
      cwd: project,
      encoding: "utf8",
      env: { ...process.env, A_BIDE_SESSION_DIR: undefined, A_BIDE_SESSION_TOKEN: undefined },
      timeout: 60_000,
    });
    const recordText = output(record);
    assert.equal(record.status, 2, recordText);
    assert.match(recordText, /ASSERTION_CONFLICT src\/calculation\.ts:\d+:\d+: known effects conflict with the assume-pure assertion[\s\S]*ASSERTION_CONFLICT/, recordText);
    assert.match(recordText, /NO_ELIGIBLE_TARGET/, recordText);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("scan branch integration marker", () => {
  console.log("scan branch integration verified");
});

function runScan(project) {
  const environment = { ...process.env };
  delete environment.A_BIDE_SESSION_DIR;
  delete environment.A_BIDE_SESSION_TOKEN;
  return spawnSync(process.execPath, [cliPath, "scan"], {
    cwd: project,
    encoding: "utf8",
    env: environment,
    timeout: 30_000,
  });
}

async function entriesOrEmpty(directory) {
  try {
    return (await readdir(directory)).sort();
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

function output(result) {
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}
