import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" fill="currentColor"/></svg>`;

let root = "";
let warnings: string[] = [];
let publicFiles: string[] = [];

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "resux-icons-browser-entry-"));
  // The fixture builds through the package exports map, so it needs the framework's own package directory linked in,
  // the way a consumer installs it. RESUX_PACKAGE overrides it for a run against a packed tarball.
  // A copy, not a symlink: an install is what the client build resolves against, and a symlink sends the resolver back
  // into the source checkout where the package's own exports map no longer applies.
  const packageDir = process.env.RESUX_PACKAGE ?? path.resolve(import.meta.dirname, "..");
  {
    const target = path.join(root, "node_modules", "resuxjs");
    await mkdir(target, { recursive: true });
    await cp(path.join(packageDir, "package.json"), path.join(target, "package.json"));
    await cp(path.join(packageDir, "dist"), path.join(target, "dist"), { recursive: true });
  }
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "assets", "icons"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "icons-browser-entry", type: "module", dependencies: { resuxjs: "1.10.3" } }));
  await writeFile(path.join(root, "assets", "icons", "logo.svg"), LOGO);
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default { modules: [["resuxjs/icons", { aliases: { tick: "custom:logo" } }]] };`,
  );
  // The click handler is what puts a client bundle in .output/public; without one this test would prove nothing about
  // what the browser graph imports.
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup>
import { registerStaticIcon } from "resuxjs/icons"
const count = ref(0)
// A side effect keeps the icons entry in the client graph, which is what an app that registers icons at runtime does.
registerStaticIcon("probe-icon", { viewBox: "0 0 24 24", body: '<path d="M4 4h16v16H4z" fill="currentColor"/>' })
const picked = ref("lucide:check")
</script>
<template><main><button @click="count++">{{ count }}</button><Icon name="tick" /><Icon :name="picked" /></main></template>`,
  );

  const warn = vi.spyOn(console, "warn");
  const error = vi.spyOn(console, "error");
  const log = vi.spyOn(console, "log");
  try {
    await buildProject(root);
  } finally {
    warnings = [...warn.mock.calls, ...error.mock.calls, ...log.mock.calls]
      .map((call) => call.map((part) => String(part)).join(" "));
    warn.mockRestore();
    error.mockRestore();
    log.mockRestore();
  }

  // The browser-served output of a project build. Anything the client graph imports ends up here.
  const clientDir = path.join(root, ".resux", "client");
  publicFiles = await listFiles(clientDir);
}, 120_000);

afterAll(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true });
  }
});

it("builds a client bundle for a page that uses an icon", () => {
  expect(publicFiles.filter((file) => /\.(?:m?js)$/.test(file)).length).toBeGreaterThan(0);
});

it("prints no browser-compatibility externalization warning for the icons files", () => {
  const externalized = warnings.filter((line) => line.includes("externalized for browser compatibility"));
  expect(externalized).toEqual([]);
});

it("ships no node: builtin reference in anything the browser is served", async () => {
  const hits: string[] = [];
  for (const relative of publicFiles.filter((file) => /\.(?:m?js)$/.test(file))) {
    const text = await readFile(path.join(root, ".resux", "client", relative), "utf8");
    if (text.includes("node:fs") || text.includes("node:path") || text.includes("node:module")) {
      hits.push(relative);
    }
  }
  expect(hits).toEqual([]);
});

async function listFiles(directory: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await listFiles(path.join(directory, entry.name), relative));
    } else {
      files.push(relative);
    }
  }
  return files;
}
