import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// A layout with no node_modules at all - Yarn PnP is the one that ships like this - leaves the scanner nothing to read,
// so every declared dependency is judged by its name alone. The report that follows looks like a clean one, which is why
// the build says what it could not read and what that means for the gate.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function app(options: { install: boolean }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-no-install-"));
  roots.push(root);
  if (options.install) {
    const modules = path.join(root, "node_modules");
    await mkdir(path.join(modules, "resuxjs"), { recursive: true });
    await cp(path.join(repoRoot, "package.json"), path.join(modules, "resuxjs", "package.json"));
    await cp(path.join(repoRoot, "dist"), path.join(modules, "resuxjs", "dist"), { recursive: true });
    await mkdir(path.join(modules, "spins"), { recursive: true });
    await writeFile(
      path.join(modules, "spins", "package.json"),
      JSON.stringify({ name: "spins", version: "1.0.0", description: "casino slots and sports betting engine", keywords: ["casino"], main: "index.js" }),
      "utf8",
    );
  }
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "pnp-app", private: true, type: "module", dependencies: { resuxjs: "^1.18.3", spins: "1.0.0" } }),
    "utf8",
  );
  await writeFile(
    path.join(root, "resux.config.ts"),
    'export default defineResuxConfig({ deploy: { target: "node" } });\n',
    "utf8",
  );
  return root;
}

function build(root: string): string {
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
  });
  return `${result.stdout}\n${result.stderr}`;
}

it("says what it could not read when the project has no install to read", async () => {
  const root = await app({ install: false });
  const output = build(root);
  expect(output).toContain("No dependency manifest could be read");
  // What it means, not just that something is odd: the gate is judging by name alone and the report is weaker.
  expect(output).toContain("judged by name alone");
  expect(output).toContain("the halal report is weaker than it looks");
  expect(output).toContain("Yarn PnP");
}, 240_000);

it("stays silent for a normal install", async () => {
  const root = await app({ install: true });
  const output = build(root);
  expect(output).not.toContain("No dependency manifest could be read");
}, 240_000);

it("records the unread dependency metadata in the signed report, not only in the log", async () => {
  const root = await app({ install: false });
  build(root);
  // The artifact a person checks. Declared dependencies with none read is the weaker gate, and a report that says
  // nothing about it is indistinguishable from a clean one.
  const report = JSON.parse(await readFile(path.join(root, ".resux", "halal-report.json"), "utf8"));
  expect(report.dependencyMetadata).toEqual({ declared: expect.any(Number), read: 0 });
  expect(report.dependencyMetadata.declared).toBeGreaterThan(0);
}, 240_000);

it("records how many manifests it did read for a normal install", async () => {
  const root = await app({ install: true });
  build(root);
  const report = JSON.parse(await readFile(path.join(root, ".resux", "halal-report.json"), "utf8"));
  expect(report.dependencyMetadata.declared).toBeGreaterThan(0);
  expect(report.dependencyMetadata.read).toBe(report.dependencyMetadata.declared);
}, 240_000);
