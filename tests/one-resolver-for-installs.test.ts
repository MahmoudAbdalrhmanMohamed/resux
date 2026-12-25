import { access, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The hoisted-install fix landed three times, once per call site: the compiler's framework subpath check, the deploy's
// optimizer copy and the halal dependency manifest read each grew its own twenty lines of "resolve it the way Node
// resolves it". src/installed-package.ts is that answer now. A call site that goes back to its own copy is not a style
// problem: the three copies drifted apart once already, and two of them were wrong about the same layout.
//
// These tests do not read the source for a pattern. They mock the shared resolver's answer and require each call site's
// behaviour to follow it. Every fixture below has the package installed where a copy would find it, so a call site that
// resolves the package itself answers from the filesystem and disagrees with the one answer the framework is supposed to
// have.

const repoRoot = path.resolve(import.meta.dirname, "..");
const consulted: string[] = [];

vi.mock("../src/installed-package.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/installed-package.js")>();
  return {
    ...actual,
    resolveInstalledPackage: (_appRoot: string, name: string) => {
      consulted.push(name);
      // The one answer the framework has here: nothing is installed. Every fixture below installs it anyway.
      return { status: "absent" as const };
    },
  };
});

const { buildProject } = await import("../src/compiler/index.js");
const { copyImageOptimizer } = await import("../src/deploy/node.js");
const { scanDependencyMetadata } = await import("../src/halal-core/scanner/scanDependencies.js");

const roots: string[] = [];

beforeEach(() => {
  consulted.length = 0;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

const exists = (target: string): Promise<boolean> => access(target).then(() => true, () => false);

async function installPackage(modules: string, name: string, manifest: Record<string, unknown>): Promise<string> {
  const directory = path.join(modules, ...name.split("/"));
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "package.json"), JSON.stringify(manifest), "utf8");
  return directory;
}

it("the halal scan reads a dependency manifest through the shared resolver", async () => {
  const root = await tempRoot("resux-one-resolver-halal-");
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", private: true, dependencies: { spins: "1.0.0" } }),
    "utf8",
  );
  // A dependency whose name says nothing and whose manifest says everything: only a reader of that manifest can refuse
  // it. A copy of the resolver inside the scanner finds spins and hands its description to the keyword rules; the shared
  // resolver says nothing is installed, and the scanner is allowed only that answer.
  // The fixture installs it where a copy would find it on purpose: with nothing installed, a copy and the shared
  // resolver would both answer "absent" and this test would pass on the copy - a proxy, which is what it is here to
  // avoid. Both answers have to be reachable for the assertion to mean anything.
  await installPackage(path.join(root, "node_modules"), "spins", {
    name: "spins",
    version: "1.0.0",
    description: "casino slots and sports betting engine",
    keywords: ["casino", "betting"],
  });

  const metadata = scanDependencyMetadata(root);

  expect(
    metadata,
    "the halal scan resolved the dependency itself instead of through src/installed-package.ts",
  ).toEqual([]);
  expect(consulted, "the halal scan never asked the shared resolver").toContain("spins");
}, 30_000);

it("the deploy copies the image optimizer through the shared resolver", async () => {
  const root = await tempRoot("resux-one-resolver-deploy-");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "image-app", private: true }), "utf8");
  const modules = path.join(root, "node_modules");
  const platform = process.platform === "win32" ? "win32" : process.platform;
  const names = ["sharp", "@img/colour", "detect-libc", "semver", `@img/sharp-${platform}-${process.arch}`];
  if (platform !== "win32") names.push(`@img/sharp-libvips-${platform}-${process.arch}`);
  // Installed where a copy would find them, for the same reason as the halal fixture: a copy would return these six
  // names and a copy of the artifact's sharp, so "carried nothing" can only come from the shared answer.
  for (const name of names) await installPackage(modules, name, { name, version: "1.0.0" });

  const artifact = path.join(root, ".output", "server", "node_modules");
  const carried = await copyImageOptimizer(root, artifact);

  expect(
    carried,
    "the deploy resolved the optimizer itself instead of through src/installed-package.ts",
  ).toEqual([]);
  expect(await exists(path.join(artifact, "sharp")), "the deploy copied sharp without asking the shared resolver").toBe(false);
  expect(consulted, "the deploy never asked the shared resolver").toContain("sharp");
}, 30_000);

it("the compiler reads the framework install through the shared resolver", async () => {
  const root = await tempRoot("resux-one-resolver-compiler-");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "workspace", private: true }), "utf8");
  // The framework is installed above the app - a workspace, or any app in a subdirectory of a repository - and its dist
  // ships no such subpath. A copy of the resolver inside the compiler finds that install and warns; the shared resolver
  // says the framework is not installed at all, so the check has nothing to report.
  // Installed where a copy would find it on purpose: a copy warns about this install, so a silent build can only mean
  // the compiler asked the shared resolver, which is the one thing this test is measuring.
  const frameworkRoot = path.join(root, "node_modules", "resuxjs");
  await mkdir(frameworkRoot, { recursive: true });
  await cp(path.join(repoRoot, "package.json"), path.join(frameworkRoot, "package.json"));
  await cp(path.join(repoRoot, "dist"), path.join(frameworkRoot, "dist"), { recursive: true });
  const app = path.join(root, "app");
  await mkdir(path.join(app, "pages"), { recursive: true });
  await mkdir(path.join(app, "server", "api"), { recursive: true });
  await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "app", private: true, type: "module" }), "utf8");
  await writeFile(path.join(app, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  await writeFile(
    path.join(app, "server", "api", "thumb.ts"),
    'import * as shipped from "resuxjs/no-such-subpath-for-the-shared-resolver-test";\n\n'
      + "export default defineEventHandler(() => ({ ok: true, keys: Object.keys(shipped).length }));\n",
    "utf8",
  );
  await writeFile(path.join(app, "resux.config.ts"), 'export default defineResuxConfig({ deploy: { target: "node" } });\n', "utf8");

  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((value) => String(value)).join(" "));
  };
  try {
    await buildProject(app);
  } finally {
    console.warn = originalWarn;
  }

  const subpathWarnings = warnings.filter((line) => line.includes("is external to the server bundle"));
  expect(
    subpathWarnings,
    "the compiler resolved the framework install itself instead of through src/installed-package.ts",
  ).toEqual([]);
  expect(consulted, "the compiler never asked the shared resolver").toContain("resuxjs");
}, 120_000);
