import { spawnSync } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { nodeDeployModule } from "../src/deploy/node.js";

// Whether a deployment carries the image optimizer is decided by the build, not by a deploy-time grep of the app's
// source. The grep looked at six roots - pages, components, layouts, islands, app.vue, error.vue - so an app whose only
// image use was a server route deployed without sharp and answered 501 at the image endpoint, on a deploy that reported
// success. These tests build a real app and read the artifact the deploy step wrote: the assertion is what the artifact
// carries, not a string in the manifest.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

const exists = (target: string): Promise<boolean> => access(target).then(() => true, () => false);

async function scaffold(options: { imageUse: "server-route" | "page-tag" | "none" }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-image-deploy-"));
  roots.push(root);
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "image-app", private: true, type: "module" }),
    "utf8",
  );
  await mkdir(path.join(root, "pages"), { recursive: true });
  // A page that renders `<ResuxImg>` is the ordinary way to ask for an image, and it is the app's own source: the build
  // has to record that use with no composable call anywhere in the project.
  await writeFile(
    path.join(root, "pages", "index.vue"),
    options.imageUse === "page-tag"
      ? '<template><main><ResuxImg src="/logo.webp" width="8" /></main></template>\n'
      : "<template><main><h1>hi</h1></main></template>\n",
    "utf8",
  );
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await writeFile(
    path.join(root, "server", "api", "thumb.ts"),
    options.imageUse === "server-route"
      ? 'import { useResuxImage } from "resuxjs/runtime";\n\nexport default defineEventHandler(() => ({ src: String(useResuxImage("/logo.svg", { width: 8 })) }));\n'
      : "export default defineEventHandler(() => ({ ok: true }));\n",
    "utf8",
  );
  await writeFile(
    path.join(root, "resux.config.ts"),
    'export default defineResuxConfig({ deploy: { target: "node" } });\n',
    "utf8",
  );

  // The app resolves `resuxjs` to this checkout and everything else to the repository's installed packages: a symlinked
  // node_modules alone has no `resuxjs` entry, and the nitro build needs one.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
  // The packages the deploy carries beside the optimizer are real copies. The deploy copies whatever the app has
  // installed under those names, and `cp` refuses to copy a symlinked directory into the artifact, which is what a
  // symlinked node_modules would hand it.
  const carried = ["sharp", "detect-libc", "semver", path.join("@img", "colour")];
  // The platform binary too: sharp without it cannot load, and the deploy refuses to ship that, so a fixture that
  // carries sharp alone is a fixture for the refusal rather than for the carry.
  for (const entry of await readdir(path.join(repoRoot, "node_modules", "@img")).catch(() => [])) {
    if (entry.startsWith("sharp-")) carried.push(path.join("@img", entry));
  }
  const carriedNames = new Set(["resuxjs", "sharp", "detect-libc", "semver", "@img"]);
  for (const entry of await readdir(path.join(repoRoot, "node_modules"))) {
    if (carriedNames.has(entry)) continue;
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(root, "node_modules", entry), "dir").catch(() => undefined);
  }
  for (const name of carried) {
    await cp(path.join(repoRoot, "node_modules", name), path.join(root, "node_modules", name), {
      recursive: true,
      dereference: true,
    }).catch(() => undefined);
  }
  return root;
}

/**
 * The same app with the framework installed the way a workspace installs it: at the workspace root, one directory above
 * the app, with nothing under the app's own node_modules. That is the layout npm produces for a workspace and for any
 * app in a subdirectory of a repository, and it is the one where a copy step that reads `<app root>/node_modules` finds
 * no optimizer to carry.
 */
async function scaffoldHoisted(options: { imageUse: "server-route" | "none"; binaries?: boolean }): Promise<{ root: string; app: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-image-deploy-hoisted-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "workspace", private: true }), "utf8");
  const modules = path.join(root, "node_modules");
  await mkdir(modules, { recursive: true });
  // The repository's own package and dist, copied: a symlinked checkout takes a different path in the build and would
  // not exercise this one.
  await mkdir(path.join(modules, "resuxjs"), { recursive: true });
  await cp(path.join(repoRoot, "package.json"), path.join(modules, "resuxjs", "package.json"));
  await cp(path.join(repoRoot, "dist"), path.join(modules, "resuxjs", "dist"), { recursive: true });
  // The optimizer and what it needs, where a hoisted install puts them: beside the framework, not beside the app.
  const carried = ["sharp", "detect-libc", "semver", path.join("@img", "colour")];
  if (options.binaries !== false) {
    for (const entry of await readdir(path.join(repoRoot, "node_modules", "@img")).catch(() => [])) {
      if (entry.startsWith("sharp-")) carried.push(path.join("@img", entry));
    }
  }
  for (const name of carried) {
    await cp(path.join(repoRoot, "node_modules", name), path.join(modules, name), {
      recursive: true,
      dereference: true,
    }).catch(() => undefined);
  }
  const app = path.join(root, "app");
  await mkdir(path.join(app, "pages"), { recursive: true });
  await mkdir(path.join(app, "server", "api"), { recursive: true });
  await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "image-app", private: true, type: "module" }), "utf8");
  await writeFile(path.join(app, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  await writeFile(
    path.join(app, "server", "api", "thumb.ts"),
    options.imageUse === "server-route"
      ? 'import { useResuxImage } from "resuxjs/runtime";\n\nexport default defineEventHandler(() => ({ src: String(useResuxImage("/logo.svg", { width: 8 })) }));\n'
      : "export default defineEventHandler(() => ({ ok: true }));\n",
    "utf8",
  );
  await writeFile(
    path.join(app, "resux.config.ts"),
    'export default defineResuxConfig({ deploy: { target: "node" } });\n',
    "utf8",
  );
  return { root, app };
}

function buildApp(root: string): void {
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
  });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
}

