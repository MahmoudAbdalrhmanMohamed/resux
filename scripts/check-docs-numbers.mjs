#!/usr/bin/env node
// Every byte figure the published README states about a built app, measured on one build instead of read.
//
// The figures in README.md are the ones a reader trusts and the ones nobody notices going stale: on 26 Dec 2026 the
// runtime and media chunk figures were 71 and 184 bytes out of date, and the sentence about what moves them named the
// wrong cause, and all of it was found by building rather than by reading. This check turns that class of claim into
// something a machine owns: it builds one default-template app, measures the artifacts the README talks about, and
// compares them with the numbers written in the prose.
//
// Three rules, all deliberate:
//   - A claim this check cannot find is a failure, not a skip. If a sentence is reworded or deleted, the check fails and
//     names the file and the pattern it looked for, so a doc edit has to walk past this script.
//   - A failure names the file, the sentence and both numbers. "Numbers differ" is a check people learn to ignore.
//   - A build can only settle the bytes this tree builds. The README also states what the published package puts on
//     disk, and installing a released version does not produce main's bytes: on 28 Dec 2026 the sentence carried main's
//     187,034 B under the words "the published package - resuxjs 1.19.1", whose tarball builds 186,792 B. So that row is
//     checked against scripts/lib/published-figures.json, recorded at each release from the registry tarball, and the
//     version the sentence names has to be package.json's version - the release that makes main's build the published
//     one is the one that collapses the two rows. Both checks run before the build, because neither needs one.
//
// Scope, stated rather than implied: this asserts what one built app can show - the chunk bytes the build writes, the
// inline bootstrap the server sends, and the arithmetic of the headroom sentence. It does not assert the gzip figure of
// the inline bootstrap (the docs quote the number the budget report prints, and a gzip of the same bytes with this
// zlib and level 9 comes out 2 bytes different, which is a different measurement rather than a stale figure) and it
// does not assert the minified-copy figures, which are printed by the framework's own report rather than written by an
// app build.
//
// Which ruler the gzip and brotli figures come from: the files `resux build` writes beside the chunk, read as they sit
// on disk. `scripts/test-perf-budgets.mjs` also prints gzip and brotli, but it compresses the bytes the server sent in
// its own process, and the two can differ by a few bytes on the same chunk (58,782 against 58,704 on 28 Dec 2026). It
// prints both rows now, and the README states this one, because a reader who measures their own output reads the files
// the build wrote.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectClaimMismatches, sentenceAround } from "./lib/docs-claims.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}

function fail(message) {
  console.error(`[docs-numbers] ${message}`);
  process.exit(1);
}

/** The one file in a directory whose name matches, or a failure naming what was there. */
function onlyMatch(directory, pattern) {
  const found = readdirSync(directory).filter((name) => pattern.test(name));
  if (found.length !== 1) {
    fail(`${found.length} file(s) matching ${pattern} in ${path.relative(root, directory)} (${found.join(", ") || "none"}); the build changed shape, so this check cannot measure what the docs describe`);
  }
  return path.join(directory, found[0]);
}

function sizeOf(file) {
  return existsSync(file) ? statSync(file).size : null;
}

/**
 * A port the kernel reports free, rather than one this script makes up.
 *
 * This check used to ask for `44000 + (process.pid % 1000)`, and that range is inside the one Linux hands to outbound
 * connections (32768-60999 by default). The step runs after the browser and perf checks, which open hundreds of sockets,
 * so the port it asked for could already belong to a connection: on 27 Dec 2026 this step failed on main with "the built
 * app did not answer on its own port" while the same step had passed on the same code's pull request minutes earlier,
 * because a port was taken rather than a figure being wrong. A port the kernel picks cannot collide with a connection it
 * already has open, and a server that still does not answer now reports what it said instead of leaving it to be guessed.
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * One attempt at the page the built app serves, with what the server said when it served nothing.
 *
 * A child that exits is not going to answer, so the wait ends when it does rather than polling a dead process for 15
 * seconds. Its stderr is kept: the first version of this function piped it and never read it, which is why the failure
 * above could be described as a symptom and not a cause.
 */
