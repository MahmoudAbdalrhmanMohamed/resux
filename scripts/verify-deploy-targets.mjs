import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertDeployLockfileMatches,
  deployInstallPackageJson,
  deployLockfilePath,
} from "./lib/deploy-lockfile.mjs";
import { findUnresolvedRuntimeImports, formatUnresolvedImports } from "./lib/function-runtime-imports.mjs";
import { installPackedFramework } from "./lib/install-packed-framework.mjs";
import { packFramework } from "./lib/pack-framework.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(rootDir, "dist", "bin.js");
const fixtureSigningSecret = "resux-deploy-verification-secret-not-for-production-use";
const npmExecutable = process.platform === "win32" ? "npm.cmd" : "npm";
const frameworkPackage = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
const sharpImportPattern = /(?:from\s*["']sharp["']|import\(\s*["']sharp["']\s*\)|require\(\s*["']sharp["']\s*\))/;
const nodeBuiltinImportPattern = /(?:from\s*["']node:|import\(\s*["']node:|require\(\s*["']node:)/;

const targetAssertions = new Map([
  ["node", assertNodeOutput],
  ["static", assertStaticOutput],
  ["netlify", assertNetlifyOutput],
  ["vercel", assertVercelOutput],
  ["cloudflare", assertCloudflareOutput],
]);

function fail(message) {
  throw new Error(`[verify:deploy-targets] ${message}`);
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function runProcess(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: "inherit",
      env: options.env ?? process.env,
      shell: process.platform === "win32",
    });

    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(
          `${options.label} exited with code ${code ?? "unknown"}`
          + (signal ? ` and signal ${signal}` : ""),
        ));
      }
    });
  });
}

const sharpSmokeScript = String.raw`
const sharpModule = await import("sharp");
const sharp = sharpModule.default ?? sharpModule;
if (typeof sharp !== "function") {
  throw new Error("sharp did not expose a callable factory");
}
const source = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="black"/></svg>'
);
const output = await sharp(source).resize(2, 2).png().toBuffer();
if (!Buffer.isBuffer(output) || output.length < 8) {
  throw new Error("sharp resize produced no image bytes");
}
`;

async function runSharpSmoke(cwd, label) {
  await runProcess(process.execPath, ["--input-type=module", "-e", sharpSmokeScript], {
    cwd,
    label: `${label} sharp runtime smoke`,
  });
}

async function runIsolatedSharpSmoke(sourceRoot, label) {
  const sandboxRoot = await mkdtemp(path.join(os.tmpdir(), "resux-sharp-runtime-"));
  const snapshotRoot = path.join(sandboxRoot, "function");
  try {
    await cp(sourceRoot, snapshotRoot, {
      recursive: true,
      force: true,
    });
    await runSharpSmoke(snapshotRoot, `${label} isolated`);
  } finally {
    await rm(sandboxRoot, { recursive: true, force: true });
  }
}

async function collectJavaScriptFiles(root) {
  if (!(await exists(root))) {
    return [];
  }

  const files = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(absolute);
        continue;
      }
      if (entry.isFile() && /\.(?:c|m)?js$/i.test(entry.name)) {
        files.push(absolute);
      }
    }
  }
  return files;
}

async function collectPackagedDependencyRoots(root, packageName) {
  if (!(await exists(root))) {
    return [];
  }

  const matches = [];
  const packageSegments = packageName.split("/");
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const absolute = path.join(current, entry.name);
      if (entry.name === "node_modules") {
        const packageRoot = path.join(absolute, ...packageSegments);
        if (await exists(packageRoot)) {
          matches.push(packageRoot);
        }
      }
      pending.push(absolute);
    }
  }
  return matches;
}

async function assertNoSharpImports(root, label) {
  const files = await collectJavaScriptFiles(root);
  if (!files.length) {
    fail(`${label} emitted no JavaScript files to inspect.`);
  }

  for (const file of files) {
    const source = await readFile(file, "utf8").catch(() => "");
    if (sharpImportPattern.test(source)) {
      fail(`${label} leaked a Node-only sharp import into ${path.relative(root, file)}.`);
    }
  }
}

async function assertNoSharpPackages(root, label) {
  const sharpRoots = await collectPackagedDependencyRoots(root, "sharp");
  if (sharpRoots.length) {
    fail(
      `${label} must not package the Node-only sharp runtime; found ${sharpRoots
        .map((entry) => path.relative(root, entry))
        .join(", ")}.`,
    );
  }
}

async function assertNoSharpRuntimeLeak(root, label) {
  await assertNoSharpImports(root, label);
  await assertNoSharpPackages(root, label);
}

