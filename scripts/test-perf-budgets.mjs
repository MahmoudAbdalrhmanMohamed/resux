// Measures what a visitor actually gets from the packed framework - not from a fixture built inside the test runner -
// and fails when the numbers the README and the docs quote regress.
//
// The ruler: `npm pack` of this checkout, installed into a scaffold the way a project installs it, built by the app's
// own CLI, served by the production server, loaded in headless Chrome. Bytes are deterministic on a pinned lockfile;
// the millisecond figures are printed for the record and never asserted, because they belong to the machine.
//
//   node scripts/test-perf-budgets.mjs          # report and check
//   node scripts/test-perf-budgets.mjs --json   # machine-readable
//
// Needs a build (`npm run build`), playwright-core and Chrome, like the other browser checks.
import { gzipSync, brotliCompressSync } from "node:zlib";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startBrowserApp } from "./browser-harness.mjs";
import { readToolchain, toolchainVerdict, toolchainWarning } from "./lib/perf-toolchain.mjs";

// The payload element's id comes from the runtime, not from a string copied here: the docs quote the bytes of that block
// beside the inline script, and a page that renamed the element would otherwise be measured as carrying none.
const { RESUX_PAYLOAD_DATA_ID } = await import(new URL("../dist/runtime/resume.js", import.meta.url).href);

// The caps live in one file, shared with tests/headline-budgets.test.ts: see its note for which measurement owns which.
const BUDGETS = JSON.parse(await readFile(new URL("../perf-budgets.json", import.meta.url), "utf8"));

const json = process.argv.includes("--json");
const runs = Math.max(3, Number(process.env.PERF_RUNS ?? 5));
/** 14900 -> "14,900", so a printed cap reads the way the file writes it. */
const thousands = (value) => value.toLocaleString("en-US");

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const files = {
  "pages/bench-counter.vue": [
    '<script setup lang="ts">',
    "const count = ref(0)",
    "const items = ref(Array.from({ length: 200 }, (_, i) => ({ id: i, name: 'item ' + i })))",
    "function inc() { count.value++ }",
    "</script>",
    "<template>",
    "  <main>",
    '    <button id="inc" @click="inc">{{ count }}</button>',
    '    <ul><li v-for="item in items" :key="item.id">{{ item.name }}</li></ul>',
    "  </main>",
    "</template>",
    "",
  ].join("\n"),
};

const inlineScripts = (html) =>
  [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map((match) => ({
    attrs: match[1].trim(),
    raw: Buffer.byteLength(match[2]),
    gzip: gzipSync(match[2]).length,
  }));

/** One cold load, then one click, counting every script response body. */
async function measureOnce(browser, url, selector) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const scripts = [];
  page.on("response", (response) => {
    if (response.request().resourceType() !== "script") return;
    scripts.push(
      response.body().then((body) => ({
        url: new URL(response.url()).pathname,
        raw: body.length,
        gzip: gzipSync(body).length,
        brotli: brotliCompressSync(body).length,
        encoding: response.headers()["content-encoding"] ?? "none",
      })),
    );
  });
  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(150);
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return { dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd };
  });
  const onLoad = await Promise.all(scripts);
  let click = null;
  if (selector && (await page.locator(selector).count())) {
    const before = onLoad.length;
    const clickMs = await page.evaluate(
      (sel) =>
        new Promise((resolve) => {
          const element = document.querySelector(sel);
          const start = performance.now();
          const observer = new MutationObserver(() => {
            observer.disconnect();
            resolve(performance.now() - start);
          });
          observer.observe(element, { childList: true, characterData: true, subtree: true });
          element.click();
        }),
      selector,
    );
    await page.waitForTimeout(500);
    const after = await Promise.all(scripts);
    click = { ms: clickMs, scripts: after.slice(before) };
  }
  await context.close();
  const sum = (list, key) => list.reduce((total, entry) => total + entry[key], 0);
  return {
    scripts: onLoad,
    jsRaw: sum(onLoad, "raw"),
    jsGzip: sum(onLoad, "gzip"),
    jsBrotli: sum(onLoad, "brotli"),
    dcl: timing.dcl,
    clickMs: click?.ms ?? null,
    clickScripts: click?.scripts.map((entry) => entry.url) ?? [],
    clickRaw: click ? sum(click.scripts, "raw") : 0,
    clickGzip: click ? sum(click.scripts, "gzip") : 0,
  };
}