function buildExpectingFailure(root: string): string {
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
  });
  expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
  return `${result.stdout}\n${result.stderr}`;
}

const optimizerPath = (root: string): string => path.join(root, ".output", "server", "node_modules", "sharp");
const manifestPath = (root: string): string => path.join(root, ".resux", "server", "manifest.mjs");

async function deploy(root: string): Promise<void> {
  // Whatever the bundler copied, the question here is what the deploy step decides, so the artifact starts without the
  // optimizer and only the deploy can put it there.
  await rm(optimizerPath(root), { recursive: true, force: true });
  await nodeDeployModule.postBuild({
    appRoot: root,
    outDir: path.join(root, ".resux"),
    env: process.env,
    nitroPreset: null,
    target: "node",
  });
}

it("carries the optimizer when the only image use is a server route", async () => {
  const root = await scaffold({ imageUse: "server-route" });
  buildApp(root);
  await deploy(root);
  // The behaviour: the artifact this deploy produced can transform an image.
  expect(await exists(optimizerPath(root))).toBe(true);
}, 240_000);

it("carries the optimizer when the only image use is a rendered <ResuxImg>", async () => {
  // The tag the renderer draws is `ResuxImg`; `ResuxImage` is not a component. The build used to record image use by
  // looking for `ResuxImage`, so an app whose pages rendered images through the component and never called the
  // composable recorded nothing, deployed without the optimizer, and answered 501 at the image endpoint on a deploy
  // that reported success.
  const root = await scaffold({ imageUse: "page-tag" });
  buildApp(root);
  await deploy(root);
  expect(await exists(optimizerPath(root))).toBe(true);
}, 240_000);

it("carries the optimizer when the framework is installed above the app", async () => {
  const { app } = await scaffoldHoisted({ imageUse: "server-route" });
  buildApp(app);
  // The deploy reads the build's decision and copies from the install Node resolves, not from a path under the app that
  // a hoisted install never fills.
  await deploy(app);
  expect(await exists(optimizerPath(app))).toBe(true);
}, 240_000);

it("refuses to deploy sharp without the native binary it loads", async () => {
  // A pnpm store keeps a transitive package inside the framework's own node_modules, so sharp resolves from the app root
  // and the platform binary beside it does not. Copying the half that resolves deploys a sharp that cannot load, on a
  // deploy that reported success, so the deploy refuses - and the build fails with a message that names the package and
  // what to do.
  const { app } = await scaffoldHoisted({ imageUse: "server-route", binaries: false });
  const output = buildExpectingFailure(app);
  expect(output).toMatch(/carried sharp but not every package it loads/);
  expect(output).toMatch(/@img\/sharp-/);
}, 240_000);

it("leaves the optimizer behind when the app does not use the image pipeline", async () => {
  const root = await scaffold({ imageUse: "none" });
  buildApp(root);
  await deploy(root);
  expect(await exists(optimizerPath(root))).toBe(false);
  // The build records the answer even when it is no, so a deploy can tell "this build needed nothing" from "this
  // artifact predates the flag".
  expect(await readFile(manifestPath(root), "utf8")).toContain("export const usesImagePipeline = false;");
}, 240_000);

it("carries the optimizer for an artifact built before the flag existed", async () => {
  const root = await scaffold({ imageUse: "none" });
  buildApp(root);
  // An artifact from an older build: no flag to read.
  const manifest = await readFile(manifestPath(root), "utf8");
  await writeFile(manifestPath(root), manifest.replace(/export const usesImagePipeline = (true|false);\n/, ""), "utf8");
  await deploy(root);
  expect(await exists(optimizerPath(root))).toBe(true);
}, 240_000);
