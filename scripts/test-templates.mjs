import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { resolveNpmCommand } from "./lib/resolve-npm.mjs";
import { packFramework } from "./lib/pack-framework.mjs";
import { installPackedFramework } from "./lib/install-packed-framework.mjs";
import { canonicalDependencies, installTimePackageJson, templateLockfilePath } from "./lib/template-lockfiles.mjs";

const repoRoot = process.cwd();
const frameworkManifest = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
const distCreate = path.join(repoRoot, "dist", "create.js");
const templates = [
  "minimal",
  "default",
  "full",
  "i18n",
  "pwa",
  "media",
  "package-compatibility",
  "dashboard",
];
// npm is resolved to an absolute path once rather than searched for in PATH on every spawn.
const npmCommand = resolveNpmCommand();
const npmExecutable = npmCommand.command;
const npmPrefixArgs = npmCommand.args;
const nodeExecutable = process.execPath;
const templateTestEnvironment = {
  ...process.env,
  RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-template-verification-secret-not-for-production-use",
};

if (!existsSync(distCreate)) {
  console.error("Missing dist/create.js. Run `npm run build` before template tests.");
  process.exit(1);
}

const filter = (process.env.RESUX_TEMPLATE_FILTER ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);
const selectedTemplates = filter.length ? templates.filter((name) => filter.includes(name)) : templates;

if (selectedTemplates.length === 0) {
  console.error("No templates selected for testing.");
  process.exit(1);
}

const tarballPath = packFramework({ repoRoot, npmExecutable, npmPrefixArgs });

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-templates-"));
console.log(`Template test workspace: ${tempRoot}`);

let failed = false;
for (const template of selectedTemplates) {
  const projectName = `starter-${template}`;
  const projectRoot = path.join(tempRoot, projectName);
  console.log(`\n[template:${template}] scaffold`);

  const createResult = runCommand(nodeExecutable, [
    distCreate,
    projectName,
    "--template",
    template,
    "--yes",
    "--no-install",
  ], {
    cwd: tempRoot,
    stdio: "pipe",
  });
  if (createResult.status !== 0) {
    failed = true;
    process.stderr.write(createResult.stderr ?? "");
    process.stderr.write(createResult.stdout ?? "");
    continue;
  }

  try {
    await installAppDependencies(projectRoot, template, tarballPath);
    await runTypecheckIfAvailable(projectRoot, template);
    runOrFail(`[template:${template}] npm run build`, npmExecutable, [...npmPrefixArgs, "run", "build"], projectRoot);
    const port = await getAvailablePort();
    await runPreviewSmoke(projectRoot, template, port);
    await assertGeneratedArtifacts(projectRoot, template);
    console.log(`[template:${template}] ok`);
  } catch (error) {
    failed = true;
    console.error(`[template:${template}] failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(path.join(projectRoot, "node_modules"), { recursive: true, force: true });
  }
}

await rm(tarballPath, { force: true });
if (!failed) {
  await rm(tempRoot, { recursive: true, force: true });
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log("\nAll template checks passed.");
}

function runCommand(command, args, options) {
  const needsShell = process.platform === "win32" && !command.toLowerCase().endsWith(".exe");
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? templateTestEnvironment,
    stdio: options.stdio ?? "inherit",
    encoding: "utf8",
    shell: needsShell,
  });
}

function runOrFail(label, command, args, cwd) {
  const result = runCommand(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${label} failed with code ${result.status ?? "unknown"}.`);
  }
}

/**
 * Installs the scaffold's dependencies from the committed lockfile for its dependency set, then the framework from the
 * packed tarball, and leaves the project ready for `npm run prepare`, `typecheck`, `build` and `preview`.
 *
 * `npm install` in a scaffold resolves every range in its package.json against the live registry, so a package
 * published mid-run reddens the template jobs for a reason unrelated to the change: on 2026-12-17 vue-tsc 3.4.3
 * resolved minutes after its own publish while the @vue/language-core it depends on was still missing, and every
 * template failed. The committed lockfile pins one resolution of each set, and the framework never enters it - see
 * scripts/lib/install-packed-framework.mjs for why it is unpacked rather than installed, and installTimePackageJson for
 * why the framework's own dependencies are declared in the package.json npm ci reads.
 *
 * The scaffold's package.json is restored as soon as npm ci finishes, so everything after this runs against the file the
 * scaffolder wrote.
 */
