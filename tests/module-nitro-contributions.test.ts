import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The kit docs tell a module author to call addServerPlugin, extendNitroConfig and addPrerenderRoutes, and to change the
// config from a `nitro:config` hook. All four used to be collected and dropped: the contributions lived in memory while
// `resux build` spawned the Nitro CLI, which reads the project's own nitro.config.ts and takes no config argument, and
// the hook was handed a fresh literal whose mutations went nowhere. A module author got no error and no effect.
//
// These cases build a real app through the real CLI with the app's own nitropack replaced by a stub that records, at
// prepare time, the config createNitro was called with and the options it ended up with - the boundary where the
// contributions have to arrive - and assert on what Nitro was actually handed. The stub also pretends the project's own
// nitro.config.ts contributed a plugin and two prerender routes, so the merge with the project's values is exercised
// rather than skipped. Nothing here reads the contributions object.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

const PROJECT_PLUGIN = "/project/own-plugin.ts";

// Records what createNitro was called with and what the instance's options ended up as, then does enough of the
// programmatic API for the build to finish. `options` starts as what Nitro would have produced from the project's own
// nitro.config.ts: a plugin of its own, two prerender routes of its own, and a prerender field the build does not own.
const STUB = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  "let created;",
  "let instance;",
  "export async function createNitro(config) {",
  "  created = config;",
  "  instance = {",
  "    options: {",
  "      handlers: config.handlers,",
  `      plugins: [${JSON.stringify(PROJECT_PLUGIN)}],`,
  '      prerender: { crawlLinks: true, routes: ["/about", "/project-route"] },',
  "    },",
  "    close: async () => {},",
  "  };",
  "  return instance;",
  "}",
  "export async function prepare() {",
  "  writeFileSync(process.env.PROBE_MARKER, JSON.stringify({ cwd: process.cwd(), config: created, options: instance.options }, (key, value) => typeof value === \"function\" ? \"[function]\" : value));",
  "}",
  "export async function copyPublicAssets() {}",
  "export async function prerender() {}",
  "export async function build() {",
  '  mkdirSync(".output/server", { recursive: true });',
  '  mkdirSync(".output/public", { recursive: true });',
  '  writeFileSync(".output/server/index.mjs", "export default {};");',
  "}",
  "",
].join("\n");

// The CLI the spawned path runs. It records that it was spawned, and from where, so a build that hands its config to a
// child instead of to createNitro fails on the assertions rather than on a missing command.
const CLI_STUB = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'writeFileSync(process.env.PROBE_MARKER, JSON.stringify({ spawned: true, cwd: process.cwd() }));',
  'mkdirSync(".output/server", { recursive: true });',
  'mkdirSync(".output/public", { recursive: true });',
  'writeFileSync(".output/server/index.mjs", "export default {};");',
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
  await writeFile(path.join(root, "server", "module-plugin.ts"), "export default function modulePlugin() {}\n");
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
  const cliDir = path.join(nitroDir, "dist", "cli");
  await mkdir(cliDir, { recursive: true });
  await writeFile(path.join(cliDir, "index.mjs"), CLI_STUB);

  return { root, marker: path.join(root, "nitro-config.json") };
}

// This test spawns the built CLI, so it exercises dist, not src: applying a change to src and running vitest without a
// build tests the previous build and fails exactly as it did before the change - which reads as "the fix does nothing"
// when the fix is only absent from what ran. A stale dist is caught here, with the thing to do about it, rather than
// reported as a failing assertion about the build.
async function assertDistIsCurrent(): Promise<void> {
  const bin = path.resolve("dist", "bin.js");
  const built = await stat(bin).then((entry) => entry.mtimeMs, () => null);
  const sources = await newestSourceMtime(path.resolve("src"));
  if (built === null || built <= sources) {
    throw new Error(
      "run npm run build; this test exercises the built CLI. "
      + `dist/bin.js is ${built === null ? "missing" : "older than the newest file under src"}.`,
    );
  }
}

async function newestSourceMtime(directory: string): Promise<number> {
  let newest = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestSourceMtime(entryPath));
      continue;
    }
    const stats = await stat(entryPath);
    newest = Math.max(newest, stats.mtimeMs);
  }
  return newest;
}

function runBuild(
  root: string,
  marker: string,
  options: { cwd?: string; args?: string[] } = {},
): Promise<{ code: number | null; output: string }> {
  const bin = path.resolve("dist", "bin.js");
  return assertDistIsCurrent().then(() => new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "build", ...(options.args ?? [])], {
      cwd: options.cwd ?? root,
      env: { ...process.env, NO_COLOR: "1", PROBE_MARKER: marker },
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { output += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  }));
}