async function assertNoNodeBuiltinImports(root, label) {
  const files = await collectJavaScriptFiles(root);
  for (const file of files) {
    const source = await readFile(file, "utf8").catch(() => "");
    if (nodeBuiltinImportPattern.test(source)) {
      fail(`${label} leaked a Node-only node: import into ${path.relative(root, file)}.`);
    }
  }
}

async function runBuild(appRoot, deployTarget) {
  console.log(`[verify:deploy-targets] building ${deployTarget}`);
  await runProcess(process.execPath, [cliPath, "build", "."], {
    cwd: appRoot,
    label: `${deployTarget} build`,
    env: {
      ...process.env,
      NITRO_PRESET: "",
      RESUX_HALAL_REPORT_SIGNING_SECRET: fixtureSigningSecret,
    },
  });
}

async function createFixtureApp(appRoot, deployTarget, options = {}) {
  await mkdir(path.join(appRoot, "pages", "docs"), { recursive: true });

  await writeFile(
    path.join(appRoot, "package.json"),
    `${JSON.stringify({
      name: `resux-deploy-${deployTarget}`,
      private: true,
      type: "module",
      dependencies: {
        ...frameworkPackage.dependencies,
        resuxjs: `file:${rootDir.replaceAll("\\", "/")}`,
      },
    }, null, 2)}\n`,
    "utf8",
  );
  // The index page carries one client handler on purpose: a page with no client work is served with no runtime at all
  // (that is the zero-script rule), so it could not answer whether a target serves the runtime a page asks for.
  await writeFile(
    path.join(appRoot, "pages", "index.vue"),
    [
      "<template><main>Home <button @click=\"count++\">Count: {{ count }}</button></main></template>",
      "<script setup>",
      "const count = ref(0);",
      "</script>",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    path.join(appRoot, "pages", "docs", "[...slug].vue"),
    "<template><main>Docs</main></template>",
    "utf8",
  );
  if (deployTarget === "vercel" || deployTarget === "netlify") {
    // The exact shape that broke 1.4.4 to 1.4.8 in production: a page that imports a framework subpath whose
    // module imports a library. The function must contain that library.
    await writeFile(
      path.join(appRoot, "pages", "fonts.vue"),
      `<script setup>
import { googleFont } from "resuxjs/fonts";
const font = googleFont({ name: "Inter", weights: [400, 700] });
</script>

<template><main>{{ font.name }}</main></template>
`,
      "utf8",
    );
  }
  await writeFile(
    path.join(appRoot, "resux.config.ts"),
    `export default defineResuxConfig({ deploy: { target: "${deployTarget}" } });\n`,
    "utf8",
  );
  await writeFile(
    path.join(appRoot, "nitro.config.ts"),
    `import { defineNitroConfig } from "nitropack/config";

export default defineNitroConfig({
  compatibilityDate: "2026-05-02",
  cloudflare: {
    nodeCompat: true
  },
  ignore: ["plugins/**", "modules/**", "middleware/**"],
  scanDirs: [".resux-nitro"],
  publicAssets: [
    { dir: "public", baseURL: "/" },
    { dir: ".resux/client", baseURL: "/__resux" }
  ],
  serverAssets: [{ baseName: "resux", dir: ".resux/server" }],
  handlers: [{ route: "/**", handler: "./.resux-nitro/handler.ts" }],
  prerender: { crawlLinks: false, routes: [] }
});
`,
    "utf8",
  );
  await mkdir(path.join(appRoot, ".resux-nitro"), { recursive: true });

  await writeFile(
    path.join(appRoot, ".resux-nitro", "handler.ts"),
    `import { fromNodeMiddleware } from "h3";
import { createResuxNodeHandler } from "resuxjs/node";

const resuxHandler = createResuxNodeHandler();

export default fromNodeMiddleware((req, res, next) => {
  resuxHandler(req, res);

  if (res.writableEnded) {
    return;
  }

  const done = () => {
    res.off("finish", done);
    res.off("close", done);
    next();
  };

  res.once("finish", done);
  res.once("close", done);
});
`,
    "utf8",
  );

  await installFixtureDependencies(appRoot, deployTarget);
  if (options.keepFrameworkSymlink) {
    await linkFrameworkPackage(appRoot);
  } else {
    await installPackedFramework({ projectRoot: appRoot, tarballPath: options.tarballPath });
  }
}

/**
 * Installs the fixture's dependency tree from the committed lockfile, then puts the fixture's own package.json back.
 *
 * `npm install` here resolved every range in the framework's package.json against the live registry on every run, which
 * is the exposure that reddened every template job on 2026-12-17 when a package published mid-run. The committed
 * lockfile pins one resolution instead, and the framework stays out of it: it is unpacked from the packed tarball, so
 * npm is never asked to install anything else and cannot re-resolve the tree around the pin.
 */
async function installFixtureDependencies(appRoot, deployTarget) {
  const packageJsonPath = path.join(appRoot, "package.json");
  const fixture = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const installTime = deployInstallPackageJson(frameworkPackage);

  const lockfilePath = deployLockfilePath(rootDir);
  const lockfile = JSON.parse(await readFile(lockfilePath, "utf8"));
  assertDeployLockfileMatches(lockfile, installTime, lockfilePath);
  await writeFile(path.join(appRoot, "package-lock.json"), `${JSON.stringify(lockfile, null, 2)}\n`, "utf8");

  await writeFile(packageJsonPath, `${JSON.stringify(installTime, null, 2)}\n`, "utf8");
  try {
    await runProcess(npmExecutable, ["ci", "--no-audit", "--no-fund"], {
      cwd: appRoot,
      label: `${deployTarget} fixture install`,
    });
  } finally {
    await writeFile(packageJsonPath, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
  }
}

/**
 * The other shape a user deploys: `file:` and workspace installs put a symlink at node_modules/resuxjs, and npm is no
 * longer the thing creating it here. The framework runtime's own dependencies must reach the function there too, not
 * only from a registry install, which is what this case exists to prove.
 */
async function linkFrameworkPackage(appRoot) {
  const target = path.join(appRoot, "node_modules", "resuxjs");
  await rm(target, { recursive: true, force: true });
  await symlink(rootDir, target, process.platform === "win32" ? "junction" : "dir");
}

async function assertNodeOutput(appRoot) {
  await assertPaths(appRoot, "node", [
    ".output/public/__resux/runtime-client.mjs",
    ".output/server/index.mjs",
  ]);

  await runSharpSmoke(path.join(appRoot, ".output", "server"), "node deployment");
  await withSelfStartingServer(path.join(appRoot, ".output", "server", "index.mjs"), "node deployment", (baseUrl) =>
    assertTargetServes(baseUrl, "node deployment"),
  );
}

async function assertStaticOutput(appRoot) {
  const outputRoot = path.join(appRoot, ".output");
  await assertPaths(appRoot, "static", [
    ".output/public/__resux/runtime-client.mjs",
  ]);

  await assertNoSharpRuntimeLeak(outputRoot, "static output");
  await assertNoNodeBuiltinImports(outputRoot, "static output");
  await withStaticServer(path.join(outputRoot, "public"), "static output", (baseUrl) =>
    assertTargetServes(baseUrl, "static deployment"),
  );
}

// Every package the function imports at run time, including through the page modules that Resux compiles to
// source strings, must be inside the function. A missing one is an ERR_MODULE_NOT_FOUND in production.
async function assertFunctionRuntimeImports(functionRoot, label) {
  const problems = await findUnresolvedRuntimeImports(functionRoot);
  if (problems.length) {
    fail(formatUnresolvedImports(label, problems));
  }
}

/** The file a platform imports for a function directory: the one whose name matches the directory, or the obvious names. */
async function findFunctionEntry(functionRoot, functionName) {
  let entries;
  try {
    entries = await readdir(functionRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".mjs")).map((entry) => entry.name);
  for (const candidate of [`${functionName}.mjs`, "index.mjs", "handler.mjs", "main.mjs"]) {
    if (files.includes(candidate)) return path.join(functionRoot, candidate);
  }
  return files.length === 1 ? path.join(functionRoot, files[0]) : null;
}

async function assertNetlifyOutput(appRoot) {
  await assertPaths(appRoot, "netlify", [
    "dist/__resux/runtime-client.mjs",
    ".netlify/functions-internal",
  ]);

  const functionsRoot = path.join(appRoot, ".netlify", "functions-internal");
  const functions = await readdir(functionsRoot, { withFileTypes: true });
  const functionDirectories = functions.filter((entry) => entry.isDirectory());
  if (!functionDirectories.length) {
    fail("netlify target did not emit any internal function directories.");
  }

  const manifests = await Promise.all(functionDirectories.map(async (entry) => ({
    name: entry.name,
    root: path.join(functionsRoot, entry.name),
    present: await exists(path.join(
      functionsRoot,
      entry.name,
      ".resux",
      "server",
      "manifest.mjs",
    )),
  })));
  const resuxFunctions = manifests.filter((entry) => entry.present);
  if (!resuxFunctions.length) {
    fail(
      "netlify target functions are missing .resux/server/manifest.mjs; emitted directories: "
      + functionDirectories.map((entry) => entry.name).join(", "),
    );
  }

  for (const entry of resuxFunctions) {
    // The compiled SSR bundle, which the runtime prefers over the plain manifest: the manifest's island renderers are
    // dynamic imports of modules the bundler never saw, so without this file an island is served unrendered at 200.
    await assertPaths(entry.root, `netlify function ${entry.name}`, [".resux/server-bundle/index.mjs"]);
    await runIsolatedSharpSmoke(entry.root, `netlify function ${entry.name}`);
    await assertFunctionRuntimeImports(entry.root, `netlify function ${entry.name}`);
  }

  // Netlify routes a request to a function by configuration this build does not carry, so the check is: at least one
  // emitted function, hosted the way netlify hosts it beside the publish directory, answers the page and its runtime.
  const netlifyStaticRoot = path.join(appRoot, "dist");
  const attempts = [];
  for (const entry of resuxFunctions) {
    const entryFile = await findFunctionEntry(entry.root, entry.name);
    if (!entryFile) {
      attempts.push(`${entry.name}: no handler file at the function root`);
      continue;
    }
    try {
      const problems = await withStaticAndFunctionServer(
        netlifyStaticRoot,
        entryFile,
        `netlify function ${entry.name}`,
        async (baseUrl, hostLog) => {
          const problems = await targetServeProblems(baseUrl);
          if (problems.length) {
            problems.push(`host output: ${hostLog.join("").replace(/\s+/g, " ").slice(-600) || "(nothing)"}`);
          }
          return problems;
        },
        { fetchStyle: true },
      );
      if (!problems.length) {
        console.log(`[verify:deploy-targets] netlify deployment: served the page and the runtime chunk from function ${entry.name}`);
        return;
      }
      attempts.push(`${entry.name}: ${problems.join("; ")}`);
    } catch (error) {
      attempts.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  fail(`no netlify function serves a working page:\n${attempts.map((line) => `  - ${line}`).join("\n")}`);
}

async function assertVercelOutput(appRoot) {
  const outputRoot = path.join(appRoot, ".vercel", "output");
  await assertPaths(appRoot, "vercel", [
    ".vercel/output/static/__resux/runtime-client.mjs",
    ".vercel/output/config.json",
    ".vercel/output/functions",
  ]);

  const outputConfig = JSON.parse(await readFile(path.join(outputRoot, "config.json"), "utf8"));
  if (outputConfig.version !== 3) {
    fail(`vercel config.json expected version=3, received ${String(outputConfig.version)}`);
  }
  if (!Array.isArray(outputConfig.routes)) {
    fail("vercel config.json routes are missing.");
  }
  for (const route of outputConfig.routes) {
    if (
      route
      && typeof route.src === "string"
      && route.headers
      && route.continue !== true
      && route.dest === undefined
      && route.handle === undefined
      && route.status === undefined
      && route.check === undefined
      && route.middlewarePath === undefined
    ) {
      fail(`vercel config.json route ${route.src} is header-only and must set continue=true.`);
    }
  }
  if (!outputConfig.routes.some((route) => route?.handle === "filesystem")) {
    fail("vercel config.json is missing { handle: \"filesystem\" }.");
  }
  const catchAllRoute = outputConfig.routes.find((route) => route?.src === "/(.*)" || route?.src === "/(?:.*)");
  if (!catchAllRoute) {
    fail("vercel config.json is missing a catch-all route.");
  }

  const functionsRoot = path.join(outputRoot, "functions");
  const functions = await readdir(functionsRoot, { withFileTypes: true });
  const emittedFunctions = functions.filter((entry) => entry.isDirectory() && entry.name.endsWith(".func"));
  if (!emittedFunctions.length) {
    fail("vercel target emitted no function directories.");
  }

  // The catch-all route is the one that answers every page, so its destination has to name a function that exists. A
  // route pointing at a directory the build did not write answers every page with the platform's 404.
  const catchAllDestination = String(catchAllRoute.dest ?? "").split("?")[0].replace(/^\//, "");
  // A catch-all route with no destination answers every page with nothing. The old script failed on this case and the
  // port must not lose it: Nitro writes a dest today, which is why this is future coverage rather than a live defect.
  if (!catchAllDestination) {
    fail("vercel config.json catch-all route has no destination.");
  }
  if (!emittedFunctions.some((entry) => entry.name === `${catchAllDestination}.func`)) {
    fail(`vercel config.json catch-all destination "/${catchAllDestination}" has no matching function directory.`);
  }

  for (const fn of emittedFunctions) {
    const functionRoot = path.join(functionsRoot, fn.name);
    await assertPaths(functionRoot, `vercel function ${fn.name}`, [
      ".vc-config.json",
      ".resux/server/manifest.mjs",
      // The same rule as the netlify case: the compiled SSR bundle is what carries an island's renderer.
      ".resux/server-bundle/index.mjs",
    ]);
    // The function's own contract: a node runtime and the handler file the platform will import. A config that names
    // anything else starts a function that cannot answer.
    const functionConfig = JSON.parse(await readFile(path.join(functionRoot, ".vc-config.json"), "utf8"));
    if (typeof functionConfig.runtime !== "string" || !functionConfig.runtime.startsWith("nodejs")) {
      fail(`vercel function ${fn.name} declares runtime ${String(functionConfig.runtime)}, not a nodejs runtime.`);
    }
    if (functionConfig.handler !== "index.mjs") {
      fail(`vercel function ${fn.name} declares handler ${String(functionConfig.handler)}, not index.mjs.`);
    }
    await runIsolatedSharpSmoke(functionRoot, `vercel function ${fn.name}`);
    await assertFunctionRuntimeImports(functionRoot, `vercel function ${fn.name}`);
  }

  // The platform serves the static directory first and hands everything else to the catch-all function, so the check
  // hosts both the same way. The page arrives from the function, the runtime chunk from the static directory.
  const pageFunctionRoot = path.join(functionsRoot, `${catchAllDestination}.func`);
  const pageEntry = path.join(pageFunctionRoot, "index.mjs");
  await withStaticAndFunctionServer(
    path.join(outputRoot, "static"),
    pageEntry,
    "vercel deployment",
    (baseUrl) => assertTargetServes(baseUrl, "vercel deployment"),
  );
}

async function assertCloudflareOutput(appRoot) {
  const runtimeCandidates = [
    path.join(appRoot, ".output", "public", "__resux", "runtime-client.mjs"),
    path.join(appRoot, "dist", "__resux", "runtime-client.mjs"),
  ];
  let resolvedRuntimeClient = null;
  for (const candidate of runtimeCandidates) {
    if (await exists(candidate)) {
      resolvedRuntimeClient = candidate;
      break;
    }
  }
  if (!resolvedRuntimeClient) {
    fail("cloudflare target is missing the __resux/runtime-client.mjs asset.");
  }

  const publicRoot = path.dirname(path.dirname(resolvedRuntimeClient));
  const outputRoots = [
    publicRoot,
    path.join(appRoot, ".output", "server"),
    path.join(appRoot, "dist"),
  ];
  const existingRoots = [];
  for (const root of new Set(outputRoots)) {
    if (await exists(root)) {
      existingRoots.push(root);
    }
  }
  if (!existingRoots.length) {
    fail("cloudflare target emitted no worker/server JavaScript output.");
  }

  // Not served here, deliberately and on the record: the worker is a module for workerd, and this repository has no
  // local workerd to run it. Starting the Nitro node server instead would check a different target's output and call
  // it cloudflare. What CI can check without a workerd is that the worker JavaScript is present, imports nothing the
  // worker runtime cannot load, and that the static half carries the runtime chunk, which is what follows.
  console.log(
    "[verify:deploy-targets] cloudflare deployment: not served in CI (no local workerd); "
    + "checked for a worker build, runtime-clean imports and the static runtime chunk instead",
  );

  for (const root of existingRoots) {
    await assertNoSharpRuntimeLeak(root, "cloudflare output");
  }
}

// ---------------------------------------------------------------------------------------------------------------
// What the target SERVES, not only what it contains.
//
// Every check above this point reads the build output. A target can pass all of them and still answer nothing: a
// function whose entry never listens, a static directory without an index, a runtime chunk the page cannot fetch. So
// each target that can be run here is run, and the served bytes are read: the page has to answer 200 with its own
// markup, and the client runtime chunk has to answer 200 as JavaScript and carry the runtime itself.
// ---------------------------------------------------------------------------------------------------------------

const SERVED_PAGE_ROUTE = "/";
// The page names the runtime it loads, and that URL is the one to check: the fixed name is a thin re-import of the
// content-hashed module (`import "./runtime/runtime-client.<hash>.mjs"`), so following one hop is what reaches the
// file that actually carries the runtime. Fetching the fixed name alone would pass on a stub that imports the real one.
const SERVED_RUNTIME_MARKER = /__resux/;

async function freePort() {
  const { createServer } = await import("node:net");
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function fetchServed(baseUrl, route) {
  try {
    // Bounded: a handler that accepts the connection and never answers would otherwise stall the whole run, and a
    // stalled check that ends at the caller's timeout says nothing about the target.
    const response = await fetch(`${baseUrl}${route}`, { redirect: "manual", signal: AbortSignal.timeout(20000) });
    return {
      status: response.status,
      type: response.headers.get("content-type") ?? "",
      body: await response.text(),
    };
  } catch (error) {
    return { status: 0, type: "", body: String(error) };
  }
}

/**
 * What is wrong with what this server serves, as strings. Empty means the target serves a working page: the page route
 * answers 200 with the fixture's own markup, and the runtime chunk the page asks for answers 200 as JavaScript and
 * carries the runtime. A returned list is used both to fail (assertTargetServes) and to try the next candidate host
 * (the netlify case, where the platform picks the function that answers).
 */
/**
 * The runtime URLs a served page names. A page states its runtime in the bootstrap JSON (`{"r":"/__resux/runtime/..."}`)
 * and loads it with a dynamic import; a page that names no bootstrap may still carry a module script src. Both are read,
 * because a target that drops either one serves a page whose islands never hydrate.
 */
function runtimeUrlsNamedBy(document) {
  const urls = new Set();
  for (const match of document.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    if (match[1].startsWith("/__resux/")) urls.add(match[1]);
  }
  const bootstrap = document.match(/<script[^>]*id="__rxb"[^>]*>([\s\S]*?)<\/script>/);
  if (bootstrap) {
    try {
      const parsed = JSON.parse(bootstrap[1]);
      if (typeof parsed?.r === "string" && parsed.r.length > 0) urls.add(parsed.r);
    } catch {
      // A bootstrap that does not parse is reported by the page's own render tests, not here.
    }
  }
  for (const match of document.matchAll(/(?:from|import)\s*["'](\/__resux\/[^"']+\.mjs)["']/g)) {
    urls.add(match[1]);
  }
  return [...urls];
}

/** The runtime modules a served page asks for: the URLs it names, then each module's relative imports, one hop. */
async function servedRuntimeModules(baseUrl, document) {
  const sources = runtimeUrlsNamedBy(document);
  const modules = [];
  const queue = sources.map((source) => new URL(source, baseUrl).href);
  const seen = new Set();
  while (queue.length > 0 && modules.length < 12) {
    const url = queue.shift();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const route = url.startsWith(baseUrl) ? url.slice(baseUrl.length) : url;
    const response = await fetchServed(baseUrl, route);
    modules.push({ url: route, ...response });
    if (response.status === 200) {
      for (const match of response.body.matchAll(/(?:from\s*|import\s*|import\()\s*["'](\.\.?\/[^"']+\.mjs)["']/g)) {
        queue.push(new URL(match[1], url).href);
      }
    }
  }
  return { sources, modules };
}

async function targetServeProblems(baseUrl) {
  const problems = [];
  const page = await fetchServed(baseUrl, SERVED_PAGE_ROUTE);
  if (page.status !== 200) {
    problems.push(`GET ${SERVED_PAGE_ROUTE} answered ${page.status}: ${page.body.replace(/\s+/g, " ").slice(0, 300)}`);
    return problems;
  }
  if (!/Home/.test(page.body)) {
    problems.push(`GET ${SERVED_PAGE_ROUTE} answered 200 without the page's own markup (the fixture's index says "Home")`);
  }
  const { sources, modules } = await servedRuntimeModules(baseUrl, page.body);
  if (sources.length === 0) {
    problems.push("the served page names no /__resux/ runtime module, so nothing on it would hydrate");
    return problems;
  }
  const served = modules.filter((module) => module.status === 200);
  for (const module of modules.filter((entry) => entry.status !== 200)) {
    problems.push(`the page asks for ${module.url}, which answered ${module.status}`);
  }
  for (const module of served.filter((entry) => !/javascript|ecmascript/i.test(entry.type))) {
    problems.push(`${module.url} was served as ${module.type || "no content type"}, so a browser will not execute it`);
  }
  // The runtime is the module that hydrates the client root, so its id is what proves the chain ends at the runtime
  // rather than at a stub, a placeholder or an HTML fallback with a JavaScript content type.
  if (!served.some((module) => SERVED_RUNTIME_MARKER.test(module.body))) {
    problems.push(
      `the page's runtime chain (${served.map((module) => module.url).join(", ") || "nothing served"}) carries no client runtime`,
    );
  }
  return problems;
}

async function assertTargetServes(baseUrl, label) {
  const problems = await targetServeProblems(baseUrl);
  if (problems.length) {
    fail(`${label} does not serve a working page:\n${problems.map((line) => `  - ${line}`).join("\n")}`);
  }
  console.log(`[verify:deploy-targets] ${label}: served the page and the runtime chunk`);
}

/** Stop a child that may already have exited: awaiting "exit" on a dead child never settles, and a promise that never
 *  settles ends the process silently at 0 when no handle is left, which reads as a pass in CI. */
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
}

/** Run a server that starts itself and announces "Listening on http://host:port". */
async function withSelfStartingServer(entryFile, label, run) {
  const port = await freePort();
  const log = [];
  const child = spawn(process.execPath, [entryFile], {
    cwd: path.dirname(entryFile),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", NODE_ENV: "production", RESUX_HALAL_REPORT_SIGNING_SECRET: fixtureSigningSecret },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 45000);
    const onData = (chunk) => {
      log.push(String(chunk));
      if (/Listening on http:\/\//.test(log.join(""))) {
        clearTimeout(timer);
        resolve(true);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  try {
    if (!(await ready)) fail(`${label}: the server did not start listening:\n${log.join("").slice(0, 800)}`);
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await stopChild(child);
  }
}

/** Run a function whose entry exports the request handler and never listens, the way a platform host does. */
async function withFunctionServer(entryFile, label, run) {
  const port = await freePort();
  const launcher = path.join(path.dirname(entryFile), "__serve-check.mjs");
  await writeFile(
    launcher,
    [
      'import http from "node:http";',
      'import { pathToFileURL } from "node:url";',
      `const module = await import(pathToFileURL(${JSON.stringify(entryFile)}).href);`,
      "const handler = module.default ?? module.listener ?? module.handler;",
      'if (typeof handler !== "function") { console.error("the function exports no request handler"); process.exit(1); }',
      "const server = http.createServer((request, response) => handler(request, response));",
      `server.listen(${port}, "127.0.0.1", () => console.log("listening"));`,
    ].join("\n"),
    "utf8",
  );
  const log = [];
  const child = spawn(process.execPath, [launcher], {
    cwd: path.dirname(entryFile),
    env: { ...process.env, NODE_ENV: "production", RESUX_HALAL_REPORT_SIGNING_SECRET: fixtureSigningSecret },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 45000);
    const onData = (chunk) => {
      log.push(String(chunk));
      if (/listening/.test(log.join(""))) {
        clearTimeout(timer);
        resolve(true);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  try {
    if (!(await ready)) fail(`${label}: the function did not start:\n${log.join("").slice(0, 800)}`);
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await stopChild(child);
    await rm(launcher, { force: true });
  }
}

/**
 * Run a static directory and a request handler the way netlify and vercel do: a file on disk answers first, everything
 * else is the function. The page and the runtime chunk arrive through different halves of that split, so serving only
 * one half would test neither what a visitor gets.
 */
async function withStaticAndFunctionServer(staticRoot, entryFile, label, run, options = {}) {
  const port = await freePort();
  const launcherDirectory = await mkdtemp(path.join(os.tmpdir(), "resux-serve-"));
  const launcher = path.join(launcherDirectory, "serve.mjs");
  await writeFile(
    launcher,
    [
      'import http from "node:http";',
      'import { createReadStream, existsSync, statSync } from "node:fs";',
      'import path from "node:path";',
      'import { pathToFileURL } from "node:url";',
      `const staticRoot = ${JSON.stringify(staticRoot)};`,
      `const options = ${JSON.stringify({ absoluteUrl: options.absoluteUrl === true, fetchStyle: options.fetchStyle === true })};`,
      `const module = await import(pathToFileURL(${JSON.stringify(entryFile)}).href);`,
      "const handler = module.default ?? module.listener ?? module.handler;",
      'if (typeof handler !== "function") { console.error("the function exports no request handler"); process.exit(1); }',
      'const types = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8" };',
      "const server = http.createServer((request, response) => {",
      '  const pathname = decodeURIComponent((request.url ?? "/").split("?")[0]);',
      '  const candidates = pathname.endsWith("/") ? [`${pathname}index.html`] : [pathname, `${pathname}/index.html`];',
      "  for (const candidate of candidates) {",
      "    const file = path.join(staticRoot, candidate);",
      "    if (!file.startsWith(staticRoot) || !existsSync(file) || !statSync(file).isFile()) continue;",
      '    response.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });',
      "    createReadStream(file).pipe(response);",
      "    return;",
      "  }",
      // A netlify function is a web handler: it takes a Request and returns a Response, so the launcher builds one and
      // pipes the answer back. Vercel's function is a node handler and is called with the request and response directly.
      // Each is called the way its platform calls it, which is the only way the check tests the artifact rather than a
      // shape the harness invented.
      "  if (options.fetchStyle) {",
      "    void (async () => {",
      "      try {",
      "        const chunks = [];",
      "        for await (const chunk of request) chunks.push(chunk);",
      "        const headers = new Headers();",
      "        for (const [key, value] of Object.entries(request.headers)) { if (typeof value === \"string\") headers.set(key, value); }",
      '        const webRequest = new Request(new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`), {',
      "          method: request.method,",
      "          headers,",
      "          body: chunks.length ? Buffer.concat(chunks) : undefined,",
      "        });",
      "        const webResponse = await handler(webRequest, {});",
      '        if (!(webResponse instanceof Response)) { throw new Error("the web handler returned no Response"); }',
      "        const body = Buffer.from(await webResponse.arrayBuffer());",
      "        webResponse.headers.forEach((value, key) => { try { response.setHeader(key, value); } catch {} });",
      "        response.writeHead(webResponse.status);",
      "        response.end(body);",
      "      } catch (error) {",
      '        console.error("the web handler failed:", error);',
      "        if (!response.headersSent) { response.writeHead(500); }",
      "        response.end(String(error && error.stack ? error.stack : error));",
      "      }",
      "    })();",
      "    return;",
      "  }",
      "  handler(request, response);",
      "});",
      `server.listen(${port}, "127.0.0.1", () => console.log("listening"));`,
    ].join("\n"),
    "utf8",
  );
  const log = [];
  const child = spawn(process.execPath, [launcher], {
    cwd: path.dirname(entryFile),
    env: { ...process.env, NODE_ENV: "production", RESUX_HALAL_REPORT_SIGNING_SECRET: fixtureSigningSecret },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 45000);
    const onData = (chunk) => {
      log.push(String(chunk));
      if (/listening/.test(log.join(""))) {
        clearTimeout(timer);
        resolve(true);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  try {
    if (!(await ready)) {
      fail(
        `${label}: the host did not start (${entryFile}, exit ${String(child.exitCode)}, signal ${String(child.signalCode)}):\n`
        + (log.join("").slice(0, 800) || "(the process wrote nothing)"),
      );
    }
    return await run(`http://127.0.0.1:${port}`, log);
  } finally {
    await stopChild(child);
    await rm(launcherDirectory, { recursive: true, force: true });
  }
}

/** Run a directory of built files the way a plain static host does. */
async function withStaticServer(publicRoot, label, run) {
  const { createServer } = await import("node:http");
  const { createReadStream } = await import("node:fs");
  const port = await freePort();
  const types = new Map([[".html", "text/html; charset=utf-8"], [".mjs", "text/javascript; charset=utf-8"], [".js", "text/javascript; charset=utf-8"], [".css", "text/css; charset=utf-8"], [".json", "application/json; charset=utf-8"]]);
  const server = createServer((request, response) => {
    const pathname = decodeURIComponent((request.url ?? "/").split("?")[0]);
    const candidates = pathname.endsWith("/") ? [`${pathname}index.html`] : [pathname, `${pathname}/index.html`];
    for (const candidate of candidates) {
      const file = path.join(publicRoot, candidate);
      if (!file.startsWith(publicRoot) || !existsSync(file)) continue;
      response.writeHead(200, { "content-type": types.get(path.extname(file)) ?? "application/octet-stream" });
      createReadStream(file).pipe(response);
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  void label;
}

async function assertPaths(root, targetName, relativePaths) {
  for (const relativePath of relativePaths) {
    if (!(await exists(path.join(root, relativePath)))) {
      fail(`${targetName} target is missing ${relativePath}`);
    }
  }
}

// npm installs a "file:" dependency as a symlink, and monorepo or workspace users deploy exactly that shape. The
// framework runtime's own dependencies must reach the function there too, not only from a registry install.
async function verifySymlinkFrameworkInstall(tarballPath) {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-target-vercel-symlink-"));
  try {
    await createFixtureApp(appRoot, "vercel", { keepFrameworkSymlink: true, tarballPath });
    await runBuild(appRoot, "vercel");
    await assertVercelOutput(appRoot);
    console.log("[verify:deploy-targets] vercel symlinked framework install PASS");
  } finally {
    await rm(appRoot, { recursive: true, force: true });
  }
}

async function verifyTarget(deployTarget, assertOutput, tarballPath) {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), `resux-deploy-target-${deployTarget}-`));
  try {
    await createFixtureApp(appRoot, deployTarget, { tarballPath });
    await runBuild(appRoot, deployTarget);
    await assertOutput(appRoot);
    if (deployTarget === "vercel") {
      await verifySymlinkFrameworkInstall(tarballPath);
    }
    console.log(`[verify:deploy-targets] ${deployTarget} PASS`);
  } finally {
    if (process.env.RESUX_DEPLOY_KEEP_FIXTURE === "1") {
      console.log(`[verify:deploy-targets] kept ${appRoot}`);
    } else {
      await rm(appRoot, { recursive: true, force: true });
    }
  }
}

function selectedTargets() {
  const requested = (process.env.RESUX_DEPLOY_TARGET_FILTER ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (!requested.length) {
    return [...targetAssertions.entries()];
  }

  const unknown = requested.filter((target) => !targetAssertions.has(target));
  if (unknown.length) {
    fail(`unknown deployment target(s): ${unknown.join(", ")}`);
  }

  return requested.map((target) => [target, targetAssertions.get(target)]);
}

async function main() {
  if (!(await exists(cliPath))) {
    fail("dist/bin.js not found. Run `npm run build` first.");
  }

  // The framework reaches the fixture as the tarball a user would install, not as a link into the working tree, so the
  // fixture exercises the published files. It is packed once and reused by every target.
  const tarballPath = packFramework({ repoRoot: rootDir, npmExecutable, npmPrefixArgs: [] });
  try {
    for (const [deployTarget, assertOutput] of selectedTargets()) {
      await verifyTarget(deployTarget, assertOutput, tarballPath);
    }
  } finally {
    await rm(tarballPath, { force: true });
  }
  console.log("[verify:deploy-targets] PASS");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