async function servePage(appRoot, port) {
  const server = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd: appRoot,
    env: { ...process.env, PORT: String(port), NITRO_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  server.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  server.stdout.resume();
  let exit = null;
  server.on("exit", (code, signal) => {
    exit = { code, signal };
  });
  try {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (exit) return { body: null, stderr, exit, port };
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (exit) return { body: null, stderr, exit, port };
      try {
        const response = await fetch(`http://127.0.0.1:${port}/`);
        if (response.ok) return { body: await response.text(), stderr, exit: null, port };
      } catch {
        // not listening yet
      }
    }
    return { body: null, stderr, exit, port };
  } finally {
    server.kill("SIGTERM");
  }
}

/**
 * The inline bootstrap the served page carries.
 *
 * The page carries three script elements: the hydration payload (`id="__rx_payload"`), the bootstrap's JSON data block
 * (`id="__rxb"`) and the bootstrap itself, which is the only `type="module"` block. Picking the largest block would be
 * right today only because the payload happens to be smaller than the capped bootstrap; a page with more data would
 * make this measure the payload and call it the bootstrap.
 *
 * Unchanged when the port was the suspect: the page shape is still asserted here, so a server that answers with
 * something else fails rather than measuring a page this check does not recognise.
 */
function measureBootstrap(body) {
  for (const id of ["__rx_payload", "__rxb"]) {
    if (!new RegExp(`<script[^>]*id="${id}"`).test(body)) {
      fail(`the served page has no script with id="${id}", so the page is not the shape the README describes and the bootstrap figure would not mean what it says`);
    }
  }
  const modules = [...body.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter((match) => /\btype="module"/.test(match[1]))
    .map((match) => match[2]);
  if (modules.length !== 1) {
    fail(`the served page carries ${modules.length} script(s) with type="module"; the inline bootstrap is the one, so this check cannot tell which block the README's figure describes`);
  }
  return modules[0];
}

/**
 * The inline bootstrap the built app serves, started twice at most.
 *
 * The second attempt is not a retry of the check: no claim is re-read and no figure is re-measured. It re-starts the app
 * server on a fresh port, because a server that could not bind says nothing about whether the README's numbers are
 * right. A real failure reproduces on both attempts and names both ports and the server's own words.
 */
async function inlineBootstrap(appRoot) {
  const attempts = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const served = await servePage(appRoot, await freePort());
    if (served.body !== null) return measureBootstrap(served.body);
    attempts.push(served);
  }
  const last = attempts[attempts.length - 1];
  fail(
    "the built app did not answer on its own port, so the inline bootstrap could not be measured.\n"
    + `  ${attempts.length} attempt(s) on port(s) ${attempts.map((entry) => entry.port).join(" and ")}\n`
    + `  the last server ${last.exit ? `exited with code ${last.exit.code} and signal ${last.exit.signal}` : "was still running when the 15s wait ran out"}\n`
    + `  its stderr: ${last.stderr.trim() || "(nothing)"}`,
  );
}

/**
 * The published package's row, settled without building anything.
 *
 * A build on this tree can only say what this tree builds. What installing a released version costs is a fact about
 * that tarball, so it is read from scripts/lib/published-figures.json, recorded at the release, and the version the
 * sentence names has to be the version package.json declares: a README that names one version while the tree is
 * another is the defect this closes, and it is cheap to catch, so it is caught before two minutes of building.
 */
function readPublishedFigures() {
  const readme = readFileSync(path.join(root, "README.md"), "utf8");
  const packageVersion = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  const record = JSON.parse(readFileSync(path.join(root, "scripts", "lib", "published-figures.json"), "utf8"));
  const match = readme.match(/installed from the published package - resuxjs (\d+\.\d+\.\d+)/);
  if (!match) {
    fail("README.md no longer says which published version its package figures are for: this check looks for "
      + '"installed from the published package - resuxjs <version>" and found nothing. A claim that cannot be found is a '
      + "failure, not a skip: either the sentence moved and this check goes with it, or the package row was removed.");
  }
  const named = match[1];
  const figures = record[named];
  if (!figures) {
    fail(`README.md states the published package's bytes for resuxjs ${named} and scripts/lib/published-figures.json has no figures for that version. `
      + "Record what that release measured, or name the version whose figures are recorded: the package row is the one thing here a build cannot check.");
  }
  if (named !== packageVersion) {
    fail(`README.md names resuxjs ${named} as the published package while package.json declares ${packageVersion}. `
      + `At a release the two rows become one: record ${packageVersion}'s figures from its tarball, update the sentence, and keep the version it names equal to package.json's.`);
  }
  return { named, figures };
}

