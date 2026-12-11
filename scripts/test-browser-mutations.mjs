// Proves the component browser checks can fail.
//
// scripts/test-browser-components.mjs asserts behaviour that only exists in a real browser, and every one of those
// checks was first run against a build without the behaviour it guards. That proof used to live in a pull request
// description: a claim nobody could re-run, which is exactly how a check that passes on both builds survives review.
// This script makes the proof executable. For each check it removes one behaviour from the artifact the harness
// packs, runs that check alone, and requires it to go red. The unmutated build is the positive control: the same
// checks have to pass there first, so a check that is red for an unrelated reason cannot pass as a red proof.
//
// It mutates `dist` in place rather than source, because `dist` is what scripts/browser-harness.mjs packs into the
// app it builds: a source edit that has not been rebuilt is invisible to every browser check here, and a stale
// `dist` makes a fix look present or absent. So run `npm run build` first; this script refuses to run without a
// build and prints the build it measured. Each mutation is restored from memory immediately after its check, and
// `npm run build` puts `dist` back if this process is killed mid-mutation.
// It also refuses when `src` is newer than the build it is about to mutate: that is a stale `dist`, and a proof
// against a stale build says nothing about the code anyone is reviewing.
//
// Usage:
//   node scripts/test-browser-mutations.mjs                 # every mutation, with the positive control
//   node scripts/test-browser-mutations.mjs --only <text>   # the mutations whose check name contains <text>
//   node scripts/test-browser-mutations.mjs --skip-positive # skip the control run (when proving one mutation)
//   node scripts/test-browser-mutations.mjs --verify        # only check that every anchor still exists, no browser
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();
const componentScript = path.join(repoRoot, "scripts", "test-browser-components.mjs");

