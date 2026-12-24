// Builds the 12-route "site types" fixture (tests/apps/site-types) against the packed framework, serves it,
// and checks what the server sends for each route. It exercises useResuxImage/ResuxImg, useAsyncData and the
// resux:i18n module together. Run `npm run build` first.
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

const repoRoot = process.cwd();
const fixtureRoot = path.join(repoRoot, "tests", "apps", "site-types");
const env = {
  ...process.env,
  RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-site-types-verification-secret-not-for-production",
};
// Run npm through the node binary and the npm CLI that launched this script, so no PATH lookup is involved.
const npmCli = process.env.npm_execpath;
if (!npmCli) {
  console.error("Run this script through `npm run test:site-types` so npm_execpath is set.");
  process.exit(1);
}
const npm = process.execPath;
const npmArgs = (args) => [npmCli, ...args];

if (!existsSync(path.join(repoRoot, "dist"))) {
  console.error("Missing dist. Run `npm run build` before the site-types check.");
  process.exit(1);
}

const pack = spawnSync(npm, npmArgs(["pack"]), { cwd: repoRoot, env, encoding: "utf8" });
if (pack.status !== 0) {
  process.stderr.write(`${pack.stderr}${pack.stdout}`);
  process.exit(pack.status ?? 1);
}
const tarball = path.resolve(repoRoot, pack.stdout.split(/\r?\n/).map((l) => l.trim()).findLast(Boolean));
const work = await mkdtemp(path.join(os.tmpdir(), "resux-site-types-"));
const app = path.join(work, "app");
const failures = [];
let server;

