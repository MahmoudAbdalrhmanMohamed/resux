// Finds packages a serverless function imports at run time but does not contain.
//
// Resux stores each compiled page as a source string inside a payload module
// (`.resux/server/mN.mjs`), so an import written in a page, such as
// `import { googleFont } from "resuxjs/fonts"`, is not a module edge that a bundler or Vercel's file tracer
// can see. This check reads those strings too, resolves every bare specifier against the function's own
// node_modules, and follows static imports through the packages it reaches. Whatever it cannot resolve would
// fail with ERR_MODULE_NOT_FOUND in production.
import { readdir, readFile, stat } from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";

const SOURCE_FILE = /\.(?:mjs|cjs|js)$/;
const MAX_FILES = 4000;
const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

// Quotes may be escaped (`\"`) because page modules live inside string literals.
const QUOTE = String.raw`\\*["']`;
const SPECIFIER = String.raw`([^"'\\\s]+)`;
const STATIC_PATTERNS = [
  new RegExp(String.raw`\b(?:import|export)\b[^"'\`;]*?\bfrom\s*${QUOTE}${SPECIFIER}${QUOTE}`, "g"),
  new RegExp(String.raw`\bimport\s*${QUOTE}${SPECIFIER}${QUOTE}`, "g"),
];
const DYNAMIC_PATTERNS = [
  new RegExp(String.raw`\bimport\(\s*${QUOTE}${SPECIFIER}${QUOTE}\s*\)`, "g"),
  new RegExp(String.raw`\brequire\(\s*${QUOTE}${SPECIFIER}${QUOTE}\s*\)`, "g"),
];

function isBareSpecifier(specifier) {
  if (specifier.startsWith(".") || specifier.startsWith("/") || builtins.has(specifier)) {
    return false;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(specifier)) {
    return false;
  }
  return /^(?:@[\w.-]+\/)?[\w.-]+(?:\/[^\s]*)?$/.test(specifier);
}

export function extractSpecifiers(text) {
  const found = { static: new Set(), dynamic: new Set(), relative: new Set() };
  for (const [kind, patterns] of [["static", STATIC_PATTERNS], ["dynamic", DYNAMIC_PATTERNS]]) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(text)) !== null) {
        const specifier = match[1];
        if (isBareSpecifier(specifier)) {
          found[kind].add(specifier);
        } else if (kind === "static" && specifier.startsWith(".")) {
          found.relative.add(specifier);
        }
      }
    }
  }
  return found;
}

function splitSpecifier(specifier) {
  const parts = specifier.split("/");
  const nameLength = specifier.startsWith("@") ? 2 : 1;
  return { name: parts.slice(0, nameLength).join("/"), subpath: parts.slice(nameLength).join("/") };
}

