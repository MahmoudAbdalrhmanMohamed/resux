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
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";

const repoRoot = new URL("..", import.meta.url).pathname;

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
  execFileSync("npm", ["pack", "--json", "--pack-destination", workDir], { cwd: repoRoot, stdio: "pipe" });
  const tarball = readdirSync(workDir).find((f) => f.endsWith(".tgz"));
  if (!tarball) throw new Error("npm pack produced no tarball");
  execFileSync("tar", ["-xzf", join(workDir, tarball), "-C", workDir], { stdio: "pipe" });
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