// `check` is the exact name in scripts/test-browser-components.mjs, and `--only` selects on it. `guard` says what
// the check claims; `removes` says what the mutation takes away, so a reader can see the two are the same thing.
const mutations = [
  {
    check: "a page that renders no video carries none of the player's rules",
    guard: "a page that renders no player ships none of the player's 6.5 KB of rules",
    removes: "the head's test for whether the rendered page contains a player: every page is treated as if it did",
    edits: [
      {
        file: "dist/runtime/index.js",
        find: "function pageRendersVideo(html) {",
        replace: "function pageRendersVideo(html) {\n\treturn true;",
      },
    ],
  },
  {
    check: "a page that renders a video carries the player's rules once, and they apply to what it renders",
    guard: "a page that renders a player ships its rules once, in their own element, and they lay the player out",
    removes: "the rules from the page's head, so the player renders with no stylesheet at all",
    edits: [
      {
        file: "dist/runtime/index.js",
        find: "getBuiltinFrameworkStyles(nonce, pageRendersVideo(renderedAppHtml))",
        replace: "getBuiltinFrameworkStyles(nonce, false)",
      },
    ],
  },
  {
    check: "the player's video decodes, and plays",
    guard: "the player's element reaches its source and decodes a frame, not just renders a <video> tag",
    removes: "the src attribute from the rendered video element",
    edits: [
      {
        file: "dist/runtime/index.js",
        find: 'if (!hasSourceChildren && !deferLazy && activePrimarySrc) attrs.push(`src="${escapeAttribute(activePrimarySrc)}"`);',
        replace: "// mutated: the video element is rendered with no source.",
      },
    ],
  },
  {
    check: "a client navigation to a video page applies the rules before the first frame",
    guard: "the player's rules are in the document before its markup, so no frame paints it unstyled",
    removes: "that ordering: the stylesheet is appended a task after the markup is swapped in",
    edits: [
      {
        file: "dist/runtime/client-source/part-05.js",
        find: "document.head.appendChild(style);",
        replace: "setTimeout(()=>document.head.appendChild(style),0);",
      },
    ],
  },
  {
    check: "the default indicator draws from the route attribute and creates no element",
    guard: "the default loading bar is the route attribute plus built-in CSS, and creates no element",
    removes: "the built-in bar's ::before content, so the attribute is set and nothing is drawn from it",
    edits: [
      {
        file: "dist/runtime/index.js",
        find: 'html:not([data-rx-loading-element]) [data-route-transition="loading"]::before {\n  content: "";',
        replace: 'html:not([data-rx-loading-element]) [data-route-transition="loading"]::before {\n  content: none;',
      },
    ],
  },
  {
    check: "a slow data request keeps the mark up after the router settles",
    guard: "the mark outlives the router until the request that fills the page finishes",
    removes: "the data-request half of the mark's condition, so it clears as soon as the router settles",
    edits: [
      {
        file: "dist/runtime/client-source/part-05.js",
        find: "function loadingActive(){return navigationLoadingActive||dataLoadingDepth>0}",
        replace: "function loadingActive(){return navigationLoadingActive}",
      },
    ],
  },
  {
    check: "a shipped indicator is adopted, is the only bar, and its progress advances",
    guard: "an app's own indicator is adopted, is the only bar, and its progress advances",
    removes: "the document-root mark that stands the built-in bar down, so both bars are on screen",
    edits: [
      {
        file: "dist/runtime/client-source/part-05.js",
        find: 'document.documentElement?.setAttribute?.("data-rx-loading-element","");',
        replace: "/* mutated: the document root is not marked when a shipped indicator is adopted. */",
      },
    ],
  },
  {
    check: "a member read inside an inline handler runs on click and records the unwrapped value",
    guard: "an inline handler can reach the setup's unwrapped member read when it runs on click",
    removes: "the handler from the setup's scope: it is emitted at module scope, where `unref` does not exist",
    edits: [
      {
        file: "dist/compiler/implementation.js",
        find: "\tif (inlineHandlers.length > 0) {",
        replace: "\tconst __rx_hoisted_handlers = [];\n\tif (inlineHandlers.length > 0) {",
      },
      {
        file: "dist/compiler/implementation.js",
        find: "\t\tbody.push(inlineSource);",
        replace: "\t\t__rx_hoisted_handlers.push(inlineSource);",
      },
      {
        file: "dist/compiler/implementation.js",
        find: '\t\tsetupBody: body.join("\\n"),',
        replace: '\t\tsetupBody: body.join("\\n"),\n\t\thoistedBody: __rx_hoisted_handlers.join("\\n"),',
      },
      {
        file: "dist/compiler/implementation.js",
        find: "\t\t`async function __rx_setup(__ctx) {`,",
        replace: "\t\toptions.analysis.hoistedBody,\n\t\t`async function __rx_setup(__ctx) {`,",
      },
    ],
  },
  {
    check: "the player's custom controls play, pause and mute the video",
    guard: "the player's own buttons reach the element and change what it does",
    removes: "the toggle button's call that starts and stops playback, so the button renders and does nothing",
    edits: [
      {
        file: "dist/runtime/client-source/part-media.js",
        find: "        swallowManagedControlEvent(event);\n        const wasPaused = Boolean(video.paused);\n        toggleManagedVideoPlayback(video);",
        replace: "        swallowManagedControlEvent(event);\n        const wasPaused = Boolean(video.paused);",
      },
    ],
  },
  {
    check: "a second client navigation to a video page reuses the player's rules instead of adding another copy",
    guard: "the player's rules are added once per document, not once per navigation",
    removes: "the test for a stylesheet already in the document, so every navigation to a player adds another copy",
    edits: [
      {
        file: "dist/runtime/client-source/part-05.js",
        find: 'if(document.querySelector(\'style[data-rx-video-css="true"]\'))return;',
        replace: "/* mutated: the player's stylesheet is added on every navigation. */",
      },
    ],
  },
  {
    check: "the loading mark still shows, and does not animate, under prefers-reduced-motion",
    guard: "a visitor who asked for reduced motion still sees the mark, without the sweep",
    removes: "the reduced-motion rule's animation:none, so the mark sweeps anyway",
    edits: [
      {
        file: "dist/runtime/index.js",
        find: '@media (prefers-reduced-motion: reduce) {\n  html:not([data-rx-loading-element]) [data-route-transition="loading"]::before {\n    animation: none;',
        replace: '@media (prefers-reduced-motion: reduce) {\n  html:not([data-rx-loading-element]) [data-route-transition="loading"]::before {\n    animation: resux-loading-sweep 1.2s ease-in-out infinite;',
      },
    ],
  },
  {
    check: "the volume control sets the video's volume, and mutes it at zero",
    guard: "the volume slider sets the level, and zero mutes",
    removes: "the volume control's write to the element, so the slider moves and the video keeps its volume",
    edits: [
      {
        file: "dist/runtime/client-source/part-media.js",
        find: "        video.volume = nextVolume;\n        video.muted = nextVolume <= 0.01;",
        replace: "        /* mutated: the volume control does not reach the element. */",
      },
    ],
  },
  {
    check: "the speed control changes the playback rate",
    guard: "the speed control changes the rate the video plays at, not just its label",
    removes: "the speed control's application of the next rate, so the button cycles a label over an unchanged video",
    edits: [
      {
        file: "dist/runtime/client-source/part-media.js",
        find: "        applyManagedVideoPlaybackSpeed(video, shell, nextSpeed);",
        replace: "        /* mutated: the speed control does not change the playback rate. */",
      },
    ],
  },
  {
    check: "the fullscreen control puts the player in fullscreen and takes it out again",
    guard: "the fullscreen control reaches the browser's fullscreen element and comes back out",
    removes: "the fullscreen control's call into the browser, so the button renders and nothing goes fullscreen",
    edits: [
      {
        file: "dist/runtime/client-source/part-media.js",
        find: "        swallowManagedControlEvent(event);\n        toggleManagedVideoFullscreen(shell);",
        replace: "        swallowManagedControlEvent(event);",
      },
    ],
  },
];