async function measure(browser, url, selector) {
  await measureOnce(browser, url, selector); // warm the server
  const samples = [];
  for (let index = 0; index < runs; index++) samples.push(await measureOnce(browser, url, selector));
  const first = samples[0];
  return {
    runs,
    scriptCount: first.scripts.length,
    urls: first.scripts.map((entry) => entry.url),
    jsRaw: median(samples.map((sample) => sample.jsRaw)),
    jsGzip: median(samples.map((sample) => sample.jsGzip)),
    jsBrotli: median(samples.map((sample) => sample.jsBrotli)),
    dcl: median(samples.map((sample) => sample.dcl)),
    clickMs: first.clickMs === null ? null : median(samples.map((sample) => sample.clickMs)),
    clickScripts: first.clickScripts,
    clickRaw: first.clickRaw,
    clickGzip: first.clickGzip,
    encodings: [...new Set(first.scripts.map((entry) => entry.encoding))],
  };
}

const results = {};
const failures = [];
const check = (name, actual, ok, expected) => {
  if (!ok) failures.push(`${name}: measured ${actual}, expected ${expected}`);
};

// The default template: an island page and a page with no client work at all.
const app = await startBrowserApp({}, "about", { template: "default", projectName: "perf-default" });
try {
  const base = `http://127.0.0.1:${app.port}`;
  results.island = await measure(app.browser, `${base}/`, "button");
  results.plain = await measure(app.browser, `${base}/about`, null);

  const islandHtml = await (await fetch(`${base}/`)).text();
  results.islandInline = inlineScripts(islandHtml);
  const bootstrap = results.islandInline.find((entry) => entry.attrs.includes('type="module"'));
  results.bootstrapRaw = bootstrap?.raw ?? 0;
  results.bootstrapGzip = bootstrap?.gzip ?? 0;

  const aboutHtml = await (await fetch(`${base}/about`)).text();
  results.plainHtmlBytes = Buffer.byteLength(aboutHtml);
  results.plainScriptTags = (aboutHtml.match(/<script\b/g) ?? []).length;

  const chunkUrl = results.island.urls.find((url) => url.includes("/chunks/runtime-client"));
  if (!chunkUrl) throw new Error("the island page loaded no runtime chunk");
  const chunk = Buffer.from(await (await fetch(base + chunkUrl)).arrayBuffer());
  results.chunk = {
    raw: chunk.length,
    gzip: gzipSync(chunk).length,
    brotli: brotliCompressSync(chunk).length,
    encoding: (await fetch(base + chunkUrl)).headers.get("content-encoding") ?? "none",
  };
  // The same chunk as the build wrote it. `gzip` and `brotli` above are this process compressing the bytes the server
  // sent; these are the .gz and .br files resux build wrote beside the chunk, which is the figure README states and
  // what check:docs-numbers reads. They are two measurements of one file and they do not always agree to the byte, so
  // both are printed rather than one being presented as the other.
  const chunkFile = path.join(app.projectRoot, ".output", "public", "__resux", "chunks", path.basename(new URL(chunkUrl, base).pathname));
  results.chunkDisk = {
    gzip: existsSync(`${chunkFile}.gz`) ? statSync(`${chunkFile}.gz`).size : null,
    brotli: existsSync(`${chunkFile}.br`) ? statSync(`${chunkFile}.br`).size : null,
  };
} finally {
  await app.close();
}

// The minimal template with one resumable page: nothing at load, the runtime on the first click.
const minimal = await startBrowserApp(files, "bench-counter", { template: "minimal", projectName: "perf-minimal" });
try {
  const base = `http://127.0.0.1:${minimal.port}`;
  results.resume = await measure(minimal.browser, `${base}/bench-counter`, "#inc");
  const html = await (await fetch(`${base}/bench-counter`)).text();
  results.resumeInline = inlineScripts(html);
  const bootstrap = results.resumeInline.find((entry) => entry.attrs.includes('type="module"'));
  results.resumeBootstrapRaw = bootstrap?.raw ?? 0;
  results.resumeBootstrapGzip = bootstrap?.gzip ?? 0;
  const payload = html.match(new RegExp(`<script type="application/json" id="${RESUX_PAYLOAD_DATA_ID}">([\\s\\S]*?)</script>`));
  results.resumePayloadBytes = payload ? Buffer.byteLength(payload[1]) : 0;
} finally {
  await minimal.close();
}

