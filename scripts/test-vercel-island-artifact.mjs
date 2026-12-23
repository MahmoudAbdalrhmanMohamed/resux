// Serves a built Vercel function the way the host does - from a copy whose own node_modules is the only resolution root -
// and fails when an island is served unrendered.
//
// The failure this exists for: the island's SSR chunk imports the framework's renderer, the render path reaches Vue's
// package entry in CommonJS form, and Vue's full build requires @vue/compiler-dom at load, which the deploy strips as
// build-only. In place the island renders anyway, because Node walks up into the app's node_modules and finds a compiler
// there; copied out it does not. A check that runs in place is therefore not a check: this script copies the function,
// refuses to run when an ancestor node_modules could be borrowed, and reports the in-place result next to the isolated
// one so borrowed resolution is visible rather than green.
//
// The app is a fixture in this repo, not something generated here, so the probe cannot drift: tests/apps/vercel-island-
// artifact. It carries an island that imports resuxjs/ui (the shape that failed), an island that imports only vue, and a
// page that imports a deep vue path (the shape a string-keyed vue alias mangles).
//
//   node scripts/test-vercel-island-artifact.mjs                    # build the fixture and check it
//   node scripts/test-vercel-island-artifact.mjs --app <built-app>   # check an app that is already built
//
// Needs `npm run build` for the packed framework. No browser.
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { borrowedResolutionRoot } from "./vercel-artifact-borrowed-root.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? fallback : argv[index + 1];
};
const list = (name, fallback) => {
  const value = flag(name, "");
  return value ? value.split(",").map((item) => item.trim()).filter(Boolean) : fallback;
};

const repoRoot = path.resolve(import.meta.dirname, "..");
const fixtureRoot = path.join(repoRoot, "tests", "apps", "vercel-island-artifact");
const givenApp = flag("app", "");
const routes = list("routes", ["/", "/lab-checkout", "/lab-store", "/deep-vue"]);
const islandRoutes = list("island-routes", ["/lab-checkout", "/lab-store"]);
const missingRoute = flag("missing-route", "/__resux/not-a-route");
const secret = "resux-artifact-measurement-secret-0123456789";
const failures = [];

const budgets = JSON.parse(await readFile(path.join(repoRoot, "deploy-artifact-budget.json"), "utf8"));
// Where the isolated copy is made. A test points this at a directory of its own so the refusal below can be driven with
// a planted ancestor node_modules; CI leaves it unset and uses the system temp directory.
const isolationBase = path.resolve(process.env.RESUX_ARTIFACT_TMP ?? os.tmpdir());
// Refused before any build work: the copy lands under this base, so a node_modules in the base (or above it) would be an
// ancestor of the copy, and every result below would be the borrowed green this check exists to catch.
assertNoBorrowedRoot(path.join(isolationBase, "isolation-probe"));

if (!existsSync(path.join(repoRoot, "dist", "bin.js"))) {
  console.error("[vercel-artifact] missing dist/bin.js. Run `npm run build` first.");
  process.exit(2);
}

/**
 * A tool by absolute path from a fixed set of directories: PATH is whatever the caller's shell made it, and this check
 * runs `npm pack` and `tar` on the framework's own tarball.
 */
// /usr/local/bin is deliberately absent: on Intel macOS Homebrew owns it as the installing user and it is searched before
// /usr/bin, so a planted tar or gzip would still win there. The CI runner has tar, gzip and npm in /usr/bin and the node
// directory. dirname(process.execPath) stays because node has to be findable, and under a version manager that directory
// is itself user-writable - so the narrowing is partial by necessity, not by oversight.
const FIXED_TOOL_DIRS = [path.dirname(process.execPath), "/usr/bin", "/bin"];

function fixedTool(name) {
  for (const dir of FIXED_TOOL_DIRS) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  console.error(`[vercel-artifact] ${name} was not found in a fixed directory (${FIXED_TOOL_DIRS.join(", ")}); this check does not search PATH.`);
  process.exit(2);
}

/**
 * The environment a child gets. PATH is fixed rather than inherited: this check runs the framework's own build and a
 * packer, and an inherited PATH is whatever the caller's shell made it - a directory the user can write to, searched
 * ahead of the real tool. The same reasoning as fixedTool, applied to the children it does not launch by absolute path.
 */
function fixedEnv(extra = {}) {
  const env = { ...process.env };
  // Not inherited wholesale. NODE_OPTIONS can change how the child resolves modules, which is the borrowing this script
  // exists to prevent, and the npm_config_* family can point a package manager somewhere else. Everything else stays,
  // because the build genuinely needs it.
  delete env.NODE_OPTIONS;
  for (const name of Object.keys(env)) {
    if (name.toLowerCase().startsWith("npm_config_")) delete env[name];
  }
  return { ...env, PATH: FIXED_TOOL_DIRS.join(path.delimiter), ...extra };
}