try {
  await cp(fixtureRoot, app, { recursive: true });
  // The port comes before the build: the app states its own origin, which is what the media endpoints resolve a
  // same-origin source against. Serving a production build on loopback without it is a shape a deployment does not
  // have, and it used to pass only because the loopback carve-out was open.
  const port = await freePort();
  const configPath = path.join(app, "resux.config.ts");
  const configSource = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    configSource.replace(/export default (defineResuxConfig\(\s*)?\{/, (match, wrapper) =>
      `export default ${wrapper ?? ""}{\n  siteUrl: ${JSON.stringify(`http://127.0.0.1:${port}`)},`),
    "utf8",
  );

  const cliEntry = installFromTarball(app, tarball);
  run("resux build", process.execPath, [cliEntry, "build"]);
  server = spawn(process.execPath, [path.join(app, ".output", "server", "index.mjs")], {
    cwd: app,
    env: { ...env, PORT: String(port), NODE_ENV: "production" },
    stdio: "ignore",
  });
  const base = `http://127.0.0.1:${port}`;
  await waitReady(`${base}/`);

  const routes = ["/", "/blog", "/docs", "/shop", "/dashboard", "/landing", "/portfolio", "/news", "/auth", "/i18n", "/chat", "/admin"];
  const results = await Promise.all(routes.map(async (route) => {
    const res = await fetch(base + route);
    return [route, res.status, await res.text()];
  }));
  const pages = new Map();
  for (const [route, status, html] of results) {
    pages.set(route, html);
    check(status === 200, `${route} returns 200 (got ${status})`);
    console.log(`${route} raw=${Buffer.byteLength(html)} gzip=${gzipSync(html).length} inline_js=${inlineScriptBytes(html)} external_scripts=${externalScripts(html)}`);
  }

  // Framework APIs: ResuxImg, useAsyncData, resux:i18n.
  check(/<img[^>]+ srcset="[^"]*480w[^"]*1200w/.test(pages.get("/blog")), "/blog ResuxImg renders a srcset with the 480 and 1200 widths");
  check(/<img[^>]+ srcset="[^"]*480w[^"]*1200w/.test(pages.get("/portfolio")), "/portfolio ResuxImg renders a native srcset");
  // loading="lazy" images are loaded by the browser: no runtime script and no inline bootstrap on a page with no interaction.
  check(!pages.get("/portfolio").includes("data-rx-lazy"), "/portfolio images carry no runtime lazy attributes");
  check(inlineScriptBytes(pages.get("/portfolio")) === 0 && externalScripts(pages.get("/portfolio")) === 0, "/portfolio ships 0 B of JavaScript");
  // A disclosure the browser can do natively (details/summary) costs nothing: no bootstrap, no payload, no runtime.
  check(/<details>/.test(pages.get("/blog")), "/blog renders its disclosure as native details/summary");
  check(!pages.get("/blog").includes("data-resux-img"), "/blog images carry no runtime image attributes");
  check(!/<script/i.test(pages.get("/blog")), "/blog ships no script tags at all");
  check(pages.get("/news").includes("Failed to load") === false && /<article class="card"/.test(pages.get("/news")), "/news renders useAsyncData rows on the server");
  check(/<tr[ >]/.test(pages.get("/admin")), "/admin renders useAsyncData rows on the server");
  const ar = await (await fetch(`${base}/ar/i18n`)).text();
  check(/<html[^>]+dir="rtl"/.test(ar) && /<html[^>]+lang="ar"/.test(ar), "/ar/i18n is lang=ar dir=rtl");
  check(ar.includes("صفحة الترجمة"), "/ar/i18n renders the Arabic messages");
  check(/href="\/i18n"/.test(ar), "/ar/i18n switchLocalePath('en') links to /i18n");
  check(/href="\/ar\/i18n"/.test(pages.get("/i18n")), "/i18n switchLocalePath('ar') links to /ar/i18n");
  check(pages.get("/i18n").includes("Current locale: en"), "/i18n renders the default locale messages");

  // Guard for the table-row fix: a v-for over table rows must not be wrapped in an element the HTML parser
  // removes from the table.
  const admin = pages.get("/admin");
  check(!/<(?:tbody|thead|tfoot|table|tr)(?:\s[^>]*)?>\s*<span data-rx-block/i.test(admin),
    "/admin v-for rows are not wrapped in a <span> inside <tbody> (table rows never re-render in the browser)");
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  if (server?.exitCode === null) server.kill("SIGTERM");
  await rm(tarball, { force: true });
  if (failures.length === 0) await rm(work, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\nSite types check failed (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  console.error(`Workspace kept at ${work}`);
  process.exitCode = 1;
} else {
  console.log("\nSite types check passed.");
}

function check(ok, message) {
  if (!ok) failures.push(message);
}

function run(label, command, args) {
  const r = spawnSync(command, args, { cwd: app, env, stdio: "inherit", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${label} failed with code ${r.status ?? "unknown"}`);
}

function inlineScriptBytes(html) {
  let total = 0;
  for (const m of html.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/type="(?:application\/json|application\/ld\+json)"/.test(m[1])) continue;
    total += Buffer.byteLength(m[2]);
  }
  return total;
}

function externalScripts(html) {
  return [...html.matchAll(/<script[^>]*\ssrc="[^"]*runtime-client[^"]*"/g)].length;
}

/**
 * Installs the packed framework into the app without a registry round trip, and returns its CLI entry.
 *
 * A fresh `npm install` resolves the whole tree again against the live registry, so someone else's publish can redden
 * this check: on 2026-12-17 vue-tsc 3.4.3 resolved within five minutes of its own publish, while the
 * @vue/language-core 3.4.3 it depends on was still missing from the registry, and Production Quality Gates failed with
 * ETARGET and then a 404 on the tarball. The framework is unpacked from the tarball `npm pack` just wrote and every
 * other package is symlinked out of the repo's node_modules, which package-lock.json already pinned - the mechanism
 * scripts/browser-harness.mjs uses since #777, and it needs no network at all.
 *
 * The build runs the CLI directly rather than `npm run build`, because without an install there is no node_modules/.bin
 * for the script to find.
 */
/**
 * tar by absolute path, never by name. A bare "tar" is resolved through PATH, which a caller can write to, and Sonar
 * rates that as a vulnerability on new code (javascript:S4036) - it flagged exactly this call. The fixed locations cover
 * the runners and the usual Linux and macOS layouts, and a machine with none of them says so instead of picking up
 * whatever PATH happens to offer.
 */
function resolveTar() {
  const candidates = ["/usr/bin/tar", "/bin/tar", "/usr/local/bin/tar", "C:\\Windows\\System32\\tar.exe"];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`No tar at any of ${candidates.join(", ")}; the site-types check needs one to unpack the framework.`);
  return found;
}

function installFromTarball(projectRoot, tarballPath) {
  const modules = path.join(projectRoot, "node_modules");
  const target = path.join(modules, "resuxjs");
  mkdirSync(target, { recursive: true });
  const unpacked = spawnSync(resolveTar(), ["-xzf", tarballPath, "-C", target, "--strip-components=1"], { encoding: "utf8" });
  if (unpacked.status !== 0) {
    throw new Error(`unpacking ${path.basename(tarballPath)} failed\n${unpacked.stdout ?? ""}${unpacked.stderr ?? ""}`);
  }
  const repoModules = path.join(repoRoot, "node_modules");
  for (const name of readdirSync(repoModules)) {
    if (name === "resuxjs" || name.startsWith(".")) continue;
    const destination = path.join(modules, name);
    if (!existsSync(destination)) symlinkSync(path.join(repoModules, name), destination, "dir");
  }
  const cliEntry = path.join(target, "dist", "bin.js");
  if (!existsSync(cliEntry)) throw new Error("the unpacked framework has no dist/bin.js");
  return cliEntry;
}

async function waitReady(url, deadline = Date.now() + 60_000) {
  const ready = await fetch(url).then((res) => res.status < 500, () => false);
  if (ready) return;
  if (Date.now() > deadline) throw new Error("Fixture server did not become ready.");
  await new Promise((r) => setTimeout(r, 500));
  return waitReady(url, deadline);
}

async function freePort() {
  const s = createServer();
  await new Promise((resolve, reject) => {
    s.once("error", reject);
    s.listen(0, "127.0.0.1", resolve);
  });
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}
