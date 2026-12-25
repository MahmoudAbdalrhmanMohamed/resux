import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyDeploymentPostBuild } from "../src/deploy/index.js";
import type { ResuxResolvedDeployTarget } from "../src/deploy/types.js";

// #670 taught the deploy helpers to read the configured buildDir, but every test called those helpers directly, so a
// provider that stopped passing context.outDir would still have passed: the build succeeds, the deploy then copies
// from the default .resux or finds nothing, and the failure lands on the host. These tests drive each provider's
// postBuild through the same entry point the build calls.
//
// The fixture keeps a decoy in .resux with different content, so the assertion is about which directory was read, not
// just that something arrived: a provider that ignores outDir copies the decoy and fails here.

const CUSTOM_DIR = ".build-out";
const FROM_BUILD_DIR = 'export const from = "build-out";\n';
const FROM_DECOY = 'export const from = "resux-default";\n';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function writeTree(appRoot: string, dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(appRoot, dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content, "utf8");
  }
}

async function scaffoldFramework(root: string): Promise<void> {
  const frameworkRoot = path.join(root, "node_modules", "resuxjs");
  await mkdir(path.join(frameworkRoot, "dist"), { recursive: true });
  await writeFile(
    path.join(frameworkRoot, "package.json"),
    JSON.stringify({
      name: "resuxjs",
      version: "1.0.0",
      type: "module",
      main: "./dist/index.js",
      exports: {
        ".": "./dist/index.js",
        "./node": "./dist/node.js",
        "./package.json": "./package.json",
      },
    }, null, 2),
    "utf8",
  );
  await writeFile(path.join(frameworkRoot, "dist", "index.js"), "export const runtime = true;\n", "utf8");
  await writeFile(path.join(frameworkRoot, "dist", "node.js"), "export const nodeRuntime = true;\n", "utf8");

  const sharpRoot = path.join(root, "node_modules", "sharp");
  await mkdir(sharpRoot, { recursive: true });
  await writeFile(
    path.join(sharpRoot, "package.json"),
    JSON.stringify({ name: "sharp", version: "1.0.0", type: "module", exports: "./index.js" }, null, 2),
    "utf8",
  );
  await writeFile(path.join(sharpRoot, "index.js"), "export default function sharp() {}\n", "utf8");
  // sharp's own dependencies, nested the way npm nests a dependency when versions conflict: they travel inside sharp's
  // copy, so the deploy must find them in the artifact rather than from the app root. Without them the fixture models an
  // install npm never produces - a sharp with no dependencies - and the deploy refuses it for the fixture's own reason,
  // which says nothing about the provider this file is testing.
  for (const name of ["@img/colour", "detect-libc", "semver"]) {
    const dependencyRoot = path.join(sharpRoot, "node_modules", ...name.split("/"));
    await mkdir(dependencyRoot, { recursive: true });
    await writeFile(path.join(dependencyRoot, "package.json"), JSON.stringify({ name, version: "1.0.0" }, null, 2), "utf8");
  }

  // sharp without its platform binary is not an install npm makes: `npm i sharp` pulls `@img/sharp-<platform>-<arch>` and,
  // off Windows, `@img/sharp-libvips-<platform>-<arch>` as optional dependencies for the host, and that is the pair the
  // deploy copies. They are here so the fixture models an install that works. Without them the deploy refuses the
  // fixture for the fixture's own reason - sharp carried, binary missing - which says nothing about the provider this
  // file is testing. They carry no code: the deploy copies the directories, it does not load them.
  const platform = process.platform === "win32" ? "win32" : process.platform;
  const binaryPackages = [`@img/sharp-${platform}-${process.arch}`];
  if (platform !== "win32") binaryPackages.push(`@img/sharp-libvips-${platform}-${process.arch}`);
  for (const name of binaryPackages) {
    const packageRoot = path.join(root, "node_modules", ...name.split("/"));
    await mkdir(packageRoot, { recursive: true });
    await writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ name, version: "1.0.0" }, null, 2), "utf8");
  }
}

interface Fixture {
  appRoot: string;
  outDir: string;
}

/** A project whose build wrote to CUSTOM_DIR, with a stale copy of the same files in the default .resux. */
async function fixture(prefix: string, withReport = false): Promise<Fixture> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), `resux-deploy-${prefix}-`));
  roots.push(appRoot);
  await writeFile(
    path.join(appRoot, "package.json"),
    JSON.stringify({ name: `resux-deploy-${prefix}`, private: true }, null, 2),
    "utf8",
  );

  await writeTree(appRoot, path.join(CUSTOM_DIR, "client"), { "runtime-client.mjs": FROM_BUILD_DIR });
  await writeTree(appRoot, path.join(CUSTOM_DIR, "server"), {
    "config.mjs": FROM_BUILD_DIR,
    "manifest.mjs": FROM_BUILD_DIR,
  });
  // The compiled SSR bundle. The runtime prefers it over the plain manifest, which is what carries an island's
  // renderer into a function, so a provider that stops copying it serves an island unrendered at 200.
  await writeTree(appRoot, path.join(CUSTOM_DIR, "server-bundle"), { "index.mjs": FROM_BUILD_DIR });
  if (withReport) {
    await writeTree(appRoot, CUSTOM_DIR, { "halal-report.json": JSON.stringify({ status: "pass", signature: "hmac-sha256:test" }) });
  }

  await writeTree(appRoot, path.join(".resux", "client"), { "runtime-client.mjs": FROM_DECOY });
  await writeTree(appRoot, path.join(".resux", "server"), { "config.mjs": FROM_DECOY });
  await writeTree(appRoot, path.join(".resux", "server-bundle"), { "index.mjs": FROM_DECOY });
  if (withReport) {
    await writeTree(appRoot, ".resux", { "halal-report.json": JSON.stringify({ status: "stale-decoy" }) });
  }

  await scaffoldFramework(appRoot);
  return { appRoot, outDir: path.join(appRoot, CUSTOM_DIR) };
}

