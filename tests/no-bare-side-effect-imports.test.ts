import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// package.json says "sideEffects": false, so the bundler is free to delete `import "./x.js"`: a bare import with no
// binding is a claim that its effect survives, and for the published build it did not (the icon sources were never
// registered). An effect has to be an exported function that an entry calls, because a call cannot be dropped.
// Not counted, because they are text and not imports of this package: `import "./<runtime client>"` written into the
// app's generated client entry (built by the app's own bundler), and `import "resuxjs/globals"` written into the
// scaffold's env.d.ts (types only). They sit inside string literals, so the line check below does not see them.
// A real exception would be added to ALLOWED by file and line text, with its reason.
const ALLOWED = new Set<string>([]);

// The statement, not the line. Anchoring this at the end of the line let a trailing comment take the whole import out
// of the sweep, and a trailing comment is exactly how a registration import gets explained:
// `import "./node-sources.js"; // registers the loaders` passed. Whatever follows the closing quote is ignored, so the
// import is caught however the statement is finished. The leading `import` and the quote that follows it are what
// separate a bare import from `import { a } from`, `import type` and `await import(...)`.
const BARE_SIDE_EFFECT_IMPORT = /^\s*import\s+["'][^"']+["']\s*;?/;

function bareSideEffectImports(source: string): Array<{ line: number; text: string }> {
  return source.split("\n").flatMap((line, index) => {
    if (!BARE_SIDE_EFFECT_IMPORT.test(line)) return [];
    return [{ line: index + 1, text: line.trim() }];
  });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|mts)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [full] : [];
  });
}

describe("the bare-import check itself", () => {
  it("catches a bare import however the statement is finished", () => {
    const shapes = [
      'import "./constants.js"',
      "import './constants.js';",
      'import "./constants.js"; // registers the loaders',
    ];
    for (const shape of shapes) {
      expect(bareSideEffectImports(shape), shape).toHaveLength(1);
    }
  });

  it("leaves imports that bind something, dynamic imports and comments alone", () => {
    const shapes = [
      'import { a } from "./x.js";',
      'import type { A } from "./x.js";',
      'const mod = await import("./x.js");',
      '// import "./x.js";',
    ];
    for (const shape of shapes) {
      expect(bareSideEffectImports(shape), shape).toHaveLength(0);
    }
  });
});

describe("bare side-effect imports in src", () => {
  it("has none outside the allowlist", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles("src")) {
      const relative = file.split(path.sep).join("/");
      for (const found of bareSideEffectImports(readFileSync(file, "utf8"))) {
        if (ALLOWED.has(`${relative}: ${found.text}`)) continue;
        offenders.push(`${relative}:${found.line}: ${found.text}`);
      }
    }
    expect(
      offenders,
      'A bare import is dropped by the bundler under "sideEffects": false. Export a function from that module and call it from the entry instead.',
    ).toEqual([]);
  });
});