async function exists(target: string): Promise<boolean> {
  return access(target).then(() => true, () => false);
}

type Recorded = {
  spawned?: boolean;
  cwd: string;
  config?: Record<string, any>;
  options?: Record<string, any>;
};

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
    const { code, output } = await runBuild(root, marker);
    expect(code, output).toBe(0);
    expect(await exists(marker), "Nitro was created with a config the build assembled").toBe(true);
    const recorded = JSON.parse(await readFile(marker, "utf8")) as Recorded;
    expect(recorded.spawned, "the build handed its config to Nitro in this process instead of spawning the CLI").toBeUndefined();

    // The config comes from the options Nitro was created with, and the module builds this path from the root the CLI
    // resolved: a platform may spell that root differently than this test does (macOS resolves /var into /private/var,
    // Windows can answer with the 8.3 short name), so both sides are resolved before they are compared.
    const config = recorded.config!;
    expect(realpathSync.native(config.plugins?.[0]), "the module's server plugin").toBe(
      realpathSync.native(path.join(root, "server", "module-plugin.ts")),
    );
    expect(config.prerender?.routes, "the module's prerender routes").toEqual(["/about", "/pricing"]);
    expect(config.routeRules?.["/api/**"], "the config extension").toEqual({ cors: true });
  }, 180_000);

  it("reaches Nitro when a nitro:config hook changes the config", async () => {
    const { root, marker } = await createFixture(HOOK_MODULE);
    const { code, output } = await runBuild(root, marker);
    expect(code, output).toBe(0);
    expect(await exists(marker)).toBe(true);
    const recorded = JSON.parse(await readFile(marker, "utf8")) as Recorded;
    expect(recorded.config!.compressPublicAssets, "the hook's change survived into the config Nitro received").toBe(true);
  }, 180_000);

  it("keeps the project's own plugins and prerender routes, once each, ours first", async () => {
    const { root, marker } = await createFixture(KIT_MODULE);
    const { code, output } = await runBuild(root, marker);
    expect(code, output).toBe(0);
    const recorded = JSON.parse(await readFile(marker, "utf8")) as Recorded;
    const options = recorded.options!;
    const ourPlugin = path.join(root, "server", "module-plugin.ts");

    // Ours first, then the project's own plugin, which the stub returned as if nitro.config.ts had contributed it. The
    // ours entry is resolved before it is compared, for the same reason as above: the build reaches the app through the
    // path the OS canonicalises, and this test holds the spelling it handed over.
    expect(options.plugins.map((plugin) => (plugin === PROJECT_PLUGIN ? plugin : realpathSync.native(plugin)))).toEqual([
      realpathSync.native(ourPlugin),
      PROJECT_PLUGIN,
    ]);
    // The module also asks for /about, which the project's own config already prerenders: it appears once, first.
    expect(options.prerender.routes).toEqual(["/about", "/pricing", "/project-route"]);
    // A prerender field the build does not own survives the merge.
    expect(options.prerender.crawlLinks, "fields the build does not own are preserved").toBe(true);
  }, 180_000);

  it("runs Nitro from the app root, as the spawned build does", async () => {
    // Built from the parent directory with the app named as an argument, which is the case where the two paths used to
    // disagree: the spawned child ran in the app root, the in-process build in whatever the caller's cwd was.
    const { root, marker } = await createFixture(KIT_MODULE);
    const parent = path.dirname(root);
    const { code, output } = await runBuild(root, marker, { cwd: parent, args: [path.basename(root)] });
    expect(code, output).toBe(0);
    const recorded = JSON.parse(await readFile(marker, "utf8")) as Recorded;
    // Resolved on both sides: the build chdirs to the app root it resolved, which is the same directory as `root` even
    // where the platform spells the path differently.
    expect(realpathSync.native(recorded.cwd ?? ""), "the in-process build runs in the app root").toBe(realpathSync.native(root));

    // The control: the same app without the module takes the spawned path, and the child runs in the app root too.
    const plain = await createFixture("export default { name: \"nothing\", setup() {} };\n");
    const plainRun = await runBuild(plain.root, plain.marker, { cwd: path.dirname(plain.root), args: [path.basename(plain.root)] });
    expect(plainRun.code, plainRun.output).toBe(0);
    const plainRecorded = JSON.parse(await readFile(plain.marker, "utf8")) as Recorded;
    expect(plainRecorded.spawned, "a build with no contributions still spawns").toBe(true);
    expect(realpathSync.native(plainRecorded.cwd ?? ""), "the spawned child runs in the app root").toBe(
      realpathSync.native(plain.root),
    );
  }, 180_000);
});
