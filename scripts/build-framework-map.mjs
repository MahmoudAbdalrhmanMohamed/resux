// The framework map: what this repository actually contains, generated from the repository instead of remembered.
// A hand-maintained list of modules, hooks and entry points goes stale the first week nobody updates it, and a stale
// map is worse than none because it reads like documentation. Everything here is read from src/, package.json, the
// built entry points and the built CLI's own help output; anything that cannot be derived is named in the "Left out"
// section rather than guessed.
//
// Each entry's row comes from the built module, not from the entry's source text. Reading the source meant a name the
// entry re-exports counted only if the pattern happened to match, a name defined in a sibling module and re-exported
// counted for nothing, and - because the pattern was line-anchored over the whole file - a generated file embedded in a
// template literal counted as an export of the entry that embeds it. The built module's own keys cannot be wrong about
// what it exports, and its declaration file cannot be wrong about the types.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The repository gitignores docs/ (the documentation site lives in its own repository), so the map sits at the
// root next to AGENTS.md, which is where a reader of the rules looks next.
const outputFile = path.join(projectRoot, "framework-map.md");

async function walk(directory, files = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(absolute, files);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      files.push(absolute);
    }
  }
  return files;
}

const sources = await walk(path.join(projectRoot, "src"));
// Deterministic across machines: a locale-dependent comparison would make the CI drift check depend on the runner.
const byName = (left, right) => left.localeCompare(right, "en");
const relative = (file) => path.relative(projectRoot, file).split(path.sep).join("/");
const read = (file) => readFile(file, "utf8");

/**
 * Names Node's CommonJS interop puts on a namespace that are not exports of the module.
 *
 * The row lists what a consumer can import by name, and neither of these is that. `module.exports` is not a valid
 * identifier, and Node attaches it to the namespace of a CommonJS entry on some versions and not others - Node 22.19 and
 * 22.24 gave ./vue-runtime 172 names, Node 24 gave 173 with this one added, which is how one row read differently on a
 * runner than on a workstation. `__esModule` is the marker the transpiler that produced the file sets for the interop to
 * read; it is not part of the module's surface either.
 */
const INTEROP_NAMES = new Set(["module.exports", "__esModule"]);

/**
 * The names a built entry exports at runtime: the module's own keys.
 *
 * This is the module the package points at, loaded the way a consumer loads it, so the answer is what a consumer sees -
 * `default` included when there is one, and nothing a template literal or a comment merely mentions.
 */
async function runtimeExportNames(builtFile) {
  if (!existsSync(builtFile)) {
    throw new Error(`The map reads each entry's built module, and ${relative(builtFile)} is not there. Run "npm run build" first.`);
  }
  let module;
  try {
    module = await import(pathToFileURL(builtFile).href);
  } catch (error) {
    // A missing file is caught above; this is the rest of it - a build that stopped halfway, or a dependency of the entry
    // that is not there. Either way the map cannot be written, and saying so beats a stack trace from inside dist/.
    throw new Error(`The map imports each built entry, and importing ${relative(builtFile)} failed. Run "npm run build" and try again. ${error?.message ?? String(error)}`);
  }
  return Object.keys(module).filter((name) => !INTEROP_NAMES.has(name) && /^[A-Za-z_$][\w$]*$/.test(name));
}

/**
 * The names an entry's declaration file exports, with its re-export and `export *` chains resolved.
 *
 * A built entry's types are not all in one file: `export * from "./x.js"` and `export { T } from "./y.js"` are how a
 * rollup keeps a deep surface readable, and an entry whose declaration is one line of `export *` still exports hundreds
 * of types. Following the chain is what makes those rows real; a file is read once, so a diamond terminates.
 */
async function typeExportNames(declarationFile, seen = new Set()) {
  if (seen.has(declarationFile) || !existsSync(declarationFile)) {
    return new Set();
  }
  seen.add(declarationFile);
  const text = await read(declarationFile);
  const names = new Set();
  for (const match of text.matchAll(/^export\s+(?:declare\s+)?(?:const|let|var|function|class|type|interface|enum|namespace)\s+(\w+)/gm)) {
    names.add(match[1]);
  }
  for (const match of text.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*"[^"]*")?/gm)) {
    for (const raw of match[1].split(",")) {
      const name = raw.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop() ?? "";
      if (/^\w+$/.test(name)) {
        names.add(name);
      }
    }
  }
  if (/^export\s+default\b/m.test(text)) {
    names.add("default");
  }
  for (const match of text.matchAll(/^export\s+\*\s+from\s+"([^"]+)"/gm)) {
    const target = path.resolve(path.dirname(declarationFile), match[1].replace(/\.js$/, ".d.ts"));
    for (const name of await typeExportNames(target, seen)) {
      names.add(name);
    }
  }
  return names;
}

// 1. Public entry points, and what each one exports.
const pkg = JSON.parse(await read(path.join(projectRoot, "package.json")));
const entries = [];
for (const [key, value] of Object.entries(pkg.exports ?? {})) {
  const target = typeof value === "string" ? value : value?.import;
  if (!target || !target.startsWith("./dist/")) continue;
  const builtFile = path.join(projectRoot, target);
  const runtime = await runtimeExportNames(builtFile);
  const types = await typeExportNames(builtFile.replace(/\.js$/, ".d.ts"));
  entries.push({ key, target, exported: [...new Set([...runtime, ...types])].sort(byName) });
}
entries.sort((a, b) => byName(a.key, b.key));