async function runPostBuild(fixtureValue: Fixture, target: ResuxResolvedDeployTarget, nitroPreset: string): Promise<void> {
  await applyDeploymentPostBuild({
    appRoot: fixtureValue.appRoot,
    outDir: fixtureValue.outDir,
    env: {} as NodeJS.ProcessEnv,
    nitroPreset,
    target,
  });
}

const read = (file: string): Promise<string> => readFile(file, "utf8");

describe("each deploy provider reads the configured buildDir", () => {
  it("node copies the client assets the build wrote, not the stale .resux copy", async () => {
    const { appRoot, outDir } = await fixture("node");
    await writeTree(appRoot, path.join(".output", "server"), { "index.mjs": "export {};\n" });

    await runPostBuild({ appRoot, outDir }, "node", "node-server");

    expect(await read(path.join(appRoot, ".output", "public", "__resux", "runtime-client.mjs"))).toContain("build-out");
  }, 30000);

  it("vercel copies the client, server and report output the build wrote into every function", async () => {
    const { appRoot, outDir } = await fixture("vercel", true);
    const functionRoot = path.join(appRoot, ".vercel", "output", "functions", "[...].func");
    await mkdir(path.join(appRoot, ".vercel", "output", "static"), { recursive: true });
    await mkdir(functionRoot, { recursive: true });

    await runPostBuild({ appRoot, outDir }, "vercel", "vercel");

    expect(await read(path.join(appRoot, ".vercel", "output", "static", "__resux", "runtime-client.mjs"))).toContain("build-out");
    expect(await read(path.join(functionRoot, ".resux", "client", "runtime-client.mjs"))).toContain("build-out");
    expect(await read(path.join(functionRoot, ".resux", "server", "config.mjs"))).toContain("build-out");
    expect(await read(path.join(functionRoot, ".resux", "halal-report.json"))).toContain("hmac-sha256:test");
    expect(await read(path.join(functionRoot, ".resux", "server-bundle", "index.mjs"))).toContain("build-out");
  }, 60000);

  it("netlify copies the client and server output the build wrote into every function", async () => {
    const { appRoot, outDir } = await fixture("netlify", true);
    const functionRoot = path.join(appRoot, ".netlify", "functions-internal", "server");
    await mkdir(functionRoot, { recursive: true });
    await mkdir(path.join(appRoot, "dist"), { recursive: true });
    await mkdir(path.join(appRoot, ".output", "public"), { recursive: true });

    await runPostBuild({ appRoot, outDir }, "netlify", "netlify");

    expect(await read(path.join(appRoot, "dist", "__resux", "runtime-client.mjs"))).toContain("build-out");
    expect(await read(path.join(appRoot, ".output", "public", "__resux", "runtime-client.mjs"))).toContain("build-out");
    expect(await read(path.join(functionRoot, ".resux", "server", "config.mjs"))).toContain("build-out");
    expect(await read(path.join(functionRoot, ".resux", "halal-report.json"))).toContain("hmac-sha256:test");
    expect(await read(path.join(functionRoot, ".resux", "server-bundle", "index.mjs"))).toContain("build-out");
  }, 60000);

  it("cloudflare copies the client assets the build wrote into both of its outputs", async () => {
    const { appRoot, outDir } = await fixture("cloudflare");
    await mkdir(path.join(appRoot, ".output", "public"), { recursive: true });
    await mkdir(path.join(appRoot, "dist"), { recursive: true });

    await runPostBuild({ appRoot, outDir }, "cloudflare", "cloudflare-pages");

    expect(await read(path.join(appRoot, ".output", "public", "__resux", "runtime-client.mjs"))).toContain("build-out");
    expect(await read(path.join(appRoot, "dist", "__resux", "runtime-client.mjs"))).toContain("build-out");
  }, 30000);

  it("static copies the client assets the build wrote", async () => {
    const { appRoot, outDir } = await fixture("static");
    await mkdir(path.join(appRoot, ".output", "public"), { recursive: true });

    await runPostBuild({ appRoot, outDir }, "static", "static");

    expect(await read(path.join(appRoot, ".output", "public", "__resux", "runtime-client.mjs"))).toContain("build-out");
  }, 30000);
});
