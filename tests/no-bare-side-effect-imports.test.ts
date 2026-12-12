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

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|mts)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [full] : [];
  });
}

describe("bare side-effect imports in src", () => {
  it("has none outside the allowlist", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles("src")) {
      const relative = file.split(path.sep).join("/");
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (/^import\s+["'][^"']+["'];?\s*$/.test(line) && !ALLOWED.has(`${relative}: ${line.trim()}`)) {
          offenders.push(`${relative}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(
      offenders,
      'A bare import is dropped by the bundler under "sideEffects": false. Export a function from that module and call it from the entry instead.',
    ).toEqual([]);
  });
});
