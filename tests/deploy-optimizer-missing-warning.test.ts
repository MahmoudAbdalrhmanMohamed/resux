import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// A build can record that the app uses the image pipeline and still be deployed with none of the optimizer's packages
// reachable - a store layout that keeps them outside the walk from the app root, or a deploy stage that runs after
// node_modules is gone. The artifact then carries no optimizer and the image endpoint answers 501 on its first request,
// on a deploy that reported success. The deploy does not refuse that: whether an app may ship without the optimizer is
// the app owner's decision, and refusing would fail deploys that succeed today. It says so instead, and these tests hold
// both halves of that: the line prints on the path, and the build's exit code is still 0.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** The packages the deploy carries. None of them is installed here: that is the case under test. */
const optimizerPackages = new Set(["sharp", "detect-libc", "semver", "@img"]);

async function scaffold(options: { imageUse: "server-route" | "none" }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-optimizer-missing-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "image-app", private: true, type: "module" }), "utf8");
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
  await writeFile(path.join(root, "resux.config.ts"), 'export default defineResuxConfig({ deploy: { target: "node" } });\n', "utf8");

  // The app resolves `resuxjs` to this checkout and everything else to the repository's installed packages, so the build
  // runs as it does for any app. The optimizer's packages are deliberately left out: the deploy copies whatever the app
  // has installed, and this app has none of them where the deploy looks.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
  for (const entry of await readdir(path.join(repoRoot, "node_modules"))) {
    if (entry === "resuxjs" || optimizerPackages.has(entry)) continue;
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(root, "node_modules", entry), "dir").catch(() => undefined);
  }
  return root;
}

function build(root: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

it("says the image endpoint will answer 501 when the build recorded image use and no optimizer was carried", async () => {
  const root = await scaffold({ imageUse: "server-route" });
  const { status, output } = build(root);
  // The deploy does not refuse this, and it does not change the exit code: a deploy that succeeds today keeps
  // succeeding. What it must not do is stay silent.
  expect(status, output).toBe(0);
  expect(output, "the deploy carried no optimizer for a build that uses images and said nothing about it").toMatch(
    /this build recorded that the app uses the image pipeline, and none of the optimizer's packages/,
  );
  expect(output).toContain("sharp");
  expect(output).toContain("501");
  expect(output).toContain("The deploy succeeded and nothing was changed");
}, 240_000);

it("says nothing when the app does not use the image pipeline", async () => {
  // The other side of the same line: an app that renders no images carries no optimizer on purpose, and a warning here
  // would be noise on every such deploy.
  const root = await scaffold({ imageUse: "none" });
  const { status, output } = build(root);
  expect(status, output).toBe(0);
  expect(output).not.toMatch(/none of the optimizer's packages/);
}, 240_000);
