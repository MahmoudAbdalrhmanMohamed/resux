import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

// These keys were declared on ResuxPackagesConfig and documented, but nothing in the framework ever read them, so
// setting one did nothing at all. They are removed; this test keeps them from coming back without an implementation.
const REMOVED_KEYS = [
  "external",
  "noExternal",
  "transpile",
  "optimizeDeps",
  "aliases",
  "guards",
  "diagnostics",
];

const HONOURED_KEYS = ["lazy", "clientOnly", "serverOnly", "mode", "css"];

async function typecheckPackagesConfig(source: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-packages-type-"));
  try {
    const probe = path.join(root, "probe.ts");
    const runtimeEntry = path.resolve("src/runtime/index.ts");
    await writeFile(
      probe,
      `import type { ResuxPackagesConfig } from ${JSON.stringify(runtimeEntry)};\n${source}\n`,
      "utf8",
    );
    const program = ts.createProgram([probe], {
      noEmit: true,
      strict: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
    });
    return ts.getPreEmitDiagnostics(program)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " "))
      .join("\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("rejects every packages config key the framework never read", async () => {
  // One literal per key, because TypeScript reports only the first excess property of a single object literal.
  const statements = REMOVED_KEYS
    .map((key, index) => `export const config${index}: ResuxPackagesConfig = { ${key}: [] };`)
    .join("\n");
  const diagnostics = await typecheckPackagesConfig(statements);
  for (const key of REMOVED_KEYS) {
    expect(diagnostics, key).toContain(`'${key}' does not exist in type 'ResuxPackagesConfig'`);
  }
});

it("still accepts the five keys the framework honours", async () => {
  const diagnostics = await typecheckPackagesConfig(
    `export const config: ResuxPackagesConfig = {
      lazy: true,
      clientOnly: ["chart.js"],
      serverOnly: ["pg"],
      mode: { swiper: "progressive" },
      css: { swiper: ["swiper/css"] },
    };`,
  );
  for (const key of HONOURED_KEYS) {
    expect(diagnostics, key).not.toContain(`'${key}'`);
  }
});