const args = process.argv.slice(2);
const flagValue = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? "" : (args[at + 1] ?? "");
};
const filter = flagValue("--only");
const skipPositive = args.includes("--skip-positive");
const verifyOnly = args.includes("--verify");

let failed = 0;

function fail(message) {
  failed += 1;
  console.error(`[mutation] FAILED  ${message}`);
}

/** How many times `find` occurs in `text`, counted without building a regex out of source code. */
function countOccurrences(text, find) {
  return text.split(find).length - 1;
}

function requireBuild() {
  if (!existsSync(path.join(repoRoot, "dist", "create.js"))) {
    console.error("[mutation] Missing dist/create.js. Run `npm run build` before this script: it mutates the build the harness packs, and a stale build makes a fix look present or absent.");
    process.exit(1);
  }
}

/** Newest modification time under a file or directory, in milliseconds. */
function newestMtime(target) {
  const stat = statSync(target, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const child = path.join(target, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(child) : (statSync(child, { throwIfNoEntry: false })?.mtimeMs ?? 0));
  }
  return newest;
}

/**
 * Refuses when the build this script is about to mutate is older than the source it claims to be built from. A
 * browser check measured against a stale dist is the failure that costs a day: the fix looks absent, or present,
 * for a reason nobody can see. Modification times are a cheap proxy for that, and a false refusal only costs a
 * rebuild, so it errs that way.
 */
function requireFreshBuild() {
  const inputs = ["src", "tsdown.config.ts", "package.json"].map((input) => path.join(repoRoot, input));
  const newestInput = Math.max(...inputs.map(newestMtime));
  const outputs = ["dist/create.js", "dist/runtime/index.js", "dist/compiler/implementation.js", "dist/runtime/client-source/part-05.js"]
    .map((output) => path.join(repoRoot, output));
  const oldestOutput = Math.min(...outputs.map((output) => statSync(output, { throwIfNoEntry: false })?.mtimeMs ?? Infinity));
  if (newestInput > oldestOutput) {
    console.error("[mutation] dist is older than src: a source change has not been built, and a proof against this build would describe code nobody is reviewing. Run npm run build and run this again.");
    process.exit(1);
  }
  return oldestOutput;
}

function buildIdentity() {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  const headText = head.status === 0 ? (head.stdout ?? "").trim() : "unknown";
  const dirty = spawnSync("git", ["status", "--porcelain", "--untracked-files=no", "--", "src"], { cwd: repoRoot, encoding: "utf8" });
  const dirtyText = dirty.status === 0 && (dirty.stdout ?? "").trim() ? " with uncommitted changes under src" : "";
  return `resuxjs ${pkg.version} at ${headText}${dirtyText}, dist built from that tree`;
}

/** Every anchor has to be there exactly once: a mutation that silently matches nothing would "pass" for the wrong reason. */
function verifyAnchors(selected) {
  let bad = 0;
  for (const mutation of selected) {
    for (const edit of mutation.edits) {
      const file = path.join(repoRoot, edit.file);
      if (!existsSync(file)) {
        bad += 1;
        console.error(`[mutation] anchor missing file ${edit.file} for "${mutation.check}"`);
        continue;
      }
      const count = countOccurrences(readFileSync(file, "utf8"), edit.find);
      if (count !== 1) {
        bad += 1;
        console.error(`[mutation] anchor appears ${count} time(s), expected 1, in ${edit.file} for "${mutation.check}": ${edit.find.split("\n")[0]}`);
      }
    }
  }
  if (bad) {
    console.error(`[mutation] ${bad} anchor(s) do not match the build. The code this proof edits has changed: re-derive the mutation, or the check it guards may no longer be the thing it claims.`);
    process.exit(1);
  }
  console.log(`[mutation] ${selected.length} mutation(s): every anchor matches the build exactly once.`);
}

