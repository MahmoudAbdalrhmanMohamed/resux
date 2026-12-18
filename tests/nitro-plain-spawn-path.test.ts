import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// #822 made the build run Nitro in its own process whenever a module contributes something, and keep the CLI spawn when
// nothing does. Its commit message promises that "a build with no contributions still spawns exactly as before", and the
// probe that came with it only covers the in-process path: every case it added has a contributing module, and each one
// asserts the spawn did not happen. Nothing asserted that it still does.
//
// That gap has a named cost, in that same commit message: the in-process path runs without Nitro's separate heap, so a
// build that quietly moved onto it could start dying on memory in a big app with every check green.
//
// So this builds an app whose config contributes nothing and asserts on the process boundary rather than on a flag: the
// resolved Nitro CLI records that it was spawned, with the argv and the working directory the build gave it, and the
// createNitro probe records nothing at all. Replacing the spawn with the in-process route fails both halves.
//
// Two shapes, because "nothing to hand Nitro" has two: a config with no modules, and a config with a module that
// registers and contributes nothing - no handler, no server plugin, no prerender route, no config extension, no
// nitro:config hook. The second is the one a real app is likelier to hit, since most apps configure a module.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

// Records the config Nitro was created with. Written only if the build takes the in-process route.
const CREATE_STUB = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  "export async function createNitro(config) {",
  '  writeFileSync(process.env.PROBE_CREATE_MARKER, JSON.stringify(config, (key, value) => typeof value === "function" ? "[function]" : value));',
  "  return { options: { handlers: config.handlers }, close: async () => {} };",
  "}",
  "export async function prepare() {}",
  "export async function copyPublicAssets() {}",
  "export async function prerender() {}",
  "export async function build() {",
  '  mkdirSync(".output/server", { recursive: true });',
  '  mkdirSync(".output/public", { recursive: true });',
  '  writeFileSync(".output/server/index.mjs", "export default {};");',
  "}",
  "",
].join("\n");

// The CLI the spawned path runs. Records the argv and the working directory it was started with, then produces the
// artifact the rest of the build expects, so a build that spawns it finishes exactly as one that does not.
const CLI_STUB = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  "writeFileSync(process.env.PROBE_CLI_MARKER, JSON.stringify({",
  "  spawned: true,",
  "  argv: process.argv.slice(2),",
  "  cwd: process.cwd(),",
  "}));",
  'mkdirSync(".output/server", { recursive: true });',
  'mkdirSync(".output/public", { recursive: true });',
  'writeFileSync(".output/server/index.mjs", "export default {};");',
  "",
].join("\n");

const CONFIG_STUB = "export function defineNitroConfig(config) {\n  return config;\n}\n";

async function createFixture(moduleSource?: string): Promise<{ root: string; createMarker: string; cliMarker: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-plain-spawn-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });

  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "plain-spawn", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  // Either no modules at all, or one that registers and contributes nothing. Both leave the build with nothing to hand
  // Nitro, so neither can justify running it in this process.
  if (moduleSource) {
    await mkdir(path.join(root, "modules"), { recursive: true });
    await writeFile(path.join(root, "modules", "idle.ts"), moduleSource);
    await writeFile(path.join(root, "resux.config.ts"), 'export default { modules: ["./modules/idle.ts"] };\n');
  } else {
    await writeFile(path.join(root, "resux.config.ts"), "export default { modules: [] };\n");
  }

  const frameworkDir = path.join(root, "node_modules", "resuxjs");
  await mkdir(frameworkDir, { recursive: true });
  await writeFile(
    path.join(frameworkDir, "package.json"),
    JSON.stringify({ name: "resuxjs", type: "module", exports: { "./nitro-config": "./nitro-config.mjs" } }),
  );
  await writeFile(path.join(frameworkDir, "nitro-config.mjs"), CONFIG_STUB);

  const nitroDir = path.join(root, "node_modules", "nitropack");
  await mkdir(nitroDir, { recursive: true });
  await writeFile(
    path.join(nitroDir, "package.json"),
    JSON.stringify({
      name: "nitropack",
      version: "2.14.0",
      type: "module",
      exports: { ".": { import: "./index.mjs" }, "./package.json": "./package.json", "./config": "./config.mjs" },
    }),
  );
  await writeFile(path.join(nitroDir, "index.mjs"), CREATE_STUB);
  await writeFile(path.join(nitroDir, "config.mjs"), CONFIG_STUB);

  const cliDir = path.join(nitroDir, "dist", "cli");
  await mkdir(cliDir, { recursive: true });
  await writeFile(path.join(cliDir, "index.mjs"), CLI_STUB);

  return {
    root,
    createMarker: path.join(root, "nitro-create.json"),
    cliMarker: path.join(root, "nitro-cli.json"),
  };
}

function runBuild(root: string, createMarker: string, cliMarker: string): Promise<{ code: number | null; output: string }> {
  const bin = path.resolve("dist", "bin.js");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "build"], {
      cwd: root,
      env: { ...process.env, NO_COLOR: "1", PROBE_CREATE_MARKER: createMarker, PROBE_CLI_MARKER: cliMarker },
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { output += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

async function exists(target: string): Promise<boolean> {
  return access(target).then(() => true, () => false);
}

async function expectSpawned(moduleSource?: string): Promise<void> {
  const { root, createMarker, cliMarker } = await createFixture(moduleSource);
  const { code, output } = await runBuild(root, createMarker, cliMarker);
  expect(code, output).toBe(0);

  expect(
    await exists(cliMarker),
    "the build did not spawn the Nitro CLI: a build with nothing to hand Nitro has to keep the spawn, because the "
      + "in-process route runs without Nitro's separate heap",
  ).toBe(true);

  const spawned = JSON.parse(await readFile(cliMarker, "utf8")) as { spawned?: boolean; argv?: string[]; cwd?: string };
  expect(spawned.spawned, "the marker was written by something other than the CLI stub").toBe(true);
  expect(spawned.argv, "the CLI was started with the build command it has always been given").toEqual(["build"]);
  expect(await realpath(spawned.cwd ?? ""), "the CLI ran in the app root").toBe(await realpath(root));

  expect(
    await exists(createMarker),
    "the build created Nitro in this process for a config that contributes nothing, so it lost the separate heap "
      + "the spawn gives a build",
  ).toBe(false);

  expect(await exists(path.join(root, ".output", "server", "index.mjs")), "the spawned build produced its artifact").toBe(true);
}

// A module that registers and contributes nothing: no handler, no server plugin, no prerender route, no config
// extension, no nitro:config hook. The build has nothing to hand Nitro, so it has to spawn exactly as a build with no
// modules at all does - and this is the case a real app is likelier to hit, because most apps do configure a module.
const IDLE_MODULE = [
  "export default {",
  '  name: "idle",',
  "  setup() {",
  "    // Nothing to contribute.",
  "  }",
  "};",
  "",
].join("\n");

describe("a build whose config contributes nothing", () => {
  it("spawns the Nitro CLI, in the app root, and does not run Nitro in this process", async () => {
    await expectSpawned();
  }, 180_000);

  it("spawns it too when a configured module contributes nothing", async () => {
    await expectSpawned(IDLE_MODULE);
  }, 180_000);
});
