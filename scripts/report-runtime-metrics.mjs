import { createHash } from "node:crypto";
import { transform } from "esbuild";
import { gzipSync } from "node:zlib";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const budgetPath = path.join(rootDir, "runtime-size-budget.json");

/**
 * The bytes a visitor downloads are minified, so a budget measured on the source string is measuring something nobody
 * ships: on main at 988a394 the client runtime reads 431,985 bytes raw and 100,943 gzipped as source, and 189,014 raw
 * and 60,339 gzipped once the build's own minifier has been over it. This is the same esbuild the build uses, with the
 * same target, so the number here is the number the chunk carries.
 */
async function minified(code, label) {
  const result = await transform(code, { minify: true, loader: "js", target: "es2020" });
  if (typeof result.code !== "string" || result.code.length === 0) {
    throw new Error(`Minifying ${label} produced no output, so the budget would be measured on nothing.`);
  }
  return result.code;
}

async function fileBytes(filePath) {
  return (await stat(filePath)).size;
}

async function directoryBytes(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  let total = 0;
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await directoryBytes(entryPath);
      total += nested.total;
      files.push(...nested.files);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const bytes = await fileBytes(entryPath);
    total += bytes;
    files.push({
      path: path.relative(rootDir, entryPath).replaceAll(path.sep, "/"),
      bytes
    });
  }

  return {
    total,
    files: files.sort((left, right) => right.bytes - left.bytes || left.path.localeCompare(right.path))
  };
}

function countLines(value) {
  if (value.length === 0) {
    return 0;
  }
  return value.split(/\r?\n/).length;
}

function createLowRedundancyEventName(index, length) {
  let value = "";
  let block = 0;

  while (value.length < length) {
    value += createHash("sha512")
      .update(`resux-resume-budget:${index}:${block}`)
      .digest("base64url");
    block += 1;
  }

  return value.slice(0, length);
}

