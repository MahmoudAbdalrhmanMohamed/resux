import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyDeploymentPostBuild } from "../src/deploy/index.js";
import type { ResuxResolvedDeployTarget } from "../src/deploy/types.js";

// Vercel's edge never negotiates the `.br` files the build already wrote: it re-compresses the original at its own
// quality. Measured on a deployment, the 186,792-byte client runtime is served as 60,619 bytes while the build's own
// copy is 50,584, so every app on the target pays about 10 kB on that chunk. postBuild now emits routes that hand a
// brotli-capable client the file the build made.
//
// These cases drive the real postBuild through the entry point the build calls, so removing the routes fails here.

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


interface BuildOutputRoute {
  src?: string;
  dest?: string;
  has?: { type?: string; key?: string; value?: string }[];
  headers?: Record<string, string>;
  handle?: string;
}

async function vercelFixture(prefix: string): Promise<Fixture> {
  const fixtureValue = await fixture(prefix, true);
  const functionRoot = path.join(fixtureValue.appRoot, ".vercel", "output", "functions", "[...].func");
  await mkdir(path.join(fixtureValue.appRoot, ".vercel", "output", "static"), { recursive: true });
  await mkdir(functionRoot, { recursive: true });
  return fixtureValue;
}

async function readRoutes(appRoot: string): Promise<BuildOutputRoute[]> {
  const config = JSON.parse(await read(path.join(appRoot, ".vercel", "output", "config.json"))) as {
    routes?: BuildOutputRoute[];
  };
  return config.routes ?? [];
}

const brotliRoutesOf = (routes: BuildOutputRoute[]): BuildOutputRoute[] =>
  routes.filter((route) => route.dest === "/$1.br");

describe("vercel brotli routes", () => {
  it("answers a br client with the build's own copy, and only for files that have one", async () => {
    const { appRoot, outDir } = await vercelFixture("vercel-brotli");
    const staticDir = path.join(appRoot, ".vercel", "output", "static");
    await writeTree(appRoot, path.join(".vercel", "output", "static"), {
      "assets/app.js": "console.log('app');\n",
      "assets/app.js.br": "br-bytes-app",
      "assets/app.css": "body{color:red}\n",
      "assets/app.css.br": "br-bytes-css",
      // A .br with no original: a route for it would hand a 404 to every br client.
      "assets/orphan.js.br": "br-bytes-orphan",
    });

    await runPostBuild({ appRoot, outDir }, "vercel", "vercel");

    const routes = await readRoutes(appRoot);
    const brotli = brotliRoutesOf(routes);
    expect(brotli.length, `expected brotli routes, got ${JSON.stringify(routes)}`).toBeGreaterThan(0);

    const javascript = brotli.find((route) => route.headers?.["Content-Type"]?.startsWith("application/javascript"));
    expect(javascript, "a br route for the javascript asset").toBeDefined();
    expect(javascript!.src).toBeDefined();
    const pattern = new RegExp(javascript!.src!.replace(/^\^|\$$/g, ""));
    expect(pattern.test("/assets/app.js"), "the javascript route matches the file it compresses").toBe(true);
    expect(pattern.test("/assets/orphan.js"), "the javascript route does not match a file with no copy").toBe(false);
    expect(javascript!.has).toEqual([{ type: "header", key: "accept-encoding", value: ".*\\bbr\\b.*" }]);
    expect(javascript!.headers).toMatchObject({
      "Content-Encoding": "br",
      Vary: "Accept-Encoding",
    });

    const css = brotli.find((route) => route.headers?.["Content-Type"]?.startsWith("text/css"));
    expect(css, "a br route for the stylesheet").toBeDefined();

    // A route after the filesystem handle never matches a file that exists, so order is part of the fix.
    const filesystemIndex = routes.findIndex((route) => route.handle === "filesystem");
    const firstBrotliIndex = routes.indexOf(brotli[0]!);
    expect(firstBrotliIndex, "the brotli routes come before the filesystem handle").toBeLessThan(filesystemIndex);

    // No gzip: the build's .gz is 58,622 against Vercel's 59,253, which does not pay for the routes.
    expect(routes.some((route) => route.dest === "/$1.gz")).toBe(false);
    void staticDir;
  }, 60000);

  it("keeps every src inside the 4,096-character cap without dropping a file", async () => {
    const { appRoot, outDir } = await vercelFixture("vercel-brotli-src-cap");
    // Long names, enough of them that one route per file would blow the src budget: one route per file is what the
    // platform's 4,096-character src cap rules out, so the routes carry alternations of several paths.
    const files: Record<string, string> = {};
    for (let index = 0; index < 200; index += 1) {
      const name = `assets/a-fairly-long-asset-name-to-fill-the-src-budget-${String(index).padStart(4, "0")}.js`;
      files[name] = "console.log(1);\n";
      files[`${name}.br`] = "br";
    }
    await writeTree(appRoot, path.join(".vercel", "output", "static"), files);

    await runPostBuild({ appRoot, outDir }, "vercel", "vercel");

    const routes = await readRoutes(appRoot);
    for (const route of routes) {
      if (typeof route.src === "string") {
        expect(route.src.length, `a src longer than the 4,096 cap: ${route.src.slice(0, 60)}...`).toBeLessThanOrEqual(4096);
      }
    }
    const brotli = brotliRoutesOf(routes);
    expect(brotli.length, "the list is split across routes rather than crammed into one").toBeGreaterThan(1);
    const patterns = brotli.map((route) => new RegExp(route.src!.replace(/^\^|\$$/g, "")));
    const unmatched = Object.keys(files)
      .filter((name) => name.endsWith(".br"))
      .map((name) => name.slice(0, -3))
      .filter((original) => !patterns.some((pattern) => pattern.test(`/${original}`)));
    expect(unmatched, "files with a copy but no route").toEqual([]);
  }, 120000);

  it("stops adding brotli routes at the deployment's route cap", async () => {
    const { appRoot, outDir } = await vercelFixture("vercel-brotli-route-cap");
    const files: Record<string, string> = {};
    for (let index = 0; index < 40; index += 1) {
      files[`assets/app-${index}.js`] = "console.log(1);\n";
      files[`assets/app-${index}.js.br`] = "br";
    }
    await writeTree(appRoot, path.join(".vercel", "output", "static"), files);
    // A table already near the platform's 1,024-route ceiling: room is what is left after the filesystem handle and the
    // catch-all this module adds, and the brotli routes must fit in it rather than push the deployment over.
    await writeTree(appRoot, path.join(".vercel", "output"), {
      "config.json": JSON.stringify({
        version: 3,
        routes: Array.from({ length: 1020 }, (_, index) => ({ src: `/preexisting-${index}`, dest: "/index.html" })),
      }),
    });

    await runPostBuild({ appRoot, outDir }, "vercel", "vercel");

    const routes = await readRoutes(appRoot);
    expect(brotliRoutesOf(routes).length, "the room left by the cap is still used").toBeGreaterThan(0);
    expect(routes.length, "the deployment route cap").toBeLessThanOrEqual(1024);
    expect(routes.filter((route) => route.handle === "filesystem").length, "the filesystem handle is still emitted").toBe(1);
  }, 120000);
});