// 2. Modules and the config key each one answers to.
const modules = [];
for (const file of sources) {
  const text = await read(file);
  if (!text.includes("defineResuxModule")) continue;
  const configKey = text.match(/configKey:\s*"([^"]+)"/)?.[1] ?? "(none)";
  const defaults = text.match(/defaults:\s*\{([\s\S]*?)\n {2}\},/)?.[1] ?? "";
  const defaultKeys = [...defaults.matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]);
  modules.push({ file: relative(file), configKey, defaultKeys: [...new Set(defaultKeys)].sort(byName) });
}
modules.sort((a, b) => byName(a.file, b.file));

// 3. Hooks: every name the code dispatches, so a module author can see the real dispatch points. A registration is not
// a dispatch point: hooks.hook("x") with nothing calling it gives a module author no callback, and counting it here made
// the section's own first line false for a name that is registered and never called. Registrations are collected apart
// so the map can name them as registrations instead of listing them as hooks.
const hooks = new Set();
const registered = new Set();
for (const file of sources) {
  const text = await read(file);
  for (const match of text.matchAll(/callHook\(\s*"([^"]+)"/g)) hooks.add(match[1]);
  for (const match of text.matchAll(/hook\(\s*"([^"]+)"/g)) registered.add(match[1]);
}
const registeredOnly = [...registered].filter((name) => !hooks.has(name)).sort(byName);

// 4. CLI commands and their flags, from the built CLI's own help. The build has to exist; if it does not, the section
// says so instead of listing commands from memory.
let cli = { available: false, commands: [] };
try {
  const bin = path.join(projectRoot, "dist", "bin.js");
  const help = execFileSync(process.execPath, [bin, "--help"], { encoding: "utf8", timeout: 30_000 });
  const commands = [];
  for (const line of help.split("\n")) {
    const match = line.match(/^ {2}([a-z][a-z-]*) {2,}(\S.*)$/);
    if (match) commands.push({ name: match[1], summary: match[2].trim() });
  }
  cli = { available: commands.length > 0, commands };
} catch {
  cli = { available: false, commands: [] };
}

const lines = [];
lines.push(
  "# Framework map",
  "",
  "Generated by `node scripts/build-framework-map.mjs` from this repository: `src/`, `package.json` and the built CLI's own help output. Do not edit by hand - a CI job regenerates it and fails on any difference, so a stale map is a failed build rather than a wrong answer.",
  "",
  "## Public entry points",
  "",
  "| Export | Built file | Exports |",
  "| --- | --- | --- |",
);
for (const entry of entries) {
  lines.push(`| \`${entry.key}\` | \`${entry.target}\` | ${entry.exported.length ? entry.exported.map((name) => `\`${name}\``).join(", ") : "(no top-level value exports)"} |`);
}
lines.push(
  "",
  "## Modules",
  "",
  "| File | Config key | Defaults |",
  "| --- | --- | --- |",
);
for (const module of modules) {
  lines.push(`| \`${module.file}\` | \`${module.configKey}\` | ${module.defaultKeys.length ? module.defaultKeys.map((key) => `\`${key}\``).join(", ") : "(none declared inline)"} |`);
}
lines.push(
  "",
  "## Hooks",
  "",
  "Every hook name the code dispatches, in alphabetical order. A hook not in this list is not dispatched anywhere.",
  "",
  [...hooks].sort(byName).map((hook) => `\`${hook}\``).join(", "),
  "",
  ...(registeredOnly.length
    ? [
        `Registered but never dispatched: ${registeredOnly.map((name) => `\`${name}\``).join(", ")}. A registration is not a dispatch point - nothing calls these, so a module that registers one is never called back. Listed here so the name is not mistaken for a hook.`,
        "",
      ]
    : []),
  "## CLI commands",
  "",
);
if (cli.available) {
  lines.push("| Command | Summary |");
  lines.push("| --- | --- |");
  for (const command of cli.commands) lines.push(`| \`${command.name}\` | ${command.summary.replace(/\|/g, "\\|")} |`);
} else {
  lines.push("Not derived: the built CLI did not produce a command list, so this section is empty rather than guessed.");
}
lines.push(
  "",
  "## Left out",
  "",
  "- Config keys with their types and defaults: the types live in TypeScript declarations that this script does not read, and a regex over them would be a guess.",
  "- Runtime size and performance budgets: those are measured by `scripts/report-runtime-metrics.mjs` and `scripts/test-perf-budgets.mjs`, which report against the build rather than describing it here.",
  "- Per-command flags: the CLI's own `--help` is the source for those, and copying them here would be a second copy to keep true.",
);

await mkdir(path.dirname(outputFile), { recursive: true });
await writeFile(outputFile, `${lines.join("\n")}\n`, "utf8");
console.log(`[framework-map] wrote ${path.relative(projectRoot, outputFile)} (${entries.length} entries, ${modules.length} modules, ${hooks.size} hooks, ${cli.commands.length} commands)`);