async function installAppDependencies(projectRoot, template, tarballPath) {
  const packageJsonPath = path.join(projectRoot, "package.json");
  const scaffolded = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const installTime = installTimePackageJson({ scaffolded, frameworkManifest });

  const lockfilePath = templateLockfilePath(repoRoot, template);
  const lockfile = JSON.parse(await readFile(lockfilePath, "utf8"));
  assertLockfileMatchesScaffold(lockfile, installTime, template, lockfilePath);
  await writeFile(path.join(projectRoot, "package-lock.json"), `${JSON.stringify(lockfile, null, 2)}\n`, "utf8");

  await writeFile(packageJsonPath, `${JSON.stringify(installTime, null, 2)}\n`, "utf8");
  try {
    runOrFail(`[template:${template}] npm ci`, npmExecutable, [...npmPrefixArgs, "ci", "--no-audit", "--no-fund", "--legacy-peer-deps"], projectRoot);
  } finally {
    await writeFile(packageJsonPath, `${JSON.stringify(scaffolded, null, 2)}\n`, "utf8");
  }

  await installPackedFramework({ projectRoot, tarballPath });
  runOrFail(`[template:${template}] npm run prepare`, npmExecutable, [...npmPrefixArgs, "run", "prepare"], projectRoot);
}

/**
 * A lockfile pins the versions its set resolved to, so it has to describe the package.json it is installed from. When a
 * range in src/create.ts or in the framework's own package.json changes and the fixture is not regenerated, npm ci would
 * fail with "can only install packages when your package.json and package-lock.json are in sync", which names neither
 * the fixture nor the command that fixes it. This says both, before anything is installed.
 */
function assertLockfileMatchesScaffold(lockfile, installTime, template, lockfilePath) {
  const lockRoot = lockfile.packages?.[""] ?? {};
  const pinned = canonicalDependencies(lockRoot.devDependencies);
  const declared = canonicalDependencies(installTime.devDependencies);
  if (JSON.stringify(pinned) !== JSON.stringify(declared)) {
    throw new Error(
      `The ${template} lockfile (${path.relative(repoRoot, lockfilePath)}) pins ${JSON.stringify(pinned)}, ` +
        `but the scaffold and the framework now declare ${JSON.stringify(declared)}. Run \`npm run build && npm run update:template-lockfiles\`.`,
    );
  }
}

async function runTypecheckIfAvailable(projectRoot, template) {
  const packageJsonPath = path.join(projectRoot, "package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  if (!packageJson?.scripts?.typecheck) {
    return;
  }
  runOrFail(`[template:${template}] npm run typecheck`, npmExecutable, [...npmPrefixArgs, "run", "typecheck"], projectRoot);
}

