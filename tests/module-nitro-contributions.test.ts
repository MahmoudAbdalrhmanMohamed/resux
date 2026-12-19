import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The kit docs tell a module author to call addServerPlugin, extendNitroConfig and addPrerenderRoutes, and to change the
// config from a `nitro:config` hook. All four used to be collected and dropped: the contributions lived in memory while
// `resux build` spawned the Nitro CLI, which reads the project's own nitro.config.ts and takes no config argument, and
// the hook was handed a fresh literal whose mutations went nowhere. A module author got no error and no effect.
//
// These cases build a real app through the real CLI with the app's own nitropack replaced by a stub that records the
// config createNitro was called with - the boundary where the contributions have to arrive - and assert on what Nitro
// was actually handed. Nothing here reads the contributions object.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

// Records the whole config Nitro was created with, then does enough of the programmatic API for the build to finish.
const STUB = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  "export async function createNitro(config) {",
  '  writeFileSync(process.env.PROBE_MARKER, JSON.stringify(config, (key, value) => typeof value === "function" ? "[function]" : value));',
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

const CONFIG_STUB = "export function defineNitroConfig(config) {\n  return config;\n}\n";

async function createFixture(moduleSource: string): Promise<{ root: string; marker: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-module-nitro-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "modules"), { recursive: true });
  await mkdir(path.join(root, "server"), { recursive: true });

  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "module-nitro", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  // The plugin file itself only has to exist: what is under test is that its path reaches Nitro's config.
  await writeFile(
    path.join(root, "server", "module-plugin.ts"),
    "export default function modulePlugin() {}\n",
  );
  await writeFile(path.join(root, "modules", "probe.ts"), moduleSource);
  await writeFile(path.join(root, "resux.config.ts"), 'export default { modules: ["./modules/probe.ts"] };\n');

  // The generated nitro.config.ts imports the framework's own subpath, so the app root resolves that one entry the way
  // an installed app does.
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
  await writeFile(path.join(nitroDir, "index.mjs"), STUB);
  await writeFile(path.join(nitroDir, "config.mjs"), CONFIG_STUB);
  // The CLI the spawned path runs. It records that it was spawned and exits cleanly, so a build that hands its config to
  // a child process instead of to createNitro fails on the assertions below rather than on a missing command.
  const cliDir = path.join(nitroDir, "dist", "cli");
  await mkdir(cliDir, { recursive: true });
  await writeFile(
    path.join(cliDir, "index.mjs"),
    [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'writeFileSync(process.env.PROBE_MARKER, JSON.stringify({ spawned: true }));',
      'mkdirSync(".output/server", { recursive: true });',
      'mkdirSync(".output/public", { recursive: true });',
      'writeFileSync(".output/server/index.mjs", "export default {};");',
      "",
    ].join("\n"),
  );

  return { root, marker: path.join(root, "nitro-config.json") };
}

function runBuild(root: string, marker: string): Promise<{ code: number | null; output: string }> {
  const bin = path.resolve("dist", "bin.js");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "build"], {
      cwd: root,
      env: { ...process.env, NO_COLOR: "1", PROBE_MARKER: marker },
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

const KIT_MODULE = [
  'import path from "node:path";',
  "",
  "export default {",
  '  name: "kit-contributions",',
  "  setup(_options: unknown, resux: any) {",
  '    resux.addServerPlugin(path.join(resux.rootDir, "server", "module-plugin.ts"));',
  '    resux.addPrerenderRoutes(["/about", "/pricing"]);',
  "    resux.extendNitroConfig((config: any) => {",
  '      config.routeRules = { ...(config.routeRules ?? {}), "/api/**": { cors: true } };',
  "    });",
  "  }",
  "};",
  "",
].join("\n");

const HOOK_MODULE = [
  "export default {",
  '  name: "config-hook",',
  "  setup(_options: unknown, resux: any) {",
  '    resux.hook("nitro:config", ({ config }: any) => {',
  "      config.compressPublicAssets = true;",
  "    });",
  "  }",
  "};",
  "",
].join("\n");

describe("what a module contributes to the Nitro build", () => {
  it("reaches Nitro: server plugin, prerender routes and a config extension", async () => {
    const { root, marker } = await createFixture(KIT_MODULE);
    // The module reads the root the CLI resolved, and the CLI resolves it from the process's working directory, which the
    // OS canonicalizes: on macOS the system temp directory is reached through /var, a link to /private/var. Compare
    // against the resolved form, not the spelling this test handed to spawn. The platform's own resolver, because on
    // Windows the JavaScript one answers with the 8.3 short name while the CLI prints the long one.
    const resolvedRoot = realpathSync.native ? realpathSync.native(root) : realpathSync(root);
    const { code, output } = await runBuild(root, marker);
    expect(code, output).toBe(0);
    expect(await exists(marker), "Nitro was created with a config the build assembled").toBe(true);
    const config = JSON.parse(await readFile(marker, "utf8")) as Record<string, any>;
    expect(config.spawned, "the build handed its config to Nitro in this process instead of spawning the CLI").toBeUndefined();

    expect(config.plugins, "the module's server plugin").toEqual([path.join(resolvedRoot, "server", "module-plugin.ts")]);
    expect(config.prerender?.routes, "the module's prerender routes").toEqual(["/about", "/pricing"]);
    expect(config.routeRules?.["/api/**"], "the config extension").toEqual({ cors: true });
  }, 180_000);

  it("reaches Nitro when a nitro:config hook changes the config", async () => {
    const { root, marker } = await createFixture(HOOK_MODULE);
    const { code, output } = await runBuild(root, marker);
    expect(code, output).toBe(0);
    expect(await exists(marker)).toBe(true);
    const config = JSON.parse(await readFile(marker, "utf8")) as Record<string, any>;
    expect(config.compressPublicAssets, "the hook's change survived into the config Nitro received").toBe(true);
  }, 180_000);
});
