import { describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// A client enhancement is copied out of the app into the build output before it is bundled, so an import of a sibling
// helper by relative path used to be resolved next to the copy, where no such file exists.
async function buildRelativeImportFixture() {
  const root = path.join(os.tmpdir(), `resux-enhancement-relative-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "enhancements"), { recursive: true });
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><div data-resux-enhancement="demo" data-resux-trigger="interaction">x</div></main></template>`,
  );
  await writeFile(
    path.join(root, "enhancements", "sibling.ts"),
    `export function greet() {\n  return "hello from sibling helper";\n}\n`,
  );
  await writeFile(
    path.join(root, "enhancements", "demo.client.ts"),
    `import { greet } from "./sibling";\n\nexport const demoEnhancement = defineClientEnhancement("demo", async (target) => {\n  target.setAttribute("data-greeting", greet());\n  return () => {};\n});\n`,
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const result = await buildProject(root);
    return { result, warnings: warn.mock.calls.map((call) => String(call[0] ?? "")) };
  } finally {
    warn.mockRestore();
  }
}

async function readClientBundle(dir: string): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true });
  const parts: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      parts.push(await readClientBundle(full));
    } else if (entry.name.endsWith(".mjs")) {
      parts.push(await readFile(full, "utf8"));
    }
  }
  return parts.join("\n");
}

describe("a client enhancement that imports a sibling helper by relative path", () => {
  it("builds, bundles the helper, and keeps the suffix warning quiet for it", async () => {
    const { result, warnings } = await buildRelativeImportFixture();
    const bundle = await readClientBundle(path.join(result.outDir, "client"));
    expect(bundle).toContain("hello from sibling helper");
    expect(warnings.join("\n")).not.toContain("sibling.ts");
  }, 120000);

// Vite canonicalizes module ids to real paths, so a build root behind a symlink (/var -> /private/var on macOS) used to
// hand the resolver an importer that no longer matched the recorded entry, and the relative import broke again.
it.skipIf(process.platform === "win32")("still resolves the helper when the app root is reached through a symlink", async () => {
  const real = path.join(os.tmpdir(), `resux-enhancement-relative-real-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const link = `${real}-link`;
  await mkdir(path.join(real, "pages"), { recursive: true });
  await mkdir(path.join(real, "enhancements"), { recursive: true });
  await writeFile(
    path.join(real, "pages", "index.vue"),
    `<template><main><div data-resux-enhancement="demo" data-resux-trigger="interaction">x</div></main></template>`,
  );
  await writeFile(
    path.join(real, "enhancements", "sibling.ts"),
    `export function greet() {\n  return "hello from sibling helper";\n}\n`,
  );
  await writeFile(
    path.join(real, "enhancements", "demo.client.ts"),
    `import { greet } from "./sibling";\n\nexport const demoEnhancement = defineClientEnhancement("demo", async (target) => {\n  target.setAttribute("data-greeting", greet());\n  return () => {};\n});\n`,
  );
  await writeFile(path.join(real, "resux.config.ts"), "export default defineResuxConfig({})\n");
  await symlink(real, link);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const result = await buildProject(link);
    const bundle = await readClientBundle(path.join(result.outDir, "client"));
    expect(bundle).toContain("hello from sibling helper");
  } finally {
    warn.mockRestore();
  }
}, 120000);
});
