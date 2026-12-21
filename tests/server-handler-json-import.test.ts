import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

async function project(name: string, files: Record<string, string>): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-handler-json-${name}-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "pages/index.vue", `<template><main>ok</main></template>`);
  for (const [file, source] of Object.entries(files)) {
    await write(root, file, source);
  }
  return root;
}

const handler = (spec: string) => `import data from "${spec}";\nexport default defineEventHandler(() => data);\n`;

describe("server handlers importing .json files", () => {
  it("builds when the .json is next to the handler and copies it into the build output", async () => {
    const root = await project("inside", {
      "server/api/data.json": `{"a":1}\n`,
      "server/api/data.get.ts": handler("./data.json"),
    });
    await expect(buildProject(root, path.join(root, ".resux"))).resolves.toBeDefined();
    const staged = path.join(root, ".resux", "server", "imported-data", "server", "api", "data.json");
    expect(existsSync(staged)).toBe(true);
    const generated = await readFile(path.join(root, ".resux", "server", "handlers", "h0.mjs"), "utf8");
    expect(generated).toContain('"../imported-data/server/api/data.json" with { type: "json" }');
  }, 60000);

  it("builds with the @/ alias and from a helper module", async () => {
    const root = await project("alias", {
      "utils/table.json": `{"b":2}\n`,
      "utils/table.ts": `import table from "./table.json";\nexport const value = table;\n`,
      "server/api/a.get.ts": `import { value } from "@/utils/table";\nimport again from "@/utils/table.json";\nexport default defineEventHandler(() => ({ value, again }));\n`,
    });
    await expect(buildProject(root, path.join(root, ".resux"))).resolves.toBeDefined();
  }, 60000);

  it("rejects a .json outside the folders Halal Core scans", async () => {
    const root = await project("outside", {
      "data/data.json": `{"a":1}\n`,
      "server/api/data.get.ts": handler("../../data/data.json"),
    });
    await expect(buildProject(root, path.join(root, ".resux"))).rejects.toThrow(
      /imports "\.\.\/\.\.\/data\/data\.json", a \.json file that Halal Core does not scan/,
    );
  }, 60000);

  it("rejects a .json outside the scanned folders when a helper module imports it", async () => {
    const root = await project("outside-helper", {
      "data/data.json": `{"a":1}\n`,
      "utils/load.ts": `import data from "../data/data.json";\nexport default data;\n`,
      "server/api/data.get.ts": `import data from "@/utils/load";\nexport default defineEventHandler(() => data);\n`,
    });
    await expect(buildProject(root, path.join(root, ".resux"))).rejects.toThrow(/a \.json file that Halal Core does not scan/);
  }, 60000);

  it("the Halal build guard reads the imported .json and blocks a violating one", async () => {
    const root = await project("scan", {
      "server/api/data.json": `{"promo":"join our online casino"}\n`,
      "server/api/data.get.ts": handler("./data.json"),
    });
    await expect(enforceBuildGuard(root, path.join(root, ".resux"))).rejects.toThrow();
  }, 60000);

  it("the Halal build guard passes the same project with a clean .json", async () => {
    const root = await project("scan-clean", {
      "server/api/data.json": `{"promo":"fresh bread daily"}\n`,
      "server/api/data.get.ts": handler("./data.json"),
    });
    await mkdir(path.join(root, ".resux"), { recursive: true });
    await expect(enforceBuildGuard(root, path.join(root, ".resux"))).resolves.not.toThrow();
  }, 60000);
});
