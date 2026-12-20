import { describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function buildDeclaredUnusedFixture() {
  const root = path.join(os.tmpdir(), `resux-declared-unused-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "resux-declared-unused-fixture"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>");
  await writeFile(
    path.join(root, "node_modules", "resux-declared-unused-fixture", "package.json"),
    JSON.stringify({ name: "resux-declared-unused-fixture", version: "1.0.0", main: "index.js", type: "module" }),
  );
  await writeFile(
    path.join(root, "node_modules", "resux-declared-unused-fixture", "index.js"),
    "export const value = 1;\n",
  );
  await writeFile(
    path.join(root, "resux.config.ts"),
    "export default defineResuxConfig({\n  packages: {\n    clientOnly: ['resux-declared-unused-fixture']\n  }\n})\n",
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const result = await buildProject(root);
    const buildManifest = JSON.parse(
      await readFile(path.join(result.outDir, "manifest", "build-manifest.json"), "utf8"),
    ) as { packages?: Array<Record<string, unknown>> };
    return { buildManifest, warnings: warn.mock.calls.map((call) => String(call[0] ?? "")) };
  } finally {
    warn.mockRestore();
  }
}

async function buildDeclaredMissingFixture() {
  const root = path.join(os.tmpdir(), `resux-declared-missing-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>");
  // Declared, and nothing installs it: the build used to say its client chunk was emitted, which sent the reader
  // looking for a file that was never written.
  await writeFile(
    path.join(root, "resux.config.ts"),
    "export default defineResuxConfig({\n  packages: {\n    lazy: ['resux-declared-missing-fixture']\n  }\n})\n",
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await buildProject(root);
    return warn.mock.calls.map((call) => String(call[0] ?? "")).join("\n");
  } finally {
    warn.mockRestore();
  }
}

describe("package diagnostics: declared but unused", () => {
  it("says a declared package that is not installed emits nothing, instead of claiming a chunk", async () => {
    const warnings = await buildDeclaredMissingFixture();
    expect(warnings).toContain('package "resux-declared-missing-fixture" is declared in packages config');
    expect(warnings).toContain("is not installed, so nothing is emitted for it");
    expect(warnings).not.toContain("Its client chunk is emitted");
  }, 120000);

  it("lists a declared package that nothing uses, with its mode and a warning", async () => {
    const { buildManifest, warnings } = await buildDeclaredUnusedFixture();
    const packages = buildManifest.packages ?? [];
    const entry = packages.find((candidate) => candidate.name === "resux-declared-unused-fixture");
    expect(entry).toBeTruthy();
    expect(entry?.declaredMode).toBe("clientOnly");
    expect(Array.isArray(entry?.files) ? (entry?.files as unknown[]).length : -1).toBe(0);
    const entryWarnings = Array.isArray(entry?.warnings) ? (entry?.warnings as string[]) : [];
    expect(entryWarnings.join(" ")).toContain("declared in packages config but no app file uses it");
    expect(warnings.join("\n")).toContain('package "resux-declared-unused-fixture" is declared in packages config');
  }, 120000);
});
