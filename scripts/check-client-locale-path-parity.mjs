#!/usr/bin/env node
// The client's locale path rules answer what the server's answer, measured on the chunk an app ships.
//
// The rules exist twice: buildLocalePath in src/i18n/shared.ts, which the i18n module and the server render call, and a
// hand-kept copy inside the client runtime source reached by useClientI18n().localePath and the $localePath global.
// When the two drift, SSR and hydration build different URLs for the same call - and the tests that name localePath
// read the server copy, so they cannot see it. Two defects shipped this way on 27 Dec 2026: an unconfigured locale code
// returned the raw path on the client (a dead link where the server had a working one), and the client parsed its input
// with new URL(), so a leading "//" became an authority and the page was dropped.
//
// So this measures the artifact rather than the source. It packs the framework, builds a default-template app from it,
// takes the shipped localePath out of the app's runtime chunk, and compares it with dist/i18n/shared.js over every
// input, strategy and locale code below. Measured that way, the build before the fix differed from the server in 138 of
// 357 combinations; the build after it differed in none.
//
// Two rules, both deliberate:
//   - A chunk it cannot find, or a function it cannot lift out of it, is a failure. "Could not measure" and "measured
//     and agreed" must never look the same in a log, because a parity check that quietly stops measuring reports
//     success for the thing it was built to catch.
//   - A difference names the combination. "Client and server disagree" is a check people learn to ignore.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function fail(message) {
  console.error(`[locale-path-parity] ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}

/**
 * The one runtime chunk a built app carries.
 *
 * Exactly one: two would mean this is measuring whichever the directory listing happened to put first, and none means
 * the build changed shape and the check has nothing to say about the code.
 */
function shippedRuntimeChunk(appRoot) {
  const chunks = path.join(appRoot, ".output", "public", "__resux", "chunks");
  if (!existsSync(chunks)) {
    fail(`the built app has no ${path.relative(appRoot, chunks)} directory, so there is no shipped runtime chunk to measure`);
  }
  const found = readdirSync(chunks).filter((name) => /^runtime-client-.*\.mjs$/.test(name));
  if (found.length !== 1) {
    fail(`${found.length} runtime chunk(s) in ${path.relative(appRoot, chunks)} (${found.join(", ") || "none"}); this check measures the one an app ships, and it will not guess which`);
  }
  return path.join(chunks, found[0]);
}

/** The index of the brace that closes the one at `open`, or -1 when the source ends first. */
function closingBrace(source, open) {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** The body of a `function name(...) { ... }` or `const name = function (...) { ... }` in the chunk. */
function definition(source, name) {
  const starts = [`function ${name}(`, `function ${name} (`, `const ${name}=function`, `const ${name}=function (`]
    .map((prefix) => source.indexOf(prefix))
    .filter((at) => at >= 0);
  if (starts.length === 0) return null;
  const at = Math.min(...starts);
  const end = closingBrace(source, source.indexOf("{", at));
  if (end < 0) {
    fail(`the definition of ${name} in the shipped chunk is unbalanced, so this check cannot lift it out`);
  }
  return source.slice(at, end + 1);
}

/**
 * The client's localePath, lifted out of the shipped chunk with the helpers it calls.
 *
 * The build minifies, so the name is not stable: it is found from the one place the chunk exposes it - the
 * `localePath(to, locale = ref.value) { return <fn>(to, locale, config) }` member - and then the helpers that function
 * calls are pulled in the same way until nothing new is reachable. A missing piece is a failure, never a skip.
 */
async function shippedLocalePath(chunkPath, scratch) {
  const source = readFileSync(chunkPath, "utf8");
  const callSite = source.match(/localePath\(\w+,\w+=\w+\.value\)\{return (\w+)\(/);
  if (!callSite) {
    fail(`the shipped chunk exposes no localePath member this check can find, so it cannot tell which function the client answers with`);
  }
  const collected = new Map();
  const queue = [callSite[1]];
  while (queue.length > 0) {
    const name = queue.shift();
    if (collected.has(name)) continue;
    const body = definition(source, name);
    if (!body) continue;
    collected.set(name, body);
    for (const called of new Set([...body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]))) {
      if (called !== name && !collected.has(called)) queue.push(called);
    }
  }
  if (!collected.has(callSite[1])) {
    fail(`the function the shipped localePath calls (${callSite[1]}) is not defined in the chunk, so it cannot be lifted out`);
  }
  // Written to a module and imported rather than evaluated as a string: the code being run is a build artifact this
  // script has just produced, and importing it keeps that clear instead of putting an eval in a check.
  const modulePath = path.join(scratch, `lifted-locale-path-${process.pid}.mjs`);
  await writeFile(modulePath, `${[...collected.values()].join("\n")}\nexport { ${callSite[1]} as buildClientLocalePath };\n`, "utf8");
  let lifted;
  try {
    lifted = await import(pathToFileURL(modulePath).href);
  } catch (error) {
    fail(`the lifted functions do not parse on their own (${error instanceof Error ? error.message : String(error)}), so this check cannot evaluate them`);
  }
  if (typeof lifted.buildClientLocalePath !== "function") {
    fail("the lifted module exports no buildClientLocalePath, so this check cannot call what the client answers with");
  }
  return lifted.buildClientLocalePath;
}

// Every documented shape: the root, a nested path, a relative path, a doubled slash, three slashes, a query, a hash,
// both, an already-prefixed path in each locale, dot segments, a semicolon, empty, a space, a trailing slash.
const INPUTS = ["/", "/about", "about", "//about", "///x", "/a#b#c", "/a?x=1#h", "/ar/about", "/en/about", "/ar", "/../x", "/./x", "/a;b", "", "/a b", "/x/", "/about?q=1"];
// Every strategy the docs describe, and every code shape a caller can pass: a configured code, one that is not
// configured, one with surrounding whitespace, one in the wrong case, empty.
const CODES = ["en", "ar", "zz", " ar ", "EN", "", "AR"];
const STRATEGIES = ["prefix", "prefix_except_default", "no_prefix"];

const work = path.join(os.tmpdir(), `resux-locale-parity-${process.pid}`);
let tarball;
try {
  console.log("[locale-path-parity] packing the framework and building one default-template app");
  run(npm, ["run", "build"]);
  const packed = run(npm, ["pack"]).trim().split(/\r?\n/).findLast(Boolean);
  tarball = path.resolve(root, packed);
  if (!existsSync(tarball)) fail(`npm pack reported ${packed} and it is not on disk`);

  mkdirSync(work, { recursive: true });
  const appRoot = path.join(work, "app");
  execFileSync(process.execPath, [path.join(root, "dist", "create.js"), "app", "--template", "default", "--yes", "--no-install"], {
    cwd: work,
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync(npm, ["install", tarball, "--no-audit", "--no-fund"], { cwd: appRoot, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync(npm, ["run", "build"], { cwd: appRoot, stdio: ["ignore", "pipe", "pipe"] });

  const chunk = shippedRuntimeChunk(appRoot);
  const client = await shippedLocalePath(chunk, work);
  const server = (await import(pathToFileURL(path.join(root, "dist", "i18n", "shared.js")).href)).buildLocalePath;
  if (typeof server !== "function") {
    fail("dist/i18n/shared.js exports no buildLocalePath, so there is no server answer to compare against");
  }

  const locales = [{ code: "en", dir: "ltr" }, { code: "ar", dir: "rtl" }];
  let agreed = 0;
  const differences = [];
  for (const strategy of STRATEGIES) {
    const config = { locales, defaultLocale: "en", fallbackLocale: "en", strategy, messages: {} };
    for (const to of INPUTS) {
      for (const code of CODES) {
        const fromClient = client(to, code, config);
        const fromServer = server(to, code, config);
        if (fromClient === fromServer) {
          agreed += 1;
        } else {
          differences.push({ strategy, to, code, client: fromClient, server: fromServer });
        }
      }
    }
  }

  if (differences.length > 0) {
    const shown = differences.slice(0, 10).map((entry) =>
      `  strategy ${entry.strategy}, path ${JSON.stringify(entry.to)}, code ${JSON.stringify(entry.code)}: client ${JSON.stringify(entry.client)}, server ${JSON.stringify(entry.server)}`);
    fail(
      `the shipped client and the server build different locale paths in ${differences.length} of ${agreed + differences.length} combinations.\n`
      + shown.join("\n")
      + (differences.length > shown.length ? `\n  ...and ${differences.length - shown.length} more` : "")
      + `\n  measured on ${path.relative(appRoot, chunk)} against dist/i18n/shared.js`,
    );
  }
  console.log(`[locale-path-parity] the shipped client agrees with the server on all ${agreed} combinations (${INPUTS.length} paths x ${STRATEGIES.length} strategies x ${CODES.length} codes), measured on ${path.basename(chunk)}`);
} finally {
  rmSync(work, { recursive: true, force: true });
  if (tarball) rmSync(tarball, { force: true });
}
