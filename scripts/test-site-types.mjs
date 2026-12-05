// Builds the 12-route "site types" fixture (tests/apps/site-types) against the packed framework, serves it,
// and checks what the server sends for each route. It exercises useResuxImage/ResuxImg, useAsyncData and the
// resux:i18n module together. Run `npm run build` first.
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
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
  const pkgPath = path.join(app, "package.json");
  const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
  pkg.dependencies.resuxjs = `file:${tarball.replaceAll("\\", "/")}`;
  await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  run("npm install", npm, npmArgs(["install", "--no-audit", "--no-fund", "--package-lock=false", "--legacy-peer-deps"]));
  run("npm run build", npm, npmArgs(["run", "build"]));

  const port = await freePort();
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