async function runPreviewSmoke(projectRoot, template, port) {
  const packageJsonPath = path.join(projectRoot, "package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const previewScript = packageJson?.scripts?.preview ? "preview" : packageJson?.scripts?.start ? "start" : null;
  if (!previewScript) {
    throw new Error("Missing preview/start script.");
  }

  console.log(`[template:${template}] preview on port ${port}`);
  const child = spawn(npmExecutable, [...npmPrefixArgs, "run", previewScript, "--", "--port", String(port)], {
    cwd: projectRoot,
    env: templateTestEnvironment,
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
    detached: process.platform !== "win32",
  });

  const logs = [];
  let spawnError;
  const appendLog = (chunk) => {
    const text = chunk?.toString?.() ?? "";
    if (text) {
      logs.push(text);
      if (logs.length > 100) {
        logs.shift();
      }
    }
  };

  child.stdout.on("data", appendLog);
  child.stderr.on("data", appendLog);
  child.on("error", (error) => {
    spawnError = error;
    appendLog(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  });

  try {
    const ready = await waitForHttpReady(`http://127.0.0.1:${port}/`, 120_000, child, () => spawnError);
    if (!ready) {
      throw new Error(`Preview server did not become ready. Logs:\n${logs.join("")}`);
    }
    if (template === "default") {
      await assertPrecompressedAssets(projectRoot, port);
    }
  } catch (error) {
    const detail = logs.join("");
    if (detail && error instanceof Error && !error.message.includes("Logs:")) {
      throw new Error(`${error.message}\nLogs:\n${detail}`, { cause: error });
    }
    throw error;
  } finally {
    await stopProcessTree(child);
  }
}

/**
 * `resux start` used to answer with the plain file where Nitro's own server answers with the precompressed copy the
 * build wrote, so `npm run start` sent the runtime chunk as 185,878 B where a deploy sent 50,468. The headers are
 * asserted here, in the template check, because this is where a built app and a running server exist together; the
 * negotiation itself is unit-tested in tests/precompressed-asset-negotiation.test.ts, which must not install
 * anything because Production Quality Gates runs it.
 */
async function assertPrecompressedAssets(projectRoot, port) {
  const publicDir = path.join(projectRoot, ".output", "public");
  const chunkDir = path.join(publicDir, "__resux", "chunks");
  const chunk = (await readdir(chunkDir)).find((name) => name.startsWith("runtime-client-") && name.endsWith(".mjs"));
  if (!chunk) {
    throw new Error("The default template's build wrote no runtime-client chunk to assert on.");
  }
  const sizes = async (file) => (await stat(file)).size;
  const plainSize = await sizes(path.join(chunkDir, chunk));
  const brotliSize = await sizes(path.join(chunkDir, `${chunk}.br`));
  const gzipSize = await sizes(path.join(chunkDir, `${chunk}.gz`));

  const fetch = (pathname, headers) =>
    new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: pathname, headers }, (response) => {
        const chunks = [];
        response.on("data", (data) => chunks.push(data));
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
      });
      req.on("error", reject);
      req.end();
    });

  const brotli = await fetch(`/__resux/chunks/${chunk}`, { "accept-encoding": "gzip, deflate, br" });
  if (brotli.headers["content-encoding"] !== "br") {
    throw new Error(`The chunk answered without content-encoding: br (got ${String(brotli.headers["content-encoding"])}).`);
  }
  if (brotli.body.length !== brotliSize) {
    throw new Error(`The brotli response was ${brotli.body.length} B, the .br copy on disk is ${brotliSize} B.`);
  }
  if (!/accept-encoding/i.test(String(brotli.headers.vary))) {
    throw new Error("The encoded response carries no vary: Accept-Encoding.");
  }

  // The gzip fallback is the path a client that cannot take brotli actually uses, and it was covered only by the unit
  // test after the server assertions moved here. One more request against the server this check already starts covers
  // it end to end; the .gz copy is written by the same build that wrote the .br copy.
  const gzip = await fetch(`/__resux/chunks/${chunk}`, { "accept-encoding": "gzip" });
  if (gzip.headers["content-encoding"] !== "gzip") {
    throw new Error(`A client that accepts only gzip was answered with content-encoding ${String(gzip.headers["content-encoding"])}.`);
  }
  if (gzip.body.length !== gzipSize) {
    throw new Error(`The gzip response was ${gzip.body.length} B, the .gz copy on disk is ${gzipSize} B.`);
  }

  const plain = await fetch(`/__resux/chunks/${chunk}`, { "accept-encoding": "identity" });
  if (plain.headers["content-encoding"] !== undefined) {
    throw new Error("A client that accepts no encoding was served an encoded body.");
  }
  if (plain.body.length !== plainSize) {
    throw new Error(`The plain response was ${plain.body.length} B, the chunk on disk is ${plainSize} B.`);
  }

  // A quality of zero is a refusal, not a preference: the client has said it cannot decode brotli, so an encoded body
  // would be one it cannot read. The unit test pins the header parsing; this pins what the running server does with it.
  const refused = await fetch(`/__resux/chunks/${chunk}`, { "accept-encoding": "br;q=0" });
  if (refused.headers["content-encoding"] !== undefined || refused.body.length !== plainSize) {
    throw new Error(
      `A client that refuses brotli (br;q=0) was answered with content-encoding ${String(refused.headers["content-encoding"])} and ${refused.body.length} B.`,
    );
  }

  const ranged = await fetch(`/__resux/chunks/${chunk}`, { "accept-encoding": "br", range: "bytes=0-3" });
  if (ranged.headers["content-encoding"] !== undefined || ranged.status !== 200) {
    throw new Error(`A ranged request was answered ${ranged.status} with content-encoding ${String(ranged.headers["content-encoding"])}.`);
  }

  const css = await fetch("/styles.css", { "accept-encoding": "br" });
  if (css.headers["content-encoding"] !== "br") {
    throw new Error("styles.css answered without content-encoding: br.");
  }
  console.log(`[template:default] precompressed assets ok (chunk ${plainSize} B, brotli ${brotliSize} B, gzip ${gzipSize} B)`);
}