/** Copy the fixture, install the packed framework the way a project does, and build it for Vercel. */
async function buildFixture() {
  const packed = spawnSync(fixedTool("npm"), ["pack", "--silent"], { cwd: repoRoot, encoding: "utf8", env: fixedEnv() });
  if (packed.status !== 0) throw new Error(`npm pack failed:\n${packed.stderr ?? ""}${packed.stdout ?? ""}`);
  const tarballName = (packed.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).findLast(Boolean);
  const tarball = path.resolve(repoRoot, tarballName ?? "");
  if (!tarballName || !existsSync(tarball)) throw new Error(`npm pack wrote no tarball (read "${tarballName ?? ""}")`);

  const workspace = await mkdtemp(path.join(os.tmpdir(), "resux-vercel-fixture-"));
  const appRoot = path.join(workspace, "app");
  try {
    await cp(fixtureRoot, appRoot, { recursive: true });
    const modules = path.join(appRoot, "node_modules");
    const target = path.join(modules, "resuxjs");
    await mkdir(target, { recursive: true });
    const unpacked = spawnSync(fixedTool("tar"), ["-xzf", tarball, "-C", target, "--strip-components=1"], { encoding: "utf8", env: fixedEnv() });
    if (unpacked.status !== 0) throw new Error(`unpacking the tarball failed:\n${unpacked.stderr ?? ""}`);
    for (const name of await readdir(path.join(repoRoot, "node_modules"))) {
      if (name === "resuxjs" || name.startsWith(".")) continue;
      const destination = path.join(modules, name);
      if (!existsSync(destination)) await symlink(path.join(repoRoot, "node_modules", name), destination, "dir");
    }
    const built = spawnSync(process.execPath, [path.join(target, "dist", "bin.js"), "build"], {
      cwd: appRoot,
      encoding: "utf8",
      env: fixedEnv({ RESUX_HALAL_REPORT_SIGNING_SECRET: secret }),
    });
    if (built.status !== 0) {
      const exit = built.status ?? built.signal ?? "no status";
      const streams = `${built.stderr ?? ""}${built.stdout ?? ""}`.trim();
      throw new Error(
        streams.length > 0
          ? `the fixture build exited ${exit} (a deep vue path in a page fails here when the vue alias is not exact-match):\n${streams}`
          : `the fixture build exited ${exit} and said nothing on stdout or stderr, so this log does not carry the reason`,
      );
    }
    return { appRoot, workspace, tarball };
  } catch (error) {
    await rm(tarball, { force: true });
    await rm(workspace, { recursive: true, force: true });
    throw error;
  }
}

/** The client bytes a page that uses a ui component ships, measured the way the other budgets are. */
async function clientBytes(appRoot) {
  const clientDir = path.join(appRoot, ".resux", "client");
  let raw = 0;
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        raw += (await stat(full)).size;
        if (entry.name.endsWith(".mjs")) files.push(full);
      }
    }
  };
  await walk(clientDir);
  const chunks = [];
  for (const file of files) chunks.push(await readFile(file));
  const gzip = spawnSync(fixedTool("gzip"), ["-9", "-c"], { input: Buffer.concat(chunks), env: fixedEnv() });
  if (gzip.status !== 0) throw new Error("gzip failed; it is needed to measure the client budget");
  return { raw, gzip: gzip.stdout.length };
}

const functionRootOf = async (appRoot) => {
  const functionsRoot = path.join(appRoot, ".vercel", "output", "functions");
  if (!existsSync(functionsRoot)) throw new Error(`${appRoot} has no .vercel/output/functions`);
  const candidates = [];
  for (const entry of await readdir(functionsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith(".func")) continue;
    const root = path.join(functionsRoot, entry.name);
    if (existsSync(path.join(root, ".resux", "server-bundle"))) candidates.push(root);
  }
  if (candidates.length === 0) throw new Error("no function carries .resux/server-bundle");
  return candidates.find((root) => root.includes("[...].func")) ?? candidates[0];
};

/**
 * The copy must not be able to borrow a resolution root. Node walks every ancestor directory, so an ancestor
 * node_modules would make the check green for the wrong reason - the false green this script exists to stop. The walk
 * itself lives in vercel-artifact-borrowed-root.mjs so a test can drive it; this turns a hit into a refusal.
 */
function assertNoBorrowedRoot(from) {
  const borrowed = borrowedResolutionRoot(from);
  if (borrowed) {
    console.error(`[vercel-artifact] refusing to run: ${path.join(borrowed, "node_modules")} is an ancestor of the copy, so resolution would be borrowed`);
    process.exit(2);
  }
}

const launcher = `import http from "node:http";
import { pathToFileURL } from "node:url";
const handler = (await import(pathToFileURL(process.cwd() + "/index.mjs").href)).default;
const server = http.createServer((req, res) => handler(req, res));
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  console.log("PORT " + port);
});
`;