// The numbers below are the caps. They were taken on this ruler at main 5388f38 (resuxjs 1.15.0): the caps sit about
// 1.5% above the measurement, so a feature that adds a few hundred bytes passes and a runtime that doubles does not.
// A cap that has to move is a size decision, reported with the measurement and the reason - never widened to get green.
check("client runtime chunk raw", results.chunk.raw, results.chunk.raw < BUDGETS.shippedChunkRawBytes, `< ${BUDGETS.shippedChunkRawBytes} B`);
check("client runtime chunk gzip", results.chunk.gzip, results.chunk.gzip < BUDGETS.shippedChunkGzipBytes, `< ${BUDGETS.shippedChunkGzipBytes} B`);
check("client runtime chunk brotli", results.chunk.brotli, results.chunk.brotli < BUDGETS.shippedChunkBrotliBytes, `< ${BUDGETS.shippedChunkBrotliBytes} B`);

// The island page is three files: the re-export shim, the runtime chunk and the island module. The docs quote "about
// 86 KB gzip in three files"; 90,000 leaves room without letting a fourth module or a second copy of Vue in.
check("island page script files", results.island.scriptCount, results.island.scriptCount === BUDGETS.islandPageFiles, `exactly ${BUDGETS.islandPageFiles}`);
check("island page gzip", results.island.jsGzip, results.island.jsGzip < BUDGETS.islandPageGzipBytes, `< ${BUDGETS.islandPageGzipBytes} B`);
check("island page raw", results.island.jsRaw, results.island.jsRaw < BUDGETS.islandPageRawBytes, `< ${BUDGETS.islandPageRawBytes} B`);

// The inline bootstrap is what a page carries before any interaction. It is budgeted at the inlineBootstrap caps in
// perf-budgets.json, 14,900 B raw / 5,280 B gzip, and the table below prints them from there rather than from a copy.
// in runtime-size-budget.json on a synthetic worst case; this is the real page, so it must sit inside the same caps.
check("island inline bootstrap raw", results.bootstrapRaw, results.bootstrapRaw > 0 && results.bootstrapRaw <= BUDGETS.inlineBootstrapRawBytes, `<= ${BUDGETS.inlineBootstrapRawBytes} B`);
check("island inline bootstrap gzip", results.bootstrapGzip, results.bootstrapGzip <= BUDGETS.inlineBootstrapGzipBytes, `<= ${BUDGETS.inlineBootstrapGzipBytes} B`);

// "A page with no client work requests no JavaScript" - the claim the whole resume story rests on.
check("plain page script tags", results.plainScriptTags, results.plainScriptTags === 0, "0");
check("plain page script requests", results.plain.scriptCount, results.plain.scriptCount === 0, "0");
check("plain page script bytes", results.plain.jsRaw, results.plain.jsRaw === 0, "0 B");

// A resumable page with no island fetches nothing at load and the runtime on the first interaction.
check("resumable page scripts at load", results.resume.scriptCount, results.resume.scriptCount === 0, "0");
check("resumable page inline bootstrap raw", results.resumeBootstrapRaw, results.resumeBootstrapRaw > 0 && results.resumeBootstrapRaw <= BUDGETS.inlineBootstrapRawBytes, `<= ${BUDGETS.inlineBootstrapRawBytes} B`);
check("resumable page inline bootstrap gzip", results.resumeBootstrapGzip, results.resumeBootstrapGzip > 0 && results.resumeBootstrapGzip <= BUDGETS.inlineBootstrapGzipBytes, `<= ${BUDGETS.inlineBootstrapGzipBytes} B`);
check("resumable page scripts after first click", results.resume.clickScripts.length, results.resume.clickScripts.length === BUDGETS.resumeClickFiles, `exactly ${BUDGETS.resumeClickFiles} (shim, runtime chunk, handler)`);
check("resumable page bytes after first click", results.resume.clickRaw, results.resume.clickRaw < BUDGETS.resumeClickRawBytes, `< ${BUDGETS.resumeClickRawBytes} B`);

const toolchain = readToolchain(fileURLToPath(new URL("..", import.meta.url)));

