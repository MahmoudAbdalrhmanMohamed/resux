import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

async function projectWith(handler: string, name: string): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-handler-unsupported-${name}-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "pages/index.vue", `<template><main>ok</main></template>`);
  await write(root, "server/api/data.json", `{"a":1}\n`);
  await write(root, "server/api/data.get.ts", handler);
  return root;
}

describe("server handler imports of unsupported project files", () => {
  it("fails with a clear message naming the file and its type for a .json import", async () => {
    const root = await projectWith(
      `import data from "./data.json";\nexport default defineEventHandler(() => data);\n`,
      "json",
    );
    await expect(buildProject(root, path.join(root, ".resux"))).rejects.toThrow(
      /server\/api\/data\.get\.ts imports "\.\/data\.json", a \.json file.*\.ts, \.tsx, \.js or \.jsx/s,
    );
  }, 60000);

  it("still builds when the handler imports a .ts module", async () => {
    const root = await projectWith(
      `import { v } from "../../lib/value";\nexport default defineEventHandler(() => ({ v }));\n`,
      "ts",
    );
    await write(root, "lib/value.ts", `export const v = 1;\n`);
    await expect(buildProject(root, path.join(root, ".resux"))).resolves.toBeDefined();
  }, 60000);
});