export async function collectRuntimeMetrics() {
  const sourceRuntimePath = path.join(rootDir, "src/runtime/index.ts");
  const distRuntimePath = path.join(rootDir, "dist/runtime/index.js");
  const distRuntimeDeclarationPath = path.join(rootDir, "dist/runtime/index.d.ts");
  const distResumePath = path.join(rootDir, "dist/runtime/resume.js");
  const distRuntimeDirectory = path.join(rootDir, "dist/runtime");

  let runtimeModule;
  let resumeModule;
  try {
    const revision = Date.now();
    runtimeModule = await import(`${pathToFileURL(distRuntimePath).href}?metrics=${revision}`);
    resumeModule = await import(`${pathToFileURL(distResumePath).href}?metrics=${revision}`);
  } catch (error) {
    throw new Error(
      `Runtime metrics need built output at dist/runtime/index.js. Run \"npm run build\" first. ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (typeof runtimeModule.getClientRuntimeSource !== "function") {
    throw new Error("dist/runtime/index.js does not export getClientRuntimeSource().");
  }
  if (typeof runtimeModule.getClientRuntimeMediaSource !== "function") {
    throw new Error("dist/runtime/index.js does not export getClientRuntimeMediaSource().");
  }
  if (typeof resumeModule.getStaticResumeBootstrapSource !== "function" || typeof resumeModule.getResumeBootstrapData !== "function") {
    throw new Error("dist/runtime/resume.js does not export getStaticResumeBootstrapSource() and getResumeBootstrapData().");
  }

  const [sourceRuntime, distRuntimeJavaScript, distRuntimeDeclaration, distRuntimeDirectoryStats] = await Promise.all([
    readFile(sourceRuntimePath, "utf8"),
    readFile(distRuntimePath, "utf8"),
    readFile(distRuntimeDeclarationPath, "utf8"),
    directoryBytes(distRuntimeDirectory)
  ]);
  const clientRuntime = runtimeModule.getClientRuntimeSource();
  const mediaRuntime = runtimeModule.getClientRuntimeMediaSource();
  const maxResumeEventNames = resumeModule.RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAMES;
  const maxResumeEventNameLength = resumeModule.RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAME_LENGTH;
  if (!Number.isInteger(maxResumeEventNames) || maxResumeEventNames <= 0) {
    throw new Error("dist/runtime/resume.js does not expose a valid resume event-count bound.");
  }
  if (!Number.isInteger(maxResumeEventNameLength) || maxResumeEventNameLength <= 0) {
    throw new Error("dist/runtime/resume.js does not expose a valid resume event-name length bound.");
  }
  const worstCaseEventNames = Array.from(
    { length: maxResumeEventNames },
    (_, index) => createLowRedundancyEventName(index, maxResumeEventNameLength),
  );
  if (new Set(worstCaseEventNames).size !== maxResumeEventNames) {
    throw new Error("Resume bootstrap worst-case fixture did not produce distinct event names.");
  }
  // What a page carries for the resume bootstrap: the fixed inline script plus its JSON parameter block.
  const resumeBootData = resumeModule.getResumeBootstrapData({
    eventNames: worstCaseEventNames,
    deferEnhancements: true,
    deferVueIslands: true,
  });
  const resumeBootstrapScript = resumeModule.getStaticResumeBootstrapSource(true);
  const resumeBootstrapData = `<script type="application/json" id="${resumeModule.RESUX_RESUME_BOOT_DATA_ID}">${JSON.stringify(resumeBootData)}</script>`;
  const resumeBootstrap = resumeBootstrapScript + resumeBootstrapData;
  const clientRuntimeMinified = await minified(clientRuntime, "the client runtime");
  // The media runtime is shipped minified by the build like the client runtime, so it is measured the same way: the
  // budget beside the client runtime's has to be on the same ruler, or a change that grows what ships can pass it.
  const mediaRuntimeMinified = await minified(mediaRuntime, "the media runtime");
  const resumeBootstrapMinified = (await minified(resumeBootstrapScript, "the resume bootstrap")) + resumeBootstrapData;

  return {
    sourceRuntimeBytes: Buffer.byteLength(sourceRuntime),
    sourceRuntimeLines: countLines(sourceRuntime),
    distRuntimeJavaScriptBytes: Buffer.byteLength(distRuntimeJavaScript),
    distRuntimeDeclarationBytes: Buffer.byteLength(distRuntimeDeclaration),
    distRuntimeTotalBytes: distRuntimeDirectoryStats.total,
    // What ships: the minified artifacts. The source measurements are kept beside them for the report, not budgeted.
    generatedClientRuntimeBytes: Buffer.byteLength(clientRuntimeMinified),
    generatedClientRuntimeGzipBytes: gzipSync(clientRuntimeMinified).byteLength,
    generatedClientRuntimeSourceBytes: Buffer.byteLength(clientRuntime),
    generatedClientRuntimeSourceGzipBytes: gzipSync(clientRuntime).byteLength,
    generatedMediaRuntimeBytes: Buffer.byteLength(mediaRuntimeMinified),
    generatedMediaRuntimeGzipBytes: gzipSync(mediaRuntimeMinified).byteLength,
    generatedMediaRuntimeSourceBytes: Buffer.byteLength(mediaRuntime),
    generatedMediaRuntimeSourceGzipBytes: gzipSync(mediaRuntime).byteLength,
    // The resume bootstrap is budgeted on the inline script the page actually serves, not on a minified copy of it: the
    // build inlines the unminified string, and npm run test:perf measures that same string in Chrome against the same
    // cap. Budgeting the minified copy here let a change pass this check while the perf gate failed on the bytes that
    // ship, which is a budget measuring an artifact nobody downloads.
    generatedResumeBootstrapBytes: Buffer.byteLength(resumeBootstrapScript),
    generatedResumeBootstrapGzipBytes: gzipSync(resumeBootstrapScript).byteLength,
    generatedResumeBootstrapMinifiedBytes: Buffer.byteLength(resumeBootstrapMinified),
    generatedResumeBootstrapMinifiedGzipBytes: gzipSync(resumeBootstrapMinified).byteLength,
    generatedResumeBootstrapSourceBytes: Buffer.byteLength(resumeBootstrap),
    generatedResumeBootstrapSourceGzipBytes: gzipSync(resumeBootstrap).byteLength,
    generatedResumeBootstrapEventNames: worstCaseEventNames.length,
    generatedResumeBootstrapEventNameLength: maxResumeEventNameLength,
    distRuntimeFiles: distRuntimeDirectoryStats.files
  };
}

export async function readRuntimeBudgets() {
  return JSON.parse(await readFile(budgetPath, "utf8"));
}

const REQUIRED_RUNTIME_BUDGETS = [
  "sourceRuntimeBytes",
  "distRuntimeJavaScriptBytes",
  "distRuntimeDeclarationBytes",
  "generatedClientRuntimeBytes",
  "generatedClientRuntimeGzipBytes",
  "generatedMediaRuntimeBytes",
  "generatedMediaRuntimeGzipBytes",
  "generatedResumeBootstrapBytes",
  "generatedResumeBootstrapGzipBytes",
];

export function checkRuntimeBudgets(metrics, budgets, required = []) {
  const failures = [];
  for (const name of required) {
    if (!Object.hasOwn(budgets, name)) failures.push(`${name}: required budget is missing`);
  }
  for (const [name, limit] of Object.entries(budgets)) {
    // Keys starting with an underscore are notes, not budgets: runtime-size-budget.json records why a limit moved
    // next to the limit itself, so nobody has to rediscover it.
    if (name.startsWith("_")) {
      continue;
    }
    const actual = metrics[name];
    if (typeof actual !== "number") {
      failures.push(`${name}: metric is missing`);
      continue;
    }
    if (!Number.isSafeInteger(actual) || actual <= 0) {
      failures.push(`${name}: metric must be a positive finite integer`);
      continue;
    }
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
      failures.push(`${name}: budget must be a positive finite number`);
      continue;
    }
    if (actual > limit) {
      failures.push(`${name}: ${actual} bytes exceeds ${limit} bytes`);
    }
  }
  return failures;
}

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function renderMarkdown(metrics, budgets) {
  const rows = [
    ["Source runtime", "sourceRuntimeBytes"],
    ["Built runtime JavaScript", "distRuntimeJavaScriptBytes"],
    ["Built runtime declarations", "distRuntimeDeclarationBytes"],
    ["Built runtime directory (includes source maps, reported only)", "distRuntimeTotalBytes"],
    ["Generated browser runtime", "generatedClientRuntimeBytes"],
    ["Generated browser runtime (gzip)", "generatedClientRuntimeGzipBytes"],
    ["Generated media runtime (lazy)", "generatedMediaRuntimeBytes"],
    ["Generated media runtime (lazy, gzip)", "generatedMediaRuntimeGzipBytes"],
    ["Resume-first bootstrap", "generatedResumeBootstrapBytes"],
    ["Resume-first bootstrap (gzip)", "generatedResumeBootstrapGzipBytes"]
  ];
  const output = [
    "## Runtime metrics",
    "",
    `Source lines: **${metrics.sourceRuntimeLines.toLocaleString()}**`,
    "",
    "| Metric | Current | Budget | Status |",
    "| --- | ---: | ---: | --- |"
  ];

  for (const [label, key] of rows) {
    const actual = metrics[key];
    const limit = budgets[key];
    const status = actual <= limit ? "pass" : "over budget";
    output.push(`| ${label} | ${formatBytes(actual)} | ${formatBytes(limit)} | ${status} |`);
  }

  output.push("", "Largest built runtime files:", "");
  for (const file of metrics.distRuntimeFiles.slice(0, 10)) {
    output.push(`- \`${file.path}\`: ${formatBytes(file.bytes)}`);
  }
  return output.join("\n");
}

