import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// A project that installs the framework gets the framework's dependencies beside it, so it has its own `nitropack`. A
// build that registers module routes runs Nitro in-process, and it has to run the project's install: the app's Nitro
// config is loaded by that copy, and two installs of one package in a single build is what the cloudflare deployment
// fixture reported as
//   Cannot resolve "<framework>/node_modules/nitropack/dist/runtime//meta" from
//   "<app>/node_modules/nitropack/dist/core/index.mjs" and externals are not allowed!
//
// nitropack is ESM-only, so the entry has to come out of its exports map rather than a CommonJS resolve, and the app
// root is not always able to answer: a package that does not export "./package.json" cannot be resolved that way, and
// then the framework's own install is the only copy there is. Every case below builds through the real CLI.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

// A stand-in for the app's own Nitro. It records that it was the install this build ran, and it does enough of the
// programmatic API for the build to finish, so a green run means the build really went through it.
const STUB = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  "export async function createNitro(config) {",
  '  writeFileSync(process.env.PROBE_MARKER, JSON.stringify({ called: "createNitro" }));',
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

// The app's generated nitro.config.ts imports { defineNitroConfig } from "nitropack/config", so an app-local package
// has to export "./config" for the build to load its own config. It is here for that import and nothing else.
const CONFIG_STUB = "export function defineNitroConfig(config) {\n  return config;\n}\n";

type NitroFixture = "own" | "no-package-json-export" | "no-esm-entry" | "no-version";

interface Fixture {
  root: string;
  marker: string;
}

async function createFixture(nitro: NitroFixture): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-app-nitropack-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "modules"), { recursive: true });
  await mkdir(path.join(root, "handlers"), { recursive: true });

  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "app-nitropack", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(
    path.join(root, "handlers", "probe.ts"),
    'export default function probe() {\n  return new Response("probe");\n}\n',
  );
  await writeFile(
    path.join(root, "modules", "probe.ts"),
    [
      'import path from "node:path";',
      "",
      "export default {",
      '  name: "probe",',
      "  setup(_options: unknown, resux: any) {",
      '    resux.hook("nitro:handlers", (payload: any) => {',
      '      payload.handlers.push({ route: "/probe.txt", handler: path.join(path.dirname(resux.buildDir), "handlers", "probe.ts") });',
      "    });",
      "  }",
      "};",
      "",
    ].join("\n"),
  );
  await writeFile(path.join(root, "resux.config.ts"), 'export default { modules: ["./modules/probe.ts"] };\n');

  // The generated nitro.config.ts imports the framework's own subpath, so the app root has to be able to resolve the
  // framework the way an installed app does. This is the one entry that import needs, and nothing else of the
  // framework: linking the whole package in would put its source and node_modules inside the app this test builds.
  const frameworkDir = path.join(root, "node_modules", "resuxjs");
  await mkdir(frameworkDir, { recursive: true });
  await writeFile(
    path.join(frameworkDir, "package.json"),
    JSON.stringify({ name: "resuxjs", type: "module", exports: { "./nitro-config": "./nitro-config.mjs" } }),
  );
  await writeFile(path.join(frameworkDir, "nitro-config.mjs"), CONFIG_STUB);

  const nitroDir = path.join(root, "node_modules", "nitropack");
  await mkdir(nitroDir, { recursive: true });
  const exportsMap: Record<string, unknown> = {
    own: { ".": { import: "./index.mjs" }, "./package.json": "./package.json" },
    "no-package-json-export": { ".": { import: "./index.mjs" }, "./config": "./config.mjs" },
    "no-esm-entry": { "./package.json": "./package.json", "./config": "./config.mjs" },
    "no-version": { ".": { import: "./index.mjs" }, "./package.json": "./package.json" },
  }[nitro];
  // Same major as the framework's own Nitro wherever a version is present, because a different one is refused on purpose.
  const manifest: Record<string, unknown> = { name: "nitropack", type: "module", exports: exportsMap };
  if (nitro !== "no-version") {
    manifest.version = "2.14.0";
  }
  await writeFile(path.join(nitroDir, "package.json"), JSON.stringify(manifest));
  await writeFile(path.join(nitroDir, "index.mjs"), STUB);
  await writeFile(path.join(nitroDir, "config.mjs"), CONFIG_STUB);

  return { root, marker: path.join(root, "stub-used.json") };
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

describe("the in-process Nitro builder", () => {
  it("runs the project's own nitropack when the app root can resolve it", async () => {
    const { root, marker } = await createFixture("own");
    const { code, output } = await runBuild(root, marker);
    expect(output).toContain("Registered 1 module Nitro handler(s): /probe.txt");
    expect(code).toBe(0);
    expect(await exists(marker), "the build ran the app's own nitropack").toBe(true);
    expect(JSON.parse(await readFile(marker, "utf8"))).toEqual({ called: "createNitro" });
    expect(await exists(path.join(root, ".output", "server"))).toBe(true);
  }, 180_000);

  it("falls back to the framework's nitropack when the app root cannot resolve the package manifest", async () => {
    const { root, marker } = await createFixture("no-package-json-export");
    const { code, output } = await runBuild(root, marker);
    expect(code).toBe(0);
    expect(await exists(marker), "the app's copy was not the builder").toBe(false);
    expect(output).not.toContain("Nitro build failed");
    expect(await exists(path.join(root, ".output", "server")), "the build produced its output tree").toBe(true);
  }, 180_000);

  it("refuses a Nitro from the app root that is a different major from the framework's", async () => {
    const { root, marker } = await createFixture("own");
    const manifestPath = path.join(root, "node_modules", "nitropack", "package.json");
    const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    await writeFile(manifestPath, JSON.stringify({ ...parsed, version: "3.0.0" }));
    const { code, output } = await runBuild(root, marker);
    expect(code).not.toBe(0);
    expect(output).toContain("resolved Nitro 3.0.0");
    expect(output).toContain("but the framework runs Nitro");
    expect(await exists(marker)).toBe(false);
  }, 180_000);

  it("surfaces an app-root manifest that exports no ESM entry instead of falling back in silence", async () => {
    const { root, marker } = await createFixture("no-esm-entry");
    const { code, output } = await runBuild(root, marker);
    expect(code).not.toBe(0);
    expect(output).toContain('exports no ESM entry for "."');
    expect(await exists(marker)).toBe(false);
  }, 180_000);

  it("names an app-root manifest with no readable version and carries on", async () => {
    const { root, marker } = await createFixture("no-version");
    const { code, output } = await runBuild(root, marker);
    expect(code).toBe(0);
    expect(output).toContain("carries no readable version");
    expect(await exists(marker)).toBe(true);
  }, 180_000);
});
