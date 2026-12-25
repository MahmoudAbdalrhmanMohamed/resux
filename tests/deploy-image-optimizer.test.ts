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

async function scaffold(options: { imageUse: "server-route" | "none" }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-image-deploy-"));
  roots.push(root);
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "image-app", private: true, type: "module" }),
    "utf8",
  );
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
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