async function waitForHttpReady(url, timeoutMs, child, getSpawnError) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const spawnError = getSpawnError();
    if (spawnError) {
      throw new Error(`Preview process failed to start: ${spawnError.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Preview process exited before becoming ready (code ${child.exitCode ?? "none"}, signal ${child.signalCode ?? "none"}).`,
      );
    }

    try {
      const response = await fetch(url);
      if (response.status >= 200 && response.status < 500) {
        return true;
      }
    } catch {
      // Keep polling.
    }
    await sleep(1000);
  }
  return false;
}

async function getAvailablePort() {
  const server = createServer();
  server.unref();

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    await closeServer(server);
    throw new Error("Unable to allocate a local preview port.");
  }

  const port = address.port;
  await closeServer(server);
  return port;
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

async function assertGeneratedArtifacts(projectRoot, template) {
  const requiredFiles = [
    path.join(projectRoot, ".resux", "app.mjs"),
    path.join(projectRoot, ".resux", "routes.mjs"),
    path.join(projectRoot, ".resux", "plugins.mjs"),
    path.join(projectRoot, ".resux", "middleware.mjs"),
    path.join(projectRoot, ".resux", "components.mjs"),
    path.join(projectRoot, ".resux", "imports.mjs"),
    path.join(projectRoot, ".resux", "resux.d.ts"),
    path.join(projectRoot, ".resux", "imports.d.ts"),
    path.join(projectRoot, ".resux", "components.d.ts"),
    path.join(projectRoot, ".resux", "server-routes.d.ts"),
    path.join(projectRoot, ".resux", "client", "runtime-client.mjs"),
    path.join(projectRoot, ".output"),
  ];

  for (const filePath of requiredFiles) {
    if (!existsSync(filePath)) {
      throw new Error(`Missing generated artifact: ${path.relative(projectRoot, filePath)}`);
    }
  }

  const runtimeSource = await readFile(path.join(projectRoot, ".resux", "client", "runtime-client.mjs"), "utf8");
  if (/hydrate/i.test(runtimeSource)) {
    throw new Error("Hydration-like runtime marker found in runtime-client.mjs.");
  }

  if (template === "package-compatibility" || template === "full") {
    const pagePath = path.join(projectRoot, "pages", "package-tests", "index.vue");
    if (!existsSync(pagePath)) {
      throw new Error("Missing package compatibility page scaffold.");
    }
  }

  const requiredStarterFiles = [
    "package.json",
    "resux.config.ts",
    "tsconfig.json",
    ".gitignore",
    ".npmrc",
    ".env.example",
    "app.vue",
    "env.d.ts",
    "pages/index.vue",
    "layouts/default.vue",
    "assets/css/main.css",
    "public/favicon.svg",
    "types/app.d.ts",
  ];

  for (const relativePath of requiredStarterFiles) {
    const absolutePath = path.join(projectRoot, relativePath);
    if (!existsSync(absolutePath)) {
      throw new Error(`Missing required starter file: ${relativePath}`);
    }
  }
}

async function stopProcessTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (process.platform === "win32") {
    // Resolved from SystemRoot rather than by name: a bare "taskkill" is looked up on PATH, and PATH is inherited from
    // whatever started the run, so a file placed earlier on it could run instead.
    const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
    const taskkill = path.join(systemRoot, "System32", "taskkill.exe");
    spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    await waitForProcessExit(child, 5_000);
    return;
  }

  signalProcessGroup(child, "SIGTERM");
  if (await waitForProcessExit(child, 5_000)) {
    return;
  }

  signalProcessGroup(child, "SIGKILL");
  await waitForProcessExit(child, 5_000);
}

function signalProcessGroup(child, signal) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  try {
    process.kill(-child.pid, signal);
    return;
  } catch {
    // Fall back to signalling only the direct child.
  }

  try {
    child.kill(signal);
  } catch {
    // The process may already have exited.
  }
}

function waitForProcessExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("close", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);

    child.once("exit", onExit);
    child.once("close", onExit);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