async function serveAndRead(directory, label) {
  await writeFile(path.join(directory, "__launch.mjs"), launcher);
  const child = spawn(process.execPath, ["__launch.mjs"], {
    cwd: directory,
    env: fixedEnv({ NODE_ENV: "production", RESUX_HALAL_REPORT_SIGNING_SECRET: secret }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: the function did not start within 30 s\n${output}`)), 30_000);
    const onData = (chunk) => {
      output += String(chunk);
      const match = /PORT (\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`${label}: the function exited with ${code} before listening\n${output}`));
    });
  });
  const read = async (route) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { redirect: "manual" });
    return { status: response.status, body: await response.text() };
  };
  try {
    const results = [];
    for (const route of routes) results.push({ route, ...(await read(route)) });
    return { results, missing: await read(missingRoute), output };
  } finally {
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
  }
}

/** What the artifact can resolve on its own. Reported, not asserted: the render is what is asserted. */
function probeRequire(directory) {
  const probe = String.raw`try { require('vue'); console.log('ok') } catch (error) { console.log(error.code + ': ' + String(error.message).split('\n')[0]) }`;
  const child = spawnSync(process.execPath, ["-e", probe], {
    cwd: directory,
    env: fixedEnv({ NODE_ENV: "production" }),
    encoding: "utf8",
  });
  return `${child.stdout ?? ""}${child.stderr ?? ""}`.trim();
}

let workspace = null;
try {
  let appRoot;
  if (givenApp) {
    appRoot = path.resolve(givenApp);
  } else {
    const built = await buildFixture();
    appRoot = built.appRoot;
    workspace = built.workspace;
  }

  const functionRoot = await functionRootOf(appRoot);
  const bytes = await clientBytes(appRoot);
  if (bytes.gzip > budgets.clientGzipBytes) {
    failures.push(`client output is ${bytes.gzip} B gzip, budget ${budgets.clientGzipBytes} B`);
  }

  const temp = await mkdtemp(path.join(isolationBase, "resux-vercel-isolated-"));
  const isolated = path.join(temp, path.basename(functionRoot));
  try {
    assertNoBorrowedRoot(temp);
    await cp(functionRoot, isolated, { recursive: true });
    const isolatedRun = await serveAndRead(isolated, "isolated");
    for (const result of isolatedRun.results) {
      if (result.status !== 200) failures.push(`isolated: ${result.route} answered ${result.status}, expected 200`);
      if (/could not be rendered on the server/.test(result.body)) {
        failures.push(`isolated: ${result.route} served an island with "could not be rendered on the server"`);
      }
      if (islandRoutes.includes(result.route) && !/data-rx-vue-ssr/.test(result.body)) {
        failures.push(`isolated: ${result.route} has no data-rx-vue-ssr, so the island was not server rendered`);
      }
    }
    if (isolatedRun.missing.status !== 404) failures.push(`isolated: ${missingRoute} answered ${isolatedRun.missing.status}, expected 404`);

    // The same function, in the directory it was built in. Node can walk up into the app install from there, which is the
    // borrowed resolution that made this defect invisible. The difference between the two legs is the finding.
    let inPlace = null;
    try {
      const run = await serveAndRead(functionRoot, "in-place");
      inPlace = {
        rendered: run.results.filter((result) => islandRoutes.includes(result.route)).map((result) => `${result.route} ${/data-rx-vue-ssr/.test(result.body) ? "ssr" : "no-ssr"}`),
        statuses: run.results.map((result) => `${result.route} ${result.status}`),
      };
    } catch (error) {
      inPlace = { error: String(error.message ?? error).split("\n")[0] };
    }

    console.log(JSON.stringify({
      app: givenApp ? appRoot : "tests/apps/vercel-island-artifact",
      function: path.basename(functionRoot),
      client: { raw: bytes.raw, gzip: bytes.gzip, budgetGzip: budgets.clientGzipBytes },
      isolated: {
        routes: isolatedRun.results.map((result) => ({ route: result.route, status: result.status, ssr: /data-rx-vue-ssr/.test(result.body) })),
        missing: `${missingRoute} ${isolatedRun.missing.status}`,
        requireVue: probeRequire(isolated),
      },
      inPlace,
      failures,
    }, null, 2));
    if (inPlace?.rendered?.some((entry) => entry.endsWith("no-ssr")) && !failures.some((failure) => failure.includes("in place"))) {
      console.error("[vercel-artifact] note: an island renders in place and not from the copy. That difference is the defect.");
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
} catch (error) {
  // The whole message, not its first line: a failed fixture build throws with the compiler's own output attached, and
  // the first line alone drops the UNLOADABLE_DEPENDENCY this check exists to explain.
  failures.push(String(error.message ?? error));
} finally {
  if (workspace) await rm(workspace, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exitCode = 1;
}