const work = path.join(os.tmpdir(), `resux-docs-numbers-${process.pid}`);
try {
  const published = readPublishedFigures();
  console.log("[docs-numbers] building the framework and one default-template app");
  run(npm, ["run", "build"]);
  const packed = run(npm, ["pack"]).trim().split(/\r?\n/).filter(Boolean).pop();
  const tarball = path.resolve(root, packed);
  if (!existsSync(tarball)) fail(`npm pack reported ${packed} and it is not on disk`);

  mkdirSync(work, { recursive: true });
  const appRoot = path.join(work, "app");
  execFileSync(process.execPath, [path.join(root, "dist", "create.js"), "app", "--template", "default", "--yes", "--no-install"], {
    cwd: work,
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync(npm, ["install", tarball, "--no-audit", "--no-fund"], { cwd: appRoot, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync(npm, ["run", "build"], { cwd: appRoot, stdio: ["ignore", "pipe", "pipe"] });

  // The package row is only reproducible against the dependency resolution it was recorded with. The client runtime
  // chunk bundles Vue, package.json declares ^3.5.43, and the patch a fresh install resolves decides about 1% of the
  // chunk: measured 28 Dec 2026, Vue 3.5.47 gave 189,125 B raw where 3.5.48 gave 187,034 B on the same framework.
  // So the record carries the Vue it was taken with, and a record without one is not a measurement a reader can
  // reproduce either.
  const resolvedVue = JSON.parse(readFileSync(path.join(appRoot, "node_modules", "vue", "package.json"), "utf8")).version;
  if (!published.figures.vue) {
    fail(`scripts/lib/published-figures.json records no Vue for resuxjs ${published.named}, so the figures it states cannot be reproduced: the client runtime chunk bundles Vue, which floats under ^3.5.43. Record the Vue the figures were measured with beside them.`);
  }
  if (published.figures.vue !== resolvedVue) {
    fail(`README.md's package row was recorded for resuxjs ${published.named} with Vue ${published.figures.vue}, and an install of it resolves Vue ${resolvedVue}. `
      + "The chunk bundles Vue, so those figures describe a different resolution than the one this install builds: re-record the row from an install that resolves the Vue it names, or record this resolution beside the new figures.");
  }

  const chunks = path.join(appRoot, ".output", "public", "__resux", "chunks");
  const runtime = onlyMatch(chunks, /^runtime-client-.*\.mjs$/);
  const media = onlyMatch(chunks, /^media-.*\.mjs$/);
  const measured = {
    runtimeRaw: sizeOf(runtime),
    runtimeGzip: sizeOf(`${runtime}.gz`),
    runtimeBrotli: sizeOf(`${runtime}.br`),
    mediaRaw: sizeOf(media),
    mediaGzip: sizeOf(`${media}.gz`),
    mediaBrotli: sizeOf(`${media}.br`),
    bootstrapRaw: (await inlineBootstrap(appRoot)).length,
  };
  measured.togetherKb = Math.round((measured.runtimeRaw + measured.mediaRaw) / 1000);
  measured.runtimeKib = Math.round(measured.runtimeRaw / 1024);
  // The cap has one owner: runtime-size-budget.json, asserted by tests/runtime-budget-metric.test.ts. Reading it here
  // means the day the budget moves, this check moves with it instead of measuring headroom against a number the
  // framework no longer uses.
  const budget = JSON.parse(readFileSync(path.join(root, "runtime-size-budget.json"), "utf8"));
  const bootstrapCap = budget.generatedResumeBootstrapBytes;
  if (typeof bootstrapCap !== "number") fail("runtime-size-budget.json has no generatedResumeBootstrapBytes, so the headroom sentence cannot be checked against the cap it names");
  measured.headroom = bootstrapCap - measured.bootstrapRaw;

  // Each claim is a sentence in a file and the measurement it states. `number` is what the sentence says, `key` is what
  // this build measured, and `phrase` is the text that has to be there for the number to mean what the claim says.
  const readme = readFileSync(path.join(root, "README.md"), "utf8");
  // The docs are covered too, from the same build: a figure quoted in docs/ rots exactly like one quoted in the README,
  // and on 31 Dec 2026 one had (5,960 / 2,083 / 2,098 against 7,989 / 2,689 / 2,147) while this gate was green.
  const documents = Object.fromEntries([
    ["README.md", readme],
    ...readdirSync(path.join(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => [`docs/${name}`, readFileSync(path.join(root, "docs", name), "utf8")]),
  ]);
  const budgetGzip = JSON.parse(readFileSync(path.join(root, "perf-budgets.json"), "utf8")).inlineBootstrapGzipBytes;
  // The resumable page's three figures are measured by npm run test:perf, on the page shape the sentence describes, and
  // recorded there. They are not measured here: the default template's index carries async data, middleware, a counter
  // and an island, so its inline script is a different page, and building a second app here to measure the right one
  // would be a fourth ruler rather than one more claim.
  const readRecord = (name, producer) => {
    try {
      return JSON.parse(readFileSync(path.join(root, "scripts", "lib", name), "utf8"));
    } catch (error) {
      fail(`scripts/lib/${name} could not be read (${error.code ?? error.message}). It is written by ${producer}, which is `
        + "the only thing that measures those figures: run it, and the claim reads what it recorded. This check does not "
        + "measure that page itself, because building a second app here would be a second ruler for the same bytes.");
    }
  };
  const resumePage = readRecord("resume-page-figures.json", "npm run test:perf");
  const eventBound = readRecord("event-bound-figures.json", "npm run test:modes");

  // WHAT IS ASSERTED HERE, and what is not. Five of docs/resume-first.md's figures are checked (the two guardrails, the
  // resumable page's raw/gzip/payload, the event-bound total) plus one from halal-runtime.md when it is added. The rest
  // are a work list, named so the next pass starts from a list rather than an audit:
  //   docs/resume-first.md line 19, the click-hold history: 1,257 B raw, 1,588 B raw, 331 B, 235 B, 454 B gzip, 689 B
  //     gzip, 607 B raw, 97 B gzip, and the 14,933 B -> 15,540 B raw / 4,122 B -> 4,219 B gzip pair. Dated history.
  //   docs/resume-first.md, "32 names of 40 characters each add 1,584 B (measured at main cb8472d)". Dated, and measured
  //     on a page this build does not have.
  //   docs/halal-runtime.md, "100 KB". Not asserted: no build here produces that artifact, so it stays a manual figure.
  // Why each of those is manual rather than pending:
  //   - every millisecond figure (time to first effect, the observer tick, build times): machine-specific, printed by
  //     npm run test:perf and never asserted, so a docs sentence quoting one is a note about a machine, not a claim.
  //   - figures dated to a past commit ("measured at main cb8472d"): a record of a moment, not a statement about this
  //     build. Asserting them would fail forever and teach people to edit the check.
  //   - the click-hold history numbers (607 B raw, 454 B gzip, 689 B gzip): same class, they describe a change that has
  //     already landed.
  //   - anything about the live store or a third party: no build here can measure it.
  //   - the 32-event figures (6,360 B raw, 2,330 B gzip, 1,584 B for 32 long names): arithmetic on the pre-31-Dec
  //     baseline (5,960 + 400 raw, 2,083 + 247 gzip), not measurements, and this build has no page at the event bound to
  //     measure them on. They must be taken from a real page at the bound before they are quoted again; recomputing them
  //     from a moved baseline would inherit exactly the defect this coverage exists to end.
  const claims = [
    { label: "runtime chunk raw, together with the media chunk", phrase: /about (\d+) KB raw together/, number: null, key: "togetherKb" },
    { label: "runtime chunk raw in the same sentence", phrase: /about \d+ KB raw together on a default template build, ([\d,]+) B and [\d,]+ B raw/, number: null, key: "runtimeRaw" },
    { label: "media chunk raw in the same sentence", phrase: /about \d+ KB raw together on a default template build, [\d,]+ B and ([\d,]+) B raw/, number: null, key: "mediaRaw" },
    { label: "runtime chunk gzipped in the same sentence", phrase: /[\d,]+ B and [\d,]+ B raw, ([\d,]+) B and [\d,]+ B gzipped/, number: null, key: "runtimeGzip" },
    { label: "media chunk gzipped in the same sentence", phrase: /[\d,]+ B and [\d,]+ B raw, [\d,]+ B and ([\d,]+) B gzipped/, number: null, key: "mediaGzip" },
    // This tree's row, measured here.
    { label: "this tree's runtime chunk on disk", phrase: /This tree builds ([\d,]+) B on disk, [\d,]+ B gzipped and [\d,]+ B brotli/, number: null, key: "runtimeRaw" },
    { label: "this tree's runtime chunk gzipped", phrase: /This tree builds [\d,]+ B on disk, ([\d,]+) B gzipped and [\d,]+ B brotli/, number: null, key: "runtimeGzip" },
    { label: "this tree's runtime chunk brotli", phrase: /This tree builds [\d,]+ B on disk, [\d,]+ B gzipped and ([\d,]+) B brotli/, number: null, key: "runtimeBrotli" },
    { label: "this tree's media chunk raw", phrase: /and a media chunk of ([\d,]+) B raw, [\d,]+ B gzipped and [\d,]+ B brotli/, number: null, key: "mediaRaw" },
    { label: "this tree's media chunk gzipped", phrase: /and a media chunk of [\d,]+ B raw, ([\d,]+) B gzipped and [\d,]+ B brotli/, number: null, key: "mediaGzip" },
    { label: "this tree's media chunk brotli", phrase: /and a media chunk of [\d,]+ B raw, [\d,]+ B gzipped and ([\d,]+) B brotli/, number: null, key: "mediaBrotli" },
    // The published package's row, read from the record instead of from a build: no build here can produce it.
    { label: "the published package's runtime chunk on disk", phrase: /put ([\d,]+) B on disk, [\d,]+ B gzipped and [\d,]+ B brotli/, number: null, owner: () => published.figures.runtimeRaw, ownerSource: "published" },
    { label: "the published package's runtime chunk gzipped", phrase: /put [\d,]+ B on disk, ([\d,]+) B gzipped and [\d,]+ B brotli/, number: null, owner: () => published.figures.runtimeGzip, ownerSource: "published" },
    { label: "the published package's runtime chunk brotli", phrase: /put [\d,]+ B on disk, [\d,]+ B gzipped and ([\d,]+) B brotli/, number: null, owner: () => published.figures.runtimeBrotli, ownerSource: "published" },
    { label: "the published package's media chunk raw", phrase: /with a media chunk of ([\d,]+) B raw, [\d,]+ B gzipped and [\d,]+ B brotli/, number: null, owner: () => published.figures.mediaRaw, ownerSource: "published" },
    { label: "the published package's media chunk gzipped", phrase: /with a media chunk of [\d,]+ B raw, ([\d,]+) B gzipped and [\d,]+ B brotli/, number: null, owner: () => published.figures.mediaGzip, ownerSource: "published" },
    { label: "the published package's media chunk brotli", phrase: /with a media chunk of [\d,]+ B raw, [\d,]+ B gzipped and ([\d,]+) B brotli/, number: null, owner: () => published.figures.mediaBrotli, ownerSource: "published" },
    { label: "the page's weight in KiB", phrase: /carries about (\d+) KiB on disk/, number: null, key: "runtimeKib" },
    { label: "the inline bootstrap's worst case", phrase: /worst case at ([\d,]+) B raw/, number: null, key: "bootstrapRaw" },
    { label: "the bootstrap's raw headroom", phrase: /which leaves ([\d,]+) B of raw headroom/, number: null, key: "headroom" },
    { label: "the bootstrap budget the README names", phrase: /budgeted at ([\d,]+) B raw/, number: null, owner: () => bootstrapCap, ownerSource: "budget" },
    { label: "the docs' bootstrap raw guardrail", file: "docs/resume-first.md", phrase: /guardrails are ([\d,]+) B raw/, number: null, owner: () => bootstrapCap, ownerSource: "budget" },
    { label: "the docs' bootstrap gzip guardrail", file: "docs/resume-first.md", phrase: /guardrails are [\d,]+ B raw and ([\d,]+) B gzip/, number: null, owner: () => budgetGzip, ownerSource: "budget" },
    { label: "the docs' resumable page inline script, raw", file: "docs/resume-first.md", phrase: /ships ([\d,]+) B raw and [\d,]+ B gzip of inline script in the served HTML/, number: null, owner: () => resumePage.inlineRawBytes, ownerSource: "perf-record" },
    { label: "the docs' resumable page inline script, gzip", file: "docs/resume-first.md", phrase: /ships [\d,]+ B raw and ([\d,]+) B gzip of inline script in the served HTML/, number: null, owner: () => resumePage.inlineGzipBytes, ownerSource: "perf-record" },
    { label: "the docs' resumable page payload", file: "docs/resume-first.md", phrase: /beside a ([\d,]+) B JSON payload/, number: null, owner: () => resumePage.payloadBytes, ownerSource: "perf-record" },
    { label: "the docs' event-bound total, raw", file: "docs/resume-first.md", phrase: /serves ([\d,]+) B raw and [\d,]+ B gzip of inline script and event data in total/, number: null, owner: () => eventBound.inlineRawBytes, ownerSource: "modes-record" },
    { label: "the docs' event-bound total, gzip", file: "docs/resume-first.md", phrase: /serves [\d,]+ B raw and ([\d,]+) B gzip of inline script and event data in total/, number: null, owner: () => eventBound.inlineGzipBytes, ownerSource: "modes-record" },
  ];

  const { checked, problems } = collectClaimMismatches({
    claims,
    readme,
    documents,
    measured,
    sourceOf: (claim) => {
      if (claim.ownerSource === "published") {
        return `scripts/lib/published-figures.json, recorded from the resuxjs ${published.named} tarball at its release`;
      }
      if (claim.ownerSource === "budget") return "runtime-size-budget.json and perf-budgets.json";
      if (claim.ownerSource === "modes-record") {
        return `scripts/lib/event-bound-figures.json, measured ${eventBound.measuredAt} by \`${eventBound.command}\` on ${eventBound.page}`;
      }
      if (claim.ownerSource === "perf-record") {
        return `scripts/lib/resume-page-figures.json, measured ${resumePage.measuredAt} by \`${resumePage.command}\` on ${resumePage.page}`;
      }
      return path.relative(appRoot, String(claim.key).startsWith("media") ? media : runtime) + " and the served page";
    },
  });
  if (problems.length > 0) {
    // Every problem in one pass, not the first: a reader with four stale figures should learn that from one run.
    for (const problem of problems) {
      if (problem.kind === "missing-file") {
        console.error(
          `[docs-numbers] "${problem.label}" names ${problem.file}, which this run did not read, so it cannot be checked.\n`
          + "  Either the file is not in the list this gate reads or the claim's file is misspelled; a claim is never "
          + "checked against a different document than the one it names.",
        );
        continue;
      }
      if (problem.kind === "missing") {
        console.error(
          `[docs-numbers] ${problem.file} no longer states "${problem.label}" in the form this check knows: it looked for ${problem.phraseText} and found nothing.\n`
          + "  A claim that cannot be found is a failure, not a skip: either the sentence moved and this check goes with it, or the figure was removed and the check should be too.",
        );
        continue;
      }
      const claim = claims.find((entry) => entry.label === problem.label);
      const compared = claim?.ownerSource === "published" ? "the recorded release figure is" : "this build measured";
      console.error(
        `[docs-numbers] ${problem.file} says ${problem.stated} for "${problem.label}" and ${compared} ${problem.actual}.\n`
        + `  the sentence: ...${sentenceAround(documents[problem.file] ?? readme, problem.phrase)}\n`
        + `  read from: ${problem.source}`,
      );
    }
    fail(`${problems.length} of ${claims.length} claim(s) in README.md and docs/ do not match this build (listed above).`);
  }
  console.log(`[docs-numbers] ${checked} claim(s) in README.md and docs/ match: this tree builds runtime ${measured.runtimeRaw} B raw, ${measured.runtimeGzip} gzipped, ${measured.runtimeBrotli} brotli and media ${measured.mediaRaw} B raw, ${measured.mediaGzip} gzipped, ${measured.mediaBrotli} brotli; inline bootstrap ${measured.bootstrapRaw} B with ${measured.headroom} B of headroom; the published row is resuxjs ${published.named} at ${published.figures.runtimeRaw} / ${published.figures.runtimeGzip} / ${published.figures.runtimeBrotli} B.`);
} finally {
  rmSync(work, { recursive: true, force: true });
  for (const name of readdirSync(root)) {
    if (/^resuxjs-\d+\.\d+\.\d+\.tgz$/.test(name)) rmSync(path.join(root, name), { force: true });
  }
}
