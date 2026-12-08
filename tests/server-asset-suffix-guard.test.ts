import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// A bare fixture resolves a project-file `?raw`/`?inline` import inside Vite, so it cannot
// reproduce the real app failure (an absolute specifier left in the emitted server bundle).
// The suffix that fails identically in both places is `?worker`: on the server build it used
// to surface as a RangeError, and now it fails with a message that names the file and the way out.
async function buildWorkerFixture() {
  const root = path.join(os.tmpdir(), `resux-asset-suffix-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "resux-suffix-fixture"), { recursive: true });
  await writeFile(
    path.join(root, "node_modules", "resux-suffix-fixture", "package.json"),
    JSON.stringify({ name: "resux-suffix-fixture", version: "1.0.0", main: "index.js", type: "module" }),
  );
  await writeFile(path.join(root, "node_modules", "resux-suffix-fixture", "index.js"), "export const value = 1;\n");
  await writeFile(path.join(root, "node_modules", "resux-suffix-fixture", "worker.mjs"), "export const worker = true;\n");
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup lang="ts">
import WorkerCtor from 'resux-suffix-fixture/worker.mjs?worker'
</script>

<template><main><p>{{ typeof WorkerCtor }}</p></main></template>
`,
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n");
  return buildProject(root);
}

async function buildFailure(): Promise<string> {
  try {
    await buildWorkerFixture();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the server build accepted a ?worker import instead of failing");
}

async function buildClientEnhancementFixture() {
  const root = path.join(os.tmpdir(), `resux-asset-suffix-client-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "client-enhancements"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "resux-suffix-fixture"), { recursive: true });
  await writeFile(
    path.join(root, "node_modules", "resux-suffix-fixture", "package.json"),
    JSON.stringify({ name: "resux-suffix-fixture", version: "1.0.0", main: "index.js", type: "module" }),
  );
  await writeFile(path.join(root, "node_modules", "resux-suffix-fixture", "index.js"), "export const value = 1;\n");
  await writeFile(path.join(root, "node_modules", "resux-suffix-fixture", "worker.mjs"), "export const worker = true;\n");
  // A client-only module is exactly where the message sends people, so a suffix import there is legitimate
  // and must never be the file the failure points at.
  await writeFile(
    path.join(root, "client-enhancements", "reader.client.ts"),
    `import WorkerCtor from 'resux-suffix-fixture/worker.mjs?worker'\n\nexport function read() { return typeof WorkerCtor; }\n`,
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup lang="ts">
import WorkerCtor from 'resux-suffix-fixture/worker.mjs?worker'
</script>

<template><main><p>{{ typeof WorkerCtor }}</p></main></template>
`,
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n");
  return buildProject(root);
}

async function clientEnhancementFailure(): Promise<string> {
  try {
    await buildClientEnhancementFixture();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the server build accepted a ?worker import in a page instead of failing");
}

describe("server build: unsupported Vite asset suffixes fail loudly", () => {
  it("names the file and the suffix for ?worker instead of throwing a RangeError", async () => {
    const message = await buildFailure();
    expect(message).toContain("worker.mjs?worker");
    expect(message).toContain("?worker");
    expect(message).not.toContain("Maximum call stack size exceeded");
    expect(message.toLowerCase()).toContain("client-only");
    expect(message).toContain("?url");
    expect(message).toContain("pages/index.vue");
  }, 120000);

  it("points at the page, not at a client-only module that legitimately imports the suffix", async () => {
    const message = await clientEnhancementFailure();
    expect(message).toContain("pages/index.vue");
    expect(message).not.toContain("reader.client.ts");
  }, 120000);
});
