import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A test that makes a platform claim and passes on the other platform for the ordinary reason is worse than no test:
// it is green in CI and says nothing. Three shapes have caused that here already, each one a test that was true on the
// machine it was written on:
//
//   1. A fixture written as a file starting with a shebang. Windows cannot execute it, so anything that spawns it gets
//      no exit status at all (tests/suite-chunk-runner.test.ts recorded "exit=null" for every chunk).
//   2. A command spawned by bare name. That is a PATH lookup, and Windows needs the .cmd spelling (the same file, and
//      the runner it tests).
//   3. A chmod used to assert a permission. Mode bits are not a permission model on Windows (tests/halal-config-fail-
//      closed.test.ts asserted a read-only app root that was not read-only).
//
// So: a test file that contains one of those shapes must also name the platform guard it relies on, "win32" or
// "process.platform", either as a guard or as the sentence saying why the shape is safe there. This is a source-text
// check like the compareCodeUnits sweep, and it has the same honest limit: it catches the shapes it knows, and a file
// that mentions the word is treated as having dealt with it.
const SHAPES = [
  {
    id: "shebang fixture",
    pattern: /["'`]#!\//,
    why: "writes a file that starts with a shebang, which Windows cannot execute",
  },
  {
    id: "bare command name",
    pattern: /\b(?:spawnSync|spawn|execFileSync|execFile|exec)\(\s*["'][^"'/][^"']*["']/,
    why: "spawns a command by bare name, which resolves through PATH and needs a different spelling on Windows",
  },
  {
    id: "chmod permission",
    pattern: /\bchmod(?:Sync)?\(/,
    why: "chmods to assert a permission, which Windows does not model with mode bits",
  },
];

// The sweep necessarily contains every shape it looks for, in the patterns above.
const SELF = path.basename(fileURLToPath(import.meta.url));

function testFiles(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) {
        continue;
      }
      testFiles(full, found);
      continue;
    }
    if (entry.name.endsWith(".test.ts") && entry.name !== SELF) {
      found.push(full);
    }
  }
  return found;
}

// The same shapes reach the same defects from `scripts/`, which is where two of them were actually reachable: the chunk
// runner spawned a bare `npx` and the suite hung on Windows with no exit status (#620), and a script chmodded a fixture
// to assert a permission. A script has no reason to write a shebang fixture of its own, so the two shapes below are the
// ones that apply there.
const SCRIPT_SHAPES = SHAPES.filter((shape) => shape.id !== "shebang fixture");

function scriptFiles(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) {
        continue;
      }
      scriptFiles(full, found);
      continue;
    }
    if (entry.name.endsWith(".mjs")) {
      found.push(full);
    }
  }
  return found;
}

const testsRoot = path.dirname(fileURLToPath(import.meta.url));

describe("tests that depend on a platform name the platform", () => {
  it("has no file with a platform-dependent shape and no platform guard", () => {
    const offenders: string[] = [];
    for (const file of testFiles(testsRoot)) {
      const source = readFileSync(file, "utf8");
      const namesPlatform = /win32|process\.platform/.test(source);
      if (namesPlatform) {
        continue;
      }
      for (const shape of SHAPES) {
        if (shape.pattern.test(source)) {
          offenders.push(`${path.relative(testsRoot, file)}: ${shape.id} (${shape.why})`);
        }
      }
    }
    expect(offenders.join("\n")).toBe("");
  });

  it("finds the test files, so an empty scan cannot pass for a clean one", () => {
    expect(testFiles(testsRoot).length).toBeGreaterThan(50);
  });
});

const scriptsRoot = path.join(path.dirname(testsRoot), "scripts");

describe("scripts that depend on a platform name the platform", () => {
  it("has no script with a platform-dependent shape and no platform guard", () => {
    const offenders: string[] = [];
    for (const file of scriptFiles(scriptsRoot)) {
      const source = readFileSync(file, "utf8");
      if (/win32|process\.platform/.test(source)) {
        continue;
      }
      for (const shape of SCRIPT_SHAPES) {
        if (shape.pattern.test(source)) {
          offenders.push(`${path.relative(scriptsRoot, file)}: ${shape.id} (${shape.why})`);
        }
      }
    }
    expect(offenders.join("\n")).toBe("");
  });

  it("finds the scripts, so an empty scan cannot pass for a clean one", () => {
    expect(scriptFiles(scriptsRoot).length).toBeGreaterThan(20);
  });
});
