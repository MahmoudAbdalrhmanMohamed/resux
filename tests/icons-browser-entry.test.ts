import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
  let packageDir = process.env.RESUX_PACKAGE;
  if (!packageDir) {
    try {
      packageDir = path.dirname(fileURLToPath(import.meta.resolve("resuxjs/package.json")));
    } catch {
      packageDir = undefined;
    }
  }
  if (packageDir) {
    const target = path.join(root, "node_modules", "resuxjs");
    await mkdir(path.dirname(target), { recursive: true });
    await symlink(packageDir, target, "junction");
  }
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "assets", "icons"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "icons-browser-entry", type: "module" }));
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
import { Icon as EntryIcon } from "resuxjs/icons"
const count = ref(0)
</script>
<template><main><button @click="count++">{{ count }}</button><Icon name="tick" /><EntryIcon name="tick" /></main></template>`,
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