if (json) {
  // A machine reading this report needs the ruler as much as a person does, so the toolchain travels with the numbers.
  console.log(JSON.stringify({ node: process.version, toolchain, runs, results, failures }, null, 2));
} else {
  const rows = [
    // Beside the numbers, not in a footnote: a row measured on a different toolchain than the lockfile pins is a
    // different ruler, and the reader has to see which one produced the figures above it.
    ["toolchain", "vue / vite / lock vue / lock vite", `${toolchain.vue} / ${toolchain.vite} / ${toolchain.lockVue} / ${toolchain.lockVite}`, toolchainVerdict(toolchain)],
    // Every cap in this table is read from perf-budgets.json. It used to be typed here as well, so a raised cap printed
    // the old number beside a check that was using the new one - the report and the verdict disagreeing in one screen.
    ["client runtime chunk", "raw / gzip / brotli", `${results.chunk.raw} / ${results.chunk.gzip} / ${results.chunk.brotli}`, `< ${thousands(BUDGETS.shippedChunkRawBytes)} / ${thousands(BUDGETS.shippedChunkGzipBytes)} / ${thousands(BUDGETS.shippedChunkBrotliBytes)}`],
    ["client runtime chunk on disk", "gzip / brotli, README's ruler", `${results.chunkDisk.gzip ?? "n/a"} / ${results.chunkDisk.brotli ?? "n/a"}`, "the .gz and .br resux build wrote"],
    ["island page at load", "files / raw / gzip / brotli", `${results.island.scriptCount} / ${results.island.jsRaw} / ${results.island.jsGzip} / ${results.island.jsBrotli}`, `${BUDGETS.islandPageFiles} files, < ${thousands(BUDGETS.islandPageRawBytes)} / ${thousands(BUDGETS.islandPageGzipBytes)}`],
    ["island inline bootstrap", "raw / gzip", `${results.bootstrapRaw} / ${results.bootstrapGzip}`, `<= ${thousands(BUDGETS.inlineBootstrapRawBytes)} / ${thousands(BUDGETS.inlineBootstrapGzipBytes)}`],
    ["plain page", "script tags / requests / bytes", `${results.plainScriptTags} / ${results.plain.scriptCount} / ${results.plain.jsRaw}`, "0 / 0 / 0"],
    ["resumable page at load", "requests / inline raw / inline gzip / payload", `${results.resume.scriptCount} / ${results.resumeBootstrapRaw} / ${results.resumeBootstrapGzip} / ${results.resumePayloadBytes}`, `0 / <= ${thousands(BUDGETS.inlineBootstrapRawBytes)} / <= ${thousands(BUDGETS.inlineBootstrapGzipBytes)}`],
    ["resumable page, first click", "files / raw / gzip", `${results.resume.clickScripts.length} / ${results.resume.clickRaw} / ${results.resume.clickGzip}`, `${BUDGETS.resumeClickFiles} files, < ${thousands(BUDGETS.resumeClickRawBytes)}`],
    ["time to first effect (not asserted)", "island click / resume click, ms", `${results.island.clickMs.toFixed(1)} / ${results.resume.clickMs.toFixed(1)}`, "machine-specific"],
  ];
  console.log(`\nresux perf budgets: Node ${process.version}, median of ${runs} cold loads\n`);
  for (const [surface, what, measured, cap] of rows) {
    console.log(`${surface.padEnd(34)} ${what.padEnd(36)} ${measured.padEnd(28)} ${cap}`);
  }
  console.log(`\nserver encoding on load: ${results.island.encodings.join(", ") || "none"}; chunk served as ${results.chunk.encoding}`);
  console.log("chunk gzip and brotli on the first row are this process compressing the bytes the server sent; the on-disk row is the .gz and .br resux build wrote, which is what README states and check:docs-numbers reads.");
  const warning = toolchainWarning(toolchain);
  if (warning) console.error(`\n${warning}`);
}
// The docs quote this page's three figures (docs/resume-first.md, "a plain resumable page with one click handler"), and
// check:docs-numbers asserts that sentence against this record instead of building a second app to measure it: one
// producer, one consumer. The record is rewritten only when a figure moves, so its date means "when these numbers were
// last measured" rather than "the last time anyone ran the gate".
const recordUrl = new URL("./lib/resume-page-figures.json", import.meta.url);
const record = {
  measuredAt: new Date().toISOString().slice(0, 10),
  command: "npm run test:perf",
  page: "the perf scaffold's resumable page with one click handler, loaded cold",
  inlineRawBytes: results.resumeBootstrapRaw,
  inlineGzipBytes: results.resumeBootstrapGzip,
  payloadBytes: results.resumePayloadBytes,
};
const previousRecord = existsSync(recordUrl) ? JSON.parse(readFileSync(recordUrl, "utf8")) : null;
const recordMoved = !previousRecord
  || previousRecord.inlineRawBytes !== record.inlineRawBytes
  || previousRecord.inlineGzipBytes !== record.inlineGzipBytes
  || previousRecord.payloadBytes !== record.payloadBytes;
if (recordMoved) {
  writeFileSync(recordUrl, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`[perf] scripts/lib/resume-page-figures.json now records ${record.inlineRawBytes} / ${record.inlineGzipBytes} / ${record.payloadBytes} B (raw / gzip / payload): the docs sentence that quotes them has to move with it.`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} budget failure(s):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exitCode = 1;
}
