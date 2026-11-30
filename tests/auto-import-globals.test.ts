import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProject } from "../src/compiler/index.js";
import { runResuxCli } from "../src/cli.ts";

const tempRoots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createProject(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  tempRoots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "layouts"), { recursive: true });
  await mkdir(path.join(root, "server", "utils"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "layouts", "default.vue"), "<template><div><slot /></div></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "resux-auto-import-globals-test", private: true, type: "module", scripts: { prepare: "resux prepare", dev: "resux dev", build: "resux build", preview: "resux preview", start: "resux start", inspect: "resux inspect" }, dependencies: { resuxjs: "workspace:*" } })}\n`,
    "utf8",
  );
  await writeFile(
    path.join(root, "server", "utils", "catalog.ts"),
    "export const catalog = [{ id: 1, name: \"Keyboard\" }];\n",
    "utf8",
  );
  await writeFile(
    path.join(root, "server", "api", "products.get.ts"),
    "export default defineEventHandler(() => catalog);\n",
    "utf8",
  );
  return root;
}

describe("auto-import type globals", () => {
  it("emits typed declare global entries for user auto-imports", async () => {
    const root = await createProject("resux-auto-import-globals");
    const outDir = path.join(root, ".resux");

    await buildProject(root, outDir, { vite: "build", server: "modules" });

    const importsDts = await readFile(path.join(outDir, "types", "imports.d.ts"), "utf8");
    expect(importsDts).toContain("declare global {");
    expect(importsDts).toContain('const catalog: typeof import("../../server/utils/catalog.js")["catalog"];');
  }, 120000);

  it("declares the h3 server helpers in resuxjs/globals", async () => {
    const globalsSource = await readFile(path.join(process.cwd(), "src", "globals.ts"), "utf8");
    for (const name of ["getRouterParam", "getRouterParams", "getQuery", "readBody", "readRawBody", "readFormData", "getRequestHeader", "getRequestHeaders", "getMethod", "getRequestURL", "appendHeader", "setResponseStatus", "sendRedirect", "defineNitroPlugin"]) {
      expect(globalsSource).toContain(`const ${name}:`);
    }
  });

  it("prepare wires the generated types into the app env.d.ts", async () => {
    const root = await createProject("resux-auto-import-prepare");

    await runResuxCli(["prepare", root]);

    expect(process.exitCode ?? 0).toBe(0);
    const envDts = await readFile(path.join(root, "env.d.ts"), "utf8");
    expect(envDts).toContain(".resux/types/imports.d.ts");
  }, 120000);
  it("emits one global per name when two files export the same auto-import name", async () => {
    const root = await createProject("resux-auto-import-dupes");
    const outDir = path.join(root, ".resux");
    await mkdir(path.join(root, "utils"), { recursive: true });
    await writeFile(path.join(root, "utils", "catalog.ts"), "export const catalog = [];\n", "utf8");

    await buildProject(root, outDir, { vite: "build", server: "modules" });

    const importsDts = await readFile(path.join(outDir, "types", "imports.d.ts"), "utf8");
    expect(importsDts.match(/const catalog:/g)).toHaveLength(1);
  }, 120000);

  it("does not duplicate env.d.ts references when prepare runs twice", async () => {
    const root = await createProject("resux-auto-import-idempotent");

    await runResuxCli(["prepare", root]);
    await runResuxCli(["prepare", root]);

    const envDts = await readFile(path.join(root, "env.d.ts"), "utf8");
    expect(envDts.match(/imports\.d\.ts/g)).toHaveLength(1);
    expect(envDts.match(/resuxjs\/globals/g)).toHaveLength(1);
  }, 120000);
});