/** Applies one mutation and returns the original text of each file it touched. */
function applyMutation(mutation) {
  const originals = new Map();
  for (const edit of mutation.edits) {
    const file = path.join(repoRoot, edit.file);
    if (!originals.has(file)) originals.set(file, readFileSync(file, "utf8"));
    const current = readFileSync(file, "utf8");
    const count = countOccurrences(current, edit.find);
    if (count !== 1) throw new Error(`anchor appears ${count} time(s), expected 1, in ${edit.file}`);
    writeFileSync(file, current.replace(edit.find, edit.replace), "utf8");
  }
  return originals;
}

function restore(originals) {
  for (const [file, text] of originals) writeFileSync(file, text, "utf8");
}

let activeOriginals = new Map();
const restoreActive = () => {
  if (activeOriginals.size === 0) return;
  restore(activeOriginals);
  activeOriginals = new Map();
};
process.on("SIGINT", () => {
  restoreActive();
  process.exit(130);
});

function runCheck(name) {
  const result = spawnSync(process.execPath, [componentScript, "--only", name], { cwd: repoRoot, encoding: "utf8" });
  return { status: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** The per-check lines the component runner prints, which is how a check's own verdict is told from a setup crash. */
function checkLines(output) {
  return output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("[components] ok") || line.startsWith("[components] failed  "));
}

function positiveControl(selected) {
  console.log("[mutation] positive control: the unmutated build has to pass every check, or a red proof below proves nothing");
  const result = spawnSync(process.execPath, [componentScript], { cwd: repoRoot, encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    console.error(output.split(/\r?\n/).filter((line) => line.startsWith("[components]")).join("\n"));
    fail("the unmutated build does not pass its own checks, so nothing here can be a red proof");
    return false;
  }
  const passed = output.split(/\r?\n/).find((line) => line.startsWith("All ")) ?? "";
  console.log(`[mutation] positive control ok: ${passed.trim()}`);
  const covered = new Set(selected.map((mutation) => mutation.check));
  const names = checkLines(output).map((line) => line.replace(/^\[components\] ok\s+/, "").trim());
  for (const name of covered) {
    if (!names.includes(name)) fail(`"${name}" is not a check in scripts/test-browser-components.mjs any more`);
  }
  return true;
}

function proveRed(mutation) {
  const result = runCheck(mutation.check);
  const lines = checkLines(result.output);
  if (lines.length !== 1) {
    const setup = result.output.split(/\r?\n/).find((line) => line.startsWith("[components] failed:")) ?? "";
    throw new Error(`the run did not reach one check verdict (${lines.length} verdict lines). ${setup}`);
  }
  const [line] = lines;
  if (line.startsWith("[components] ok")) {
    throw new Error("the check passed against a build without the behaviour it claims to guard, so it does not guard it");
  }
  const detail = line.replace(/^\[components\] failed\s+/, "");
  const name = detail.slice(0, detail.indexOf(": "));
  if (name !== mutation.check) throw new Error(`a different check failed: "${name}"`);
  return detail.slice(detail.indexOf(": ") + 2);
}

const selected = mutations.filter((mutation) => !filter || mutation.check.includes(filter));
if (selected.length === 0) {
  console.error(`[mutation] no mutation matches "${filter}". Known checks:\n${mutations.map((m) => `  ${m.check}`).join("\n")}`);
  process.exit(1);
}

requireBuild();
const buildTime = requireFreshBuild();
console.log(`[mutation] measuring ${buildIdentity()}, written ${new Date(buildTime).toISOString()}`);
verifyAnchors(selected);
if (verifyOnly) process.exit(0);

const controlled = skipPositive ? true : positiveControl(selected);

let proven = 0;
for (const [index, mutation] of selected.entries()) {
  console.log(`\n[mutation] ${index + 1}/${selected.length} ${mutation.check}`);
  console.log(`[mutation]   guards: ${mutation.guard}`);
  console.log(`[mutation]   removes: ${mutation.removes}`);
  try {
    activeOriginals = applyMutation(mutation);
    const red = proveRed(mutation);
    proven += 1;
    console.log(`[mutation]   red ok: ${red}`);
  } catch (error) {
    fail(`${mutation.check}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    restoreActive();
  }
}

console.log("");
if (!controlled) {
  console.error("[mutation] no positive control ran, so these red results are not proofs on their own.");
  process.exit(1);
}
if (failed > 0) {
  console.error(`[mutation] ${proven} of ${selected.length} checks were proven to fail without the behaviour they guard; ${failed} problem(s) above.`);
  process.exit(1);
}
console.log(`[mutation] ${proven} of ${selected.length} checks failed on a build without the behaviour they guard, and passed on the build that has it.`);
