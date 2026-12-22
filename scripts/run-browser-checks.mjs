// Runs the browser check chain and says which script failed.
//
// The chain used to be one `npm run` line of fourteen scripts joined by `&&`. When a run died partway through, the job
// showed the exit code of the last script that ran and nothing about which one it was, which is why a red Browser
// resumability job could not be read without authenticated step logs. This runs the same scripts in the same order,
// streams their output as it happens, and on failure prints the script's name, its exit code, its last lines, and a
// GitHub annotation naming it. The whole run's output is written to a log file the workflow uploads with the run.
//
// Nothing here changes what a script checks: each one is started exactly as the shell started it, and its exit code is
// the chain's verdict. A per-script timeout exists so a script that hangs is named rather than left to the job timeout.
import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import path from "node:path";

const CHECKS = [
  "scripts/test-browser.mjs",
  "scripts/test-browser-slot-refresh.mjs",
  "scripts/test-theme-browser.mjs",
  "scripts/test-theme-tailwind.mjs",
  "scripts/test-theme-csp.mjs",
  "scripts/test-strict-csp.mjs",
  "scripts/test-strict-csp-inline-hash.mjs",
  "scripts/test-browser-checkbox-radio-model.mjs",
  "scripts/test-browser-select-model.mjs",
  "scripts/test-browser-form-raw-text.mjs",
  "scripts/test-browser-raw-text-marker.mjs",
  "scripts/test-browser-void-elements.mjs",
  "scripts/test-link-click-handler.mjs",
  "scripts/test-import-cache-busting.mjs",
  "scripts/test-nitro-event-contract.mjs",
  "scripts/test-browser-starter-overflow.mjs",
  "scripts/test-navigation-during-handler.mjs",
  "scripts/test-early-interaction.mjs",
];

// A second chain shares this reporting: the mutation proof (scripts/test-browser-mutations.mjs) is one long script that
// builds the artifact, mutates it and runs a check per mutation, so when it dies the job log was the only place that said
// which mutation and why - the same gap the fourteen-script chain had before this runner existed.
const CHAINS = {
  browser: { scripts: CHECKS, log: "browser-checks.log", timeoutSeconds: 300 },
  mutations: { scripts: ["scripts/test-browser-mutations.mjs"], log: "mutation-checks.log", timeoutSeconds: 1200 },
};

const chainArgument = (() => {
  const at = process.argv.indexOf("--chain");
  return at === -1 ? "browser" : (process.argv[at + 1] ?? "");
})();
const chain = CHAINS[chainArgument];
if (!chain) {
  process.stderr.write(`[browser-checks] unknown chain "${chainArgument}"; known chains: ${Object.keys(CHAINS).join(", ")}\n`);
  process.exit(1);
}

// The override exists so the reporting itself can be exercised on two scripts instead
// of sixteen, and so a developer can rerun the one that failed.
const selected = process.env.RESUX_BROWSER_CHECKS
  ? process.env.RESUX_BROWSER_CHECKS.split(",").map((entry) => entry.trim()).filter(Boolean)
  : chain.scripts;

/** The exit code scripts/browser-harness.mjs leaves when the app could not be built, started or launched. */
const NO_VERDICT_EXIT_CODE = 78;
const TAIL_LINES = 40;
const logPath = path.resolve(process.env.RESUX_BROWSER_LOG ?? chain.log);
const scriptTimeoutMs = Number(process.env.RESUX_BROWSER_SCRIPT_TIMEOUT_MS ?? chain.timeoutSeconds * 1000);

const log = createWriteStream(logPath);
const logClosed = new Promise((resolve) => log.on("close", resolve));
const startedAll = Date.now();
let failure;
let running;

// Cancelling the job has to reach the script that is running, the way it did when the shell ran the chain directly.
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.on(signal, () => {
    running?.kill(signal);
    process.exit(code);
  });
}

// A list that names a script nobody has is a gate that quietly checks one thing less, which is worse than a red run.
const missing = selected.filter((script) => !existsSync(script));
if (missing.length > 0) {
  announce(`[browser-checks] listed but not found: ${missing.join(", ")}`);
  announce("::error title=Browser check chain is incomplete::a listed script does not exist, so the chain would run fewer checks than it claims");
  log.end();
  await logClosed;
  process.exit(1);
}

