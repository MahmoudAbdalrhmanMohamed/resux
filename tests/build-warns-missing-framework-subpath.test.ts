import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { canonicalInstalledPath } from "../dist/installed-package.js";

// A `resuxjs/<subpath>` import is left out of the server bundle and resolved from the app's framework install when the
// route runs, so the build says so when that install does not ship the subpath. The install is not always under the app
// root: npm hoists the package to the nearest node_modules above the app, which is what every workspace and every app in
// a subdirectory of a repository has. The check read `<app root>/node_modules/resuxjs/dist`, found no install there, and
// told the user their route would fail at request time - while the module resolved from the parent install and ran.
//
// These tests build a real app in that layout and read what the build printed. The hoisted app is not a symlinked
// checkout: a symlink takes a different path, the framework is bundled instead of externalised, and the check never runs.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function hoistedApp(options: { subpath: string; shipsAs?: "file" | "index-mjs" }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-hoisted-install-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "workspace", private: true }), "utf8");
  // The framework is installed at the workspace root, which is where npm puts it for a workspace or any app in a
  // subdirectory. It is the repository's own package and dist, copied: a symlink to the checkout takes a different
  // path in the build and would not exercise this one.
  const frameworkRoot = path.join(root, "node_modules", "resuxjs");
  await mkdir(frameworkRoot, { recursive: true });
  await cp(path.join(repoRoot, "package.json"), path.join(frameworkRoot, "package.json"));
  await cp(path.join(repoRoot, "dist"), path.join(frameworkRoot, "dist"), { recursive: true });
  if (options.shipsAs === "index-mjs") {
    await mkdir(path.join(frameworkRoot, "dist", options.subpath), { recursive: true });
    await writeFile(path.join(frameworkRoot, "dist", options.subpath, "index.mjs"), "export const shipped = true;\n", "utf8");
  }
  const app = path.join(root, "app");
  await mkdir(path.join(app, "pages"), { recursive: true });
  await mkdir(path.join(app, "server", "api"), { recursive: true });
  await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "app", private: true, type: "module" }), "utf8");
  await writeFile(path.join(app, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  await writeFile(
    path.join(app, "server", "api", "thumb.ts"),
    `import * as shipped from "resuxjs/${options.subpath}";\n\nexport default defineEventHandler(() => ({ ok: true, keys: Object.keys(shipped).length }));\n`,
    "utf8",
  );
  await writeFile(
    path.join(app, "resux.config.ts"),
    'export default defineResuxConfig({ deploy: { target: "node" } });\n',
    "utf8",
  );
  return app;
}

function build(app: string): string {
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: app,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
  });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  return `${result.stdout}\n${result.stderr}`;
}

it("does not warn about a subpath the framework install above the app ships", async () => {
  const app = await hoistedApp({ subpath: "runtime" });
  const output = build(app);
  // The install is at the parent, the file is there, and the route resolves it: there is nothing to report.
  expect(output).not.toContain("is external to the server bundle");
}, 240_000);

it("does not warn about a subpath shipped as <subpath>/index.mjs", async () => {
  // A directory entry is the common shape and `.mjs` is a shape a package may ship instead of `.js`. A reader that knows
  // only `<subpath>.js`, `<subpath>/index.js` and `<subpath>.mjs` calls this one missing, on a build that is fine.
  const app = await hoistedApp({ subpath: "shipped-as-mjs", shipsAs: "index-mjs" });
  const output = build(app);
  expect(output).not.toContain("is external to the server bundle");
}, 240_000);

it("warns about a subpath the install does not ship, naming the files it looked for and where they are listed", async () => {
  const app = await hoistedApp({ subpath: "not-shipped" });
  const output = build(app);
  expect(output).toContain('"resuxjs/not-shipped" is external to the server bundle');
  // The files it looked for, in the install it read: a directory entry is the common shape, so naming only
  // `<subpath>.js` sends the reader to a file no install has.
  expect(output).toContain("node_modules/resuxjs/dist/not-shipped/index.js");
  expect(output).toContain("node_modules/resuxjs/dist/not-shipped/index.mjs");
  // And where the shipped subpaths are listed, so the advice is actionable.
  expect(output).toContain("node_modules/resuxjs/package.json");
  // The install is above the app root, so the one normalised form is absolute - a relative path there would be a row of
  // "../" the reader has to resolve in their head - and it is written with forward slashes on every platform, because a
  // Windows build printed the same file as `\\?\C:\...` and the reader compared it against the docs.
  // The one normalised form: forward slashes, absolute because the install sits above the app root. The expectation is
  // computed by the shipped helper rather than typed with this host's separator, so it is the same form on every
  // platform - a native expectation is what the Windows run failed on.
  const installRoot = path.dirname(app);
  // The expectation is the canonical form of the file, built the way the product builds it, rather than describeInstalledPath
  // applied to a raw root: that compared the product's answer to itself and hid a form the runner disagreed about.
  const lookedFor = path.join(installRoot, "node_modules", "resuxjs", "dist", "not-shipped", "index.js");
  expect(output).toContain(canonicalInstalledPath(lookedFor).split(/[\\/]/).join("/"));
  expect(output).not.toContain("\\?\\");
}, 240_000);