async function isFile(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(directory) {
  try {
    return (await stat(directory)).isDirectory();
  } catch {
    return false;
  }
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

// Picks the file an export target points to, preferring the import, node and default conditions.
function pickExportTarget(target) {
  if (typeof target === "string") {
    return target;
  }
  if (Array.isArray(target)) {
    for (const entry of target) {
      const picked = pickExportTarget(entry);
      if (picked) {
        return picked;
      }
    }
    return null;
  }
  if (target && typeof target === "object") {
    for (const condition of ["import", "node", "default", "module"]) {
      if (condition in target) {
        const picked = pickExportTarget(target[condition]);
        if (picked) {
          return picked;
        }
      }
    }
  }
  return null;
}

async function resolvePackageEntry(packageDir, manifest, subpath) {
  const key = subpath ? `./${subpath}` : ".";
  if (manifest.exports !== undefined && manifest.exports !== null) {
    const exportsMap = typeof manifest.exports === "string" || Array.isArray(manifest.exports) || !Object.keys(manifest.exports).some((entry) => entry.startsWith("."))
      ? { ".": manifest.exports }
      : manifest.exports;
    let target = exportsMap[key];
    if (target === undefined) {
      for (const [pattern, value] of Object.entries(exportsMap)) {
        const star = pattern.indexOf("*");
        if (star === -1) {
          continue;
        }
        const prefix = pattern.slice(0, star);
        const suffix = pattern.slice(star + 1);
        if (key.startsWith(prefix) && key.endsWith(suffix) && key.length >= pattern.length - 1) {
          const picked = pickExportTarget(value);
          if (picked) {
            target = picked.replace("*", key.slice(prefix.length, key.length - suffix.length));
          }
          break;
        }
      }
    }
    const picked = pickExportTarget(target);
    if (!picked) {
      return null;
    }
    const file = path.join(packageDir, picked);
    return (await isFile(file)) ? file : null;
  }
  const candidates = subpath
    ? [path.join(packageDir, subpath), path.join(packageDir, `${subpath}.js`), path.join(packageDir, subpath, "index.js")]
    : [manifest.module, manifest.main, "index.js"].filter(Boolean).map((entry) => path.join(packageDir, entry));
  for (const candidate of candidates) {
    if (await isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function findPackageDir(fromDir, name, functionRoot) {
  let current = fromDir;
  for (;;) {
    const candidate = path.join(current, "node_modules", name);
    if (await isFile(path.join(candidate, "package.json"))) {
      return candidate;
    }
    if (current === functionRoot || path.dirname(current) === current) {
      return null;
    }
    current = path.dirname(current);
  }
}

async function collectOwnModules(directory, found) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules") {
      continue;
    }
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectOwnModules(full, found);
    } else if (SOURCE_FILE.test(entry.name)) {
      found.push(full);
    }
  }
}

/**
 * @param {string} functionRoot Directory of one serverless function (it holds its own node_modules).
 * @returns {Promise<Array<{ specifier: string, from: string, reason: string }>>}
 */
export async function findUnresolvedRuntimeImports(functionRoot) {
  const problems = [];
  const seenFiles = new Set();
  const reported = new Set();
  const queue = [];

  const report = (specifier, importer, reason) => {
    const key = `${specifier}\u0000${importer}`;
    if (!reported.has(key)) {
      reported.add(key);
      problems.push({ specifier, from: path.relative(functionRoot, importer).split(path.sep).join("/"), reason });
    }
  };

  async function visitSpecifier(specifier, importerFile) {
    const { name, subpath } = splitSpecifier(specifier);
    const packageDir = await findPackageDir(path.dirname(importerFile), name, functionRoot);
    if (!packageDir) {
      report(specifier, importerFile, `package "${name}" is not in the function's node_modules`);
      return;
    }
    const manifest = await readJson(path.join(packageDir, "package.json"));
    const entry = manifest ? await resolvePackageEntry(packageDir, manifest, subpath) : null;
    if (!entry) {
      report(specifier, importerFile, `"${specifier}" does not resolve inside package "${name}"`);
      return;
    }
    queue.push({ file: entry, own: false });
  }

  // The bundler already resolved the function's real modules (index.mjs, chunks), and bundled library code is
  // full of import-like text in comments and strings. The page modules are the part it cannot see, so those are
  // the starting points: the payload modules under `.resux/server`.
  const ownFiles = [];
  const payloadRoot = path.join(functionRoot, ".resux", "server");
  if (await isDirectory(payloadRoot)) {
    await collectOwnModules(payloadRoot, ownFiles);
  }
  for (const file of ownFiles) {
    queue.push({ file, own: true });
  }
  if (process.env.RESUX_GUARD_DEBUG === "1") {
    const specifiers = new Set();
    for (const file of ownFiles) {
      const found = extractSpecifiers(await readFile(file, "utf8"));
      for (const entry of [...found.static, ...found.dynamic]) {
        specifiers.add(entry);
      }
    }
    console.log(`[guard-debug] payload files=${ownFiles.length} specifiers=${[...specifiers].join(",")}`);
    const { spawnSync } = await import("node:child_process");
    const { cpSync, mkdtempSync } = await import("node:fs");
    const os = await import("node:os");
    const isolated = path.join(mkdtempSync(path.join(os.tmpdir(), "guard-iso-")), "fn");
    cpSync(functionRoot, isolated, { recursive: true, dereference: true });
    for (const spec of ["resuxjs/runtime", "resuxjs/fonts"]) {
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(spec)}); console.log("ok")`], { cwd: isolated, encoding: "utf8" });
      console.log(`[guard-debug] import ${spec} from ISOLATED function copy: exit=${run.status} ${(run.stdout + run.stderr).split("\n").filter(Boolean).slice(0, 3).join(" | ").slice(0, 300)}`);
    }
    console.log(`[guard-debug] node_modules=${(await readdir(path.join(functionRoot, "node_modules")).catch(() => [])).join(",")}`);
  }

  while (queue.length > 0) {
    const { file, own } = queue.shift();
    if (seenFiles.has(file)) {
      continue;
    }
    seenFiles.add(file);
    if (seenFiles.size > MAX_FILES) {
      break;
    }
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const found = extractSpecifiers(text);
    // Dynamic imports in a dependency are usually optional or lazy (that is how resuxjs loads its build-time
    // font libraries), so only the function's own modules are held to them.
    const bare = own ? [...found.static, ...found.dynamic] : [...found.static];
    for (const specifier of bare) {
      await visitSpecifier(specifier, file);
    }
    if (!own) {
      for (const relative of found.relative) {
        const base = path.resolve(path.dirname(file), relative);
        for (const candidate of [base, `${base}.js`, `${base}.mjs`, path.join(base, "index.js")]) {
          if (await isFile(candidate)) {
            queue.push({ file: candidate, own: false });
            break;
          }
        }
      }
    }
  }
  return problems;
}

export function formatUnresolvedImports(label, problems) {
  const packages = [...new Set(problems.map((problem) => splitSpecifier(problem.specifier).name))];
  const lines = problems.map((problem) => `  - "${problem.specifier}" imported by ${problem.from}: ${problem.reason}`);
  return `${label} imports packages it does not contain (${packages.join(", ")}). It would fail with ERR_MODULE_NOT_FOUND at run time:\n${lines.join("\n")}`;
}
