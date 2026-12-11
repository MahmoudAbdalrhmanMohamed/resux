// Browser test for the `?t=<revision>` cache-busting the client runtime uses to reload an edited module during a dev
// update. `appendImportRevision` appends that query to the module URL, and the whole dev-update path depends on the
// browser fetching the new text for it.
//
// Only a real browser can answer this. The test runner's module loader answers a re-import of the same path with the
// module it already has, query or not, so a unit test of the runtime's dev update cannot see the new text and passes or
// fails for the wrong reason. Measured here instead: a local server rewrites the module between two imports.
//
// The negative cases make the positive ones mean something: the same URL imported twice around a rewrite keeps the old
// text, because a document's module map answers a URL it already has. The changed query is what buys a new instance, and
// that is exactly what `appendImportRevision` is for.
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
if (!chromePath) {
  // Nothing has run, so nothing here is a verdict on the code.
  console.error("[browser] setup failed at browser: no check ran, so nothing here is a verdict on the code.");
  console.error("No Chrome or Chromium found. Set CHROME_BIN to the browser binary these checks should use.");
  process.exit(78);
}

const { chromium } = await import(process.env.RESUX_PLAYWRIGHT_CORE ?? "playwright-core");

const projectDir = await mkdtemp(path.join(os.tmpdir(), "resux-import-cache-"));
const modulePath = path.join(projectDir, "edited.mjs");
const secondModulePath = path.join(projectDir, "other.mjs");
const writeModule = (file, version) => writeFile(file, `export const version = ${JSON.stringify(version)};\n`, "utf8");
await writeModule(modulePath, "first");
await writeModule(secondModulePath, "first");

// The page does the imports the runtime does, so the browser's own module map is what is under test.
const driverPage = `<!doctype html><html><body><script type="module">
window.__RESULT__ = "pending";
const importVersion = async (url) => (await import(url)).version;
try {
  const bustedFirst = await importVersion("/edited.mjs?t=1");
  const sameUrlFirst = await importVersion("/edited.mjs?t=1");
  const plainFirst = await importVersion("/edited.mjs");
  const otherFirst = await importVersion("/other.mjs?t=1");
  await fetch("/rewrite", { cache: "no-store" });
  const bustedSecond = await importVersion("/edited.mjs?t=2");
  const sameUrlSecond = await importVersion("/edited.mjs?t=1");
  const plainSecond = await importVersion("/edited.mjs");
  const otherSecond = await importVersion("/other.mjs?t=2");
  window.__RESULT__ = { bustedFirst, bustedSecond, sameUrlFirst, sameUrlSecond, plainFirst, plainSecond, otherFirst, otherSecond };
} catch (error) {
  window.__RESULT__ = "error: " + (error && error.message);
}
</script></body></html>`;

const server = createServer(async (request, response) => {
  const url = request.url ?? "/";
  if (url === "/rewrite") {
    await writeModule(modulePath, "second");
    await writeModule(secondModulePath, "second");
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("rewritten");
    return;
  }
  if (url.startsWith("/edited.mjs") || url.startsWith("/other.mjs")) {
    // A long max-age keeps the fixture realistic; what the check turns on is the module map, not the HTTP cache, so a
    // header change here would not move the result either way.
    const { readFile } = await import("node:fs/promises");
    const file = url.startsWith("/edited.mjs") ? modulePath : secondModulePath;
    response.writeHead(200, { "content-type": "text/javascript", "cache-control": "max-age=3600" });
    response.end(await readFile(file, "utf8"));
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end(driverPage);
});

let browser;
let failed = false;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    failed = true;
    console.error(`FAIL ${label}: expected ${e}, got ${a}`);
  } else {
    console.log(`ok   ${label}`);
  }
};

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  browser = await chromium.launch({ executablePath: chromePath, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.__RESULT__ !== "pending", null, { timeout: 15_000 });
  const result = await page.evaluate(() => window.__RESULT__);

  if (typeof result === "string") {
    failed = true;
    console.error(`FAIL the driver page did not finish: ${result}`);
  } else {
    check("a changed query fetches the edited module", [result.bustedFirst, result.bustedSecond], ["first", "second"]);
    check("a changed query on a second module does the same", [result.otherFirst, result.otherSecond], ["first", "second"]);
    // Negative cases: an unchanged URL keeps the instance the document already has, so the cases above are not passing
    // for free. Mutation that proves it: import the second time with the first case's query and the first check fails
    // with ["first","first"].
    check("the same query keeps the module it already had", [result.sameUrlFirst, result.sameUrlSecond], ["first", "first"]);
    check("no query at all keeps the module it already had", [result.plainFirst, result.plainSecond], ["first", "first"]);
  }
} finally {
  await browser?.close();
  server.close();
  await rm(projectDir, { recursive: true, force: true });
}

if (failed) {
  console.error("import cache-busting: failed");
  process.exit(1);
}
console.log("import cache-busting: ok");
