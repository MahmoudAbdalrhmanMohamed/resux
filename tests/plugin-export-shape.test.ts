import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// A plugin has to be a function the runtime can call with the app. When the file exports an object instead
// (the shape people reach for first: defineResuxPlugin({ name, setup })), the app used to die at render time
// with a bare "plugin is not a function" that named no file.
async function buildPluginFixture(pluginSource: string): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-plugin-shape-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "plugins"), { recursive: true });
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><p>home</p></main></template>\n`,
  );
  await writeFile(path.join(root, "plugins", "obj.ts"), pluginSource);
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n");
  try {
    await buildProject(root);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the build accepted a plugin that is not a function");
}

describe("plugins: a non-function export fails the build with the file named", () => {
  it("names the plugin file and the function form for a plain object export", async () => {
    const message = await buildPluginFixture(`export default { name: "obj", setup() {} };\n`);
    expect(message).toContain("plugins/obj.ts");
    expect(message).toContain("defineResuxPlugin");
    expect(message).toContain("plugin is not a function");
    expect(message).toContain("(app)");
  }, 120000);

  it("names the plugin file when defineResuxPlugin is given an object", async () => {
    const message = await buildPluginFixture(`export default defineResuxPlugin({ name: "obj", setup() {} });\n`);
    expect(message).toContain("plugins/obj.ts");
    expect(message).toContain("defineResuxPlugin");
    expect(message).toContain("(app)");
  }, 120000);
});