announce(`[browser-checks] ${count(selected.length)}, per-script timeout ${Math.round(scriptTimeoutMs / 1000)}s, log ${logPath}`);

for (const [index, script] of selected.entries()) {
  const label = `${index + 1}/${selected.length} ${script}`;
  announce(`[browser-checks] start ${label}`);
  const result = await run(script);
  const seconds = (result.ms / 1000).toFixed(1);

  if (result.code === 0) {
    announce(`[browser-checks] ok ${label} (${seconds}s)`);
    continue;
  }

  const how = result.timedOut
    ? `exceeded its ${Math.round(scriptTimeoutMs / 1000)}s timeout and was killed`
    : result.code === NO_VERDICT_EXIT_CODE
      ? `could not run: setup failed, so it is no verdict on the code (exit ${NO_VERDICT_EXIT_CODE})`
      : `failed (exit ${result.code}${result.signal ? `, signal ${result.signal}` : ""})`;
  announce(`[browser-checks] FAILED ${label} after ${seconds}s: ${how}`);
  announce(`[browser-checks] last ${TAIL_LINES} lines from ${script}:`);
  announce(tail(result.output, TAIL_LINES));

  // A GitHub annotation is the one line that survives in the checks list without opening the job log. A setup failure
  // says so in its title, because "failed" would read as a verdict on code the script never reached.
  const title = !result.timedOut && result.code === NO_VERDICT_EXIT_CODE
    ? `Browser check could not run: ${path.basename(script)}`
    : `Browser check failed: ${path.basename(script)}`;
  announce(`::error file=${script},title=${escapeProperty(title)}::${escapeData(`${how} after ${seconds}s: ${lastLine(result.output)}`)}`);

  failure = { script, code: result.code, how, seconds };
  break;
}

announce(
  failure
    ? `[browser-checks] stopped at ${failure.script}; ${count(selected.length)} listed, log ${logPath}`
    : `[browser-checks] all ${count(selected.length)} passed in ${((Date.now() - startedAll) / 1000).toFixed(1)}s`,
);

log.end();
// The workflow uploads this file, so the process waits for it rather than exiting out from under the last lines.
await logClosed;

// The chain's verdict is the failing script's own exit code, as it was when the shell ran the chain with `&&`.
if (failure) process.exit(failure.code || 1);

/** "1 script", "2 scripts". */
function count(value) {
  return `${value} ${value === 1 ? "script" : "scripts"}`;
}

/** Writes a line to the console and to the log file the workflow uploads. */
function announce(text) {
  process.stdout.write(`${text}\n`);
  log.write(`${text}\n`);
}

/** Runs one script with its output streamed and captured, and its exit code or timeout returned. */
function run(script) {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    running = child;
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      log.write(chunk);
      chunks.push(String(chunk));
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      log.write(chunk);
      chunks.push(String(chunk));
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      // A script that ignores SIGTERM, which a build tool under load can, still has to end for the chain to continue.
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, scriptTimeoutMs);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      running = undefined;
      resolve({ code: code ?? 1, signal, timedOut, ms: Date.now() - started, output: chunks.join("") });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      running = undefined;
      resolve({ code: 1, signal: undefined, timedOut, ms: Date.now() - started, output: `could not start ${script}: ${error.message}\n` });
    });
  });
}

/** The last `lineCount` lines of a script's output, for the report next to the failure. */
function tail(output, lineCount) {
  const lines = output.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-lineCount).join("\n");
}

/** The last non-empty line, which is usually the error itself, cut to a length an annotation can carry. */
function lastLine(output) {
  const lines = output.split(/\r?\n/).filter((line) => line.trim() !== "");
  return (lines[lines.length - 1] ?? "").trim().slice(0, 500);
}

/** GitHub reads `%`, a carriage return and a newline as escapes inside an annotation. */
function escapeData(value) {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function escapeProperty(value) {
  return escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}
