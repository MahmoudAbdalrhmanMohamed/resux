// Proves the client runtime behaviour against the bytes that actually ship, not against src.
//
// The vitest probes in tests/ load the runtime through the workspace's own "resuxjs/runtime" link, which reads this
// tree's build output. That is the right thing for a fix in progress and the wrong thing for a review: the question
// there is what the packed tarball does. This script packs the framework, unpacks the tarball into a temp directory,
// imports getClientRuntimeSource() from that copy, and runs the same three probes against it. No registry and no
// install step are involved, so it proves the shipped files and nothing about our construction of a node_modules.
//
// Run it after any change to the client runtime: `npm run probe:packed`. It prints the byte length of the source it
// loaded, so a run that silently loaded nothing cannot pass as green.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { Window } from "happy-dom";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

// Nothing here is spawned by name. A command looked up on PATH is a command the environment can substitute, which is
// what the scanner flags; both steps below run a binary we already hold a path to - the running node, and this file's
// own reader for the archive - so the probe's behaviour cannot change with the PATH it was started under.
function npmCliPath() {
  const candidates = [
    resolve(dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    resolve(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`cannot find npm's cli next to ${process.execPath}; looked in ${candidates.join(", ")}`);
  return found;
}

// A tar reader small enough to keep in the repo, so unpacking the tarball needs no tar binary: 512-byte headers, an
// octal size, the ustar prefix for long names, and the GNU longname and pax entries that carry paths over 100 bytes.
//
// This is a reader for the tarball npm just produced, unpacked into a directory this harness owns. It is not a
// general-purpose extractor and should not be reached for as one: symlink and hardlink entries are dropped rather
// than followed or recreated, checksums are not verified, and malformed or truncated input is not detected - it
// yields a short or empty file, which surfaces later as an import error instead of a clear one here. Path traversal
// is the one thing it does defend against, because that defence costs nothing.
function extractTarball(tarballPath, destination) {
  const archive = gunzipSync(readFileSync(tarballPath));
  const text = (buffer, start, length) => buffer.toString("utf8", start, start + length).replace(/\0.*$/s, "");
  let offset = 0;
  let longName = null;
  let paxPath = null;
  while (offset + 512 <= archive.length) {
    // The archive ends with zero blocks; a zero header is not an entry.
    let zeroHeader = true;
    for (let i = offset; i < offset + 512; i++) if (archive[i] !== 0) { zeroHeader = false; break; }
    if (zeroHeader) break;
    const sizeField = text(archive, offset + 124, 12).trim();
    const size = sizeField ? parseInt(sizeField, 8) : 0;
    if (!Number.isFinite(size)) throw new Error(`bad tar size at ${offset}`);
    const type = archive[offset + 156] === 0 ? "0" : String.fromCharCode(archive[offset + 156]);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (type === "L") {
      longName = text(archive, dataStart, size).replace(/\0+$/, "");
    } else if (type === "x") {
      const body = archive.toString("utf8", dataStart, dataEnd);
      const match = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body);
      if (match) paxPath = match[1];
    } else if (type === "0" || type === "7") {
      const prefix = text(archive, offset + 345, 155);
      const name = paxPath || longName || (prefix ? `${prefix}/${text(archive, offset, 100)}` : text(archive, offset, 100));
      const root = resolve(destination);
      const target = resolve(root, name);
      // Compared as a relative path, not as a string prefix with a separator glued on: on win32 a separator is a
      // backslash, so a prefix check with "/" refuses every legitimate entry there while proving nothing extra here.
      const inside = relative(root, target);
      if (inside === "" || inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside)) {
        throw new Error(`tar entry escapes the destination: ${name}`);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, archive.subarray(dataStart, dataEnd));
      longName = null;
      paxPath = null;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
}

// A page scope whose mount writes a global state key it declares. With the mount mark this sets up once and the
// deferred value still lands on the page.
const REMOUNT = `
  globalThis.__rxSetups = 0;
  const page = createClientComponent({
    id: "m1", name: "Page", handlers: [],
    template: [{ type: "element", tag: "span", attrs: [{ kind: "static", name: "id", value: "n" }], events: [],
      children: [{ type: "interpolation", expression: "probe.value", bindingId: "b0" }] }],
    async script(ctx) {
      globalThis.__rxSetups++;
      const probe = ctx.useGlobalState("probe", () => 0);
      ctx.onMounted(() => { if (globalThis.__rxSetups <= 8) probe.value = 7; });
      return { probe };
    }
  });
  globalThis.importComponent = async () => page;
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: { s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: ["probe"], asyncData: {} } },
    modules: { m1: "/m1.mjs" },
    globalState: { probe: 0 }
  };
  document.body.innerHTML = '<span data-rx-page data-rx-resume-at-load="true"><span id="n"><span data-rx-text="s1:b0">0</span></span></span>';
  const settle = () => new Promise((r) => setTimeout(r, 120));
  globalThis.__RESUX_RESUME_PAGE_SCOPES__();
  await settle();
  t("page scope set up once", globalThis.__rxSetups === 1, "setups=" + globalThis.__rxSetups);
  t("the deferred write is on the page", document.querySelector("#n").textContent === "7", "shown=" + document.querySelector("#n").textContent);
`;

// A mount that throws must not leave the scope marked as mounting: the mark is cleared in a finally, so a later
// write to a declared key still resumes the scope and lands on the page.
const FAILURE_REFRESH = `
  globalThis.__rxSetups = 0;
  const page = createClientComponent({
    id: "m1", name: "Page", handlers: [],
    template: [{ type: "element", tag: "span", attrs: [{ kind: "static", name: "id", value: "n" }], events: [],
      children: [{ type: "interpolation", expression: "probe.value", bindingId: "b0" }] }],
    async script(ctx) {
      globalThis.__rxSetups++;
      if (globalThis.__rxSetups === 1) throw new Error("setup boom");
      const probe = ctx.useGlobalState("probe", () => 0);
      return { probe };
    }
  });
  globalThis.importComponent = async () => page;
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: { s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: ["probe"], asyncData: {} } },
    modules: { m1: "/m1.mjs" },
    globalState: { probe: 0 }
  };
  document.body.innerHTML = '<span data-rx-page data-rx-resume-at-load="true"><span id="n"><span data-rx-text="s1:b0">0</span></span></span>';
  const settle = () => new Promise((r) => setTimeout(r, 120));
  globalThis.__RESUX_RESUME_PAGE_SCOPES__();
  await settle();
  t("first setup ran and threw", globalThis.__rxSetups === 1, "setups=" + globalThis.__rxSetups);
  const probe = useClientGlobalState("probe", () => 0);
  probe.value = 5;
  await settle();
  t("scope resumed after the failure", globalThis.__rxSetups === 2, "setups=" + globalThis.__rxSetups);
  t("refresh landed on the page", document.querySelector("#n").textContent === "5", "shown=" + document.querySelector("#n").textContent);
`;

// A server-rendered parent with slots, not yet resumed, whose setup writes a declared global key, mounted through the
// slot path: the parent's record is created by prepareSlotProviders, so that call site needs the same mark.
const SLOT_PARENT = `
  globalThis.__rxParentSetups = 0;
  const parent = createClientComponent({
    id: "mp", name: "Parent", handlers: [],
    template: [{ type: "element", tag: "section", attrs: [{ kind: "static", name: "id", value: "p" }], events: [],
      children: [{ type: "interpolation", expression: "probe.value", bindingId: "b0" }] }],
    async script(ctx) {
      globalThis.__rxParentSetups++;
      const probe = ctx.useGlobalState("probe", () => 0);
      ctx.onMounted(() => { if (globalThis.__rxParentSetups <= 8) probe.value = probe.value + 1; });
      return { probe };
    }
  });
  globalThis.importComponent = async () => parent;
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: {
      p1: { id: "p1", moduleId: "mp", props: {}, state: {}, globalStateKeys: ["probe"], asyncData: {} },
      c1: { id: "c1", moduleId: "mc", props: {}, state: {}, globalStateKeys: [], asyncData: {},
            slots: { default: { ref: "p1:mp:s0", locals: {} } } }
    },
    modules: { mp: "/mp.mjs", mc: "/mc.mjs" },
    globalState: { probe: 0 }
  };
  document.body.innerHTML = '<section id="p"></section>';
  const settle = () => new Promise((r) => setTimeout(r, 120));
  await prepareSlotProviders("c1");
  await settle();
  t("parent scope set up once", globalThis.__rxParentSetups === 1, "parentSetups=" + globalThis.__rxParentSetups);
`;

const CASES = [
  { name: "remount: a mount-time global-state write does not re-run setup", body: REMOUNT },
  { name: "failure-refresh: a mount that throws leaves the scope resumable", body: FAILURE_REFRESH },
  { name: "slot-parent: a slot parent's mount-time write does not re-run its setup", body: SLOT_PARENT },
];

const workDir = mkdtempSync(join(tmpdir(), "resux-packed-probe-"));
try {
  execFileSync(process.execPath, [npmCliPath(), "pack", "--json", "--pack-destination", workDir], { cwd: repoRoot, stdio: "pipe" });
  const tarball = readdirSync(workDir).find((f) => f.endsWith(".tgz"));
  if (!tarball) throw new Error("npm pack produced no tarball");
  extractTarball(join(workDir, tarball), workDir);
  const packageDir = join(workDir, "package");
  // The unpacked package's own imports (h3 and the rest) resolve through this tree's node_modules, so the probe needs
  // no registry and no install step: the runtime source still comes out of the tarball, only its dependencies are ours.
  symlinkSync(join(repoRoot, "node_modules"), join(workDir, "node_modules"), "dir");

  const runtimeEntry = join(packageDir, "dist/runtime/index.js");
  const { getClientRuntimeSource } = await import(pathToFileURL(runtimeEntry).href);
  const source = getClientRuntimeSource()
    .replaceAll("import.meta", "({env:{DEV:false}})")
    .replace(/^export \{[^}]*\};?\s*$/gm, "")
    .replace(/^export (?=(async )?(function|const|let|var|class))/gm, "");
  console.log(`[packed-probe] tarball ${tarball}`);
  console.log(`[packed-probe] loaded client runtime source from the packed package: ${source.length} B`);

  let failures = 0;
  for (const testCase of CASES) {
    const window = new Window({ url: "http://localhost/" });
    try {
      window.eval(source);
      const body = testCase.body.replaceAll("\\", "\\\\").replaceAll("`", "\\`");
      const script = "(async () => { const out = []; const t = (name, pass, detail) => out.push({ name, pass: !!pass, detail: String(detail) }); "
        + body + "; return out; })()";
      const results = await window.eval(script);
      if (results.length === 0) throw new Error(`${testCase.name}: probe ran no assertions`);
      for (const result of results) {
        const ok = !!result.pass;
        if (!ok) failures++;
        console.log(`[packed-probe] ${ok ? "PASS" : "FAIL"} ${testCase.name} :: ${result.name} :: ${result.detail}`);
      }
    } finally {
      await window.happyDOM.close();
    }
  }
  if (failures > 0) {
    console.error(`[packed-probe] ${failures} assertion(s) failed against the packed tarball`);
    process.exitCode = 1;
  } else {
    console.log("[packed-probe] all assertions passed against the packed tarball");
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
