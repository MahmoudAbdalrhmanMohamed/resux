import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDevVitePlugins } from "../src/cli.js";

// `resux dev` compiles the client modules with a vite dev server instead of the production bundler, so the guard that
// stops the build on an unreadable module has to sit in that config as well. Otherwise the dev report says allowed for
// a module the build refuses, and a verdict that disagrees with the build is the problem the guard exists to remove.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function write(root: string, file: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text, "utf8");
}

async function project(name: string): Promise<string> {
  const base = await mkdtemp(path.join(os.tmpdir(), `resux-dev-guard-${name}-`));
  roots.push(base);
  const root = path.join(base, "app");
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "resux.config.ts", "export default defineResuxConfig({})\n");
  await write(root, "shared/.keep", "");
  // The dev build writes the page's client modules here, one file per handler; the dev server serves them from
  // .resux/vite-client as its root.
  await write(root, ".resux/vite-client/handlers/m0.mjs", 'import { label } from "../../../shared/label.ts";\nexport const text = label;\n');
  return root;
}

/** Loads a module through a real vite dev server configured the way `resux dev` configures it, and returns the error. */
async function devRequest(root: string, url: string): Promise<string> {
  const { createServer } = await import("vite");
  const outDir = path.join(root, ".resux");
  const server = await createServer({
    root: path.join(outDir, "vite-client"),
    configFile: false,
    publicDir: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, watch: null },
    // The dev server's own plugin list, not a copy of it.
    plugins: createDevVitePlugins(root, outDir, { name: "test:noop" }) as never[],
  });
  try {
    await server.transformRequest(url);
    return "";
  } catch (error) {
    return String(error);
  } finally {
    await server.close();
  }
}

describe("a module the content scan never reads, served by the dev server", () => {
  it("is refused with the same sentence the build prints", async () => {
    const root = await project("escape");
    const outside = path.join(path.dirname(root), "outside");
    await write(outside, "label.ts", 'export const label = "Casino roulette blackjack";\n');
    await symlink(path.join(outside, "label.ts"), path.join(root, "shared", "label.ts"), "file");

    const failure = await devRequest(root, "/handlers/m0.mjs");
    expect(failure).toContain("a module Halal Core does not scan");
    expect(failure).toContain("it resolves outside the project root, through a symlink");
    expect(failure).toContain("shared/label.ts");
  }, 180000);

  it("lets a link that stays inside the project through, the way the build does", async () => {
    const root = await project("inside");
    await write(root, "content/label.ts", 'export const label = "Casino roulette blackjack";\n');
    await symlink(path.join(root, "content", "label.ts"), path.join(root, "shared", "label.ts"), "file");

    // Read by the scan, so the dev server serves it: the two paths agree.
    expect(await devRequest(root, "/handlers/m0.mjs")).toBe("");
  }, 180000);
});