function renderText(metrics, budgets) {
  const failures = checkRuntimeBudgets(metrics, budgets, REQUIRED_RUNTIME_BUDGETS);
  return [
    `source runtime: ${formatBytes(metrics.sourceRuntimeBytes)} (${metrics.sourceRuntimeLines} lines)`,
    `built runtime JS: ${formatBytes(metrics.distRuntimeJavaScriptBytes)}`,
    `built runtime declarations: ${formatBytes(metrics.distRuntimeDeclarationBytes)}`,
    `built runtime directory (includes source maps, reported only): ${formatBytes(metrics.distRuntimeTotalBytes)}`,
    `generated client runtime: ${formatBytes(metrics.generatedClientRuntimeBytes)}`,
    `generated client runtime gzip: ${formatBytes(metrics.generatedClientRuntimeGzipBytes)}`,
    `generated media runtime (lazy): ${formatBytes(metrics.generatedMediaRuntimeBytes)}`,
    `generated media runtime gzip (lazy): ${formatBytes(metrics.generatedMediaRuntimeGzipBytes)}`,
    `resume-first bootstrap, the inline script a page serves: ${formatBytes(metrics.generatedResumeBootstrapBytes)} (worst-case ${metrics.generatedResumeBootstrapEventNames} event names × ${metrics.generatedResumeBootstrapEventNameLength} chars)`,
    `resume-first bootstrap gzip, the inline script a page serves: ${formatBytes(metrics.generatedResumeBootstrapGzipBytes)}`,
    `resume-first bootstrap minified (reported, not budgeted): ${formatBytes(metrics.generatedResumeBootstrapMinifiedBytes)}`,
    `resume-first bootstrap minified gzip (reported, not budgeted): ${formatBytes(metrics.generatedResumeBootstrapMinifiedGzipBytes)}`,
    failures.length === 0 ? "runtime budgets: pass" : `runtime budgets: fail\n${failures.join("\n")}`
  ].join("\n");
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const metrics = await collectRuntimeMetrics();
  const budgets = await readRuntimeBudgets();
  const failures = checkRuntimeBudgets(metrics, budgets, REQUIRED_RUNTIME_BUDGETS);

  if (args.has("--json")) {
    process.stdout.write(`${JSON.stringify({ metrics, budgets, failures }, null, 2)}\n`);
  } else if (args.has("--markdown")) {
    process.stdout.write(`${renderMarkdown(metrics, budgets)}\n`);
  } else {
    process.stdout.write(`${renderText(metrics, budgets)}\n`);
  }

  if (args.has("--check") && failures.length > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  });
}
