import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { runResuxCli } from "../src/cli.ts";
import { createResuxNodeHandler } from "resuxjs/node";

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

async function buildApp(name: string, extra: Record<string, string> = {}): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-hashed-runtime-${name}-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "pages/index.vue", `<script setup>\nimport { ref } from "resuxjs"\nconst count = ref(0)\nfunction add() { count.value += 1 }\n</script>\n<template><main><button @click="add">{{ count }}</button></main></template>`);
  await write(root, "pages/static.vue", "<template><main>static</main></template>");
  for (const [file, source] of Object.entries(extra)) {
    await write(root, file, source);
  }
  await buildProject(root, path.join(root, ".resux"));
  return root;
}

const HASHED = /\/__resux\/runtime\/runtime-client\.[0-9a-f]{10}\.mjs/;

describe("content-hashed runtime client", () => {
  it("emits the hashed file plus a fixed-name wrapper that re-imports it, and records the URL in the manifest", async () => {
    const root = await buildApp("emit");
    const client = path.join(root, ".resux", "client");
    const hashedFiles = (await readdir(path.join(client, "runtime"))).filter((name) => /^runtime-client\.[0-9a-f]{10}\.mjs$/.test(name));
    expect(hashedFiles).toHaveLength(1);
    const hashedBytes = await readFile(path.join(client, "runtime", hashedFiles[0]), "utf8");
    // The hashed entry re-exports the eager runtime from a Rollup chunk; the media handlers
    // live in a separate lazily imported media chunk.
    const chunkRef = hashedBytes.match(/from"\.\.\/chunks\/(runtime-client-[^"]+\.mjs)"/);
    expect(chunkRef).not.toBeNull();
    const eagerBytes = await readFile(path.join(client, "chunks", chunkRef![1]), "utf8");
    expect(eagerBytes.length).toBeGreaterThan(100000);
    const mediaChunks = (await readdir(path.join(client, "chunks"))).filter((name) => /^media-[^/]+\.mjs$/.test(name));
    expect(mediaChunks).toHaveLength(1);
    // The wrapper keeps pages cached by an older release working and, unlike a byte copy, stays correct
    // when the entry imports sibling chunks through depth-relative specifiers.
    expect(await readFile(path.join(client, "runtime-client.mjs"), "utf8")).toBe(`import "./runtime/${hashedFiles[0]}";\n`);
    const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
    expect(manifest).toContain(`export const runtimeClientSrc = "/__resux/runtime/${hashedFiles[0]}";`);
  }, 120000);

  it("builds the same name twice from the same sources", async () => {
    const first = await buildApp("same-a");
    const second = await buildApp("same-b");
    const read = async (root: string) => (await readdir(path.join(root, ".resux", "client", "runtime"))).find((name) => /^runtime-client\.[0-9a-f]{10}\.mjs$/.test(name));
    expect(await read(first)).toBe(await read(second));
  }, 120000);

  it("points every client module that imports the runtime at the hashed file, never at the fixed name", async () => {
    const root = await buildApp("modules", {
      "plugins/hello.client.ts": `export default defineResuxPlugin(() => {})\n`,
    });
    const client = path.join(root, ".resux", "client");
    const hashed = (await readdir(path.join(client, "runtime"))).find((name) => /^runtime-client\.[0-9a-f]{10}\.mjs$/.test(name))!;
    const modules: string[] = [];
    for (const dir of ["handlers", "plugins"]) {
      for (const name of await readdir(path.join(client, "runtime", dir)).catch(() => [] as string[])) {
        modules.push(await readFile(path.join(client, "runtime", dir, name), "utf8"));
      }
    }
    expect(modules.length).toBeGreaterThan(0);
    const importing = modules.filter((source) => source.includes("runtime-client"));
    expect(importing.length).toBeGreaterThan(0);
    for (const source of importing) {
      expect(source).toContain(`/__resux/runtime/${hashed}`);
      expect(source).not.toContain('"/__resux/runtime-client.mjs"');
    }
  }, 120000);

  it("serves the hashed URL in the eager script and in the resume boot data, and serves the file", async () => {
    const root = await buildApp("serve");
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => {
      nodeHandler(request, response);
    });
    const home = await (await fetch(`${origin}/`)).text();
    const urls = home.match(new RegExp(HASHED.source, "g")) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    expect(home).not.toContain("/__resux/runtime-client.mjs");
    const bootData = home.match(/id="__rxb"[^>]*>([^<]*)</);
    expect(bootData).not.toBeNull();
    expect(JSON.parse(bootData![1]).r).toMatch(HASHED);
    const asset = await fetch(`${origin}${urls[0]}`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain("javascript");
    const stubSource = await asset.text();
    const servedChunkRef = stubSource.match(/from"\.\.\/chunks\/(runtime-client-[^"]+\.mjs)"/);
    expect(servedChunkRef).not.toBeNull();
    const eagerAsset = await fetch(`${origin}/__resux/chunks/${servedChunkRef![1]}`);
    expect(eagerAsset.status).toBe(200);
    expect((await eagerAsset.text()).length).toBeGreaterThan(100000);
    const legacy = await fetch(`${origin}/__resux/runtime-client.mjs`);
    expect(legacy.status).toBe(200);
    const hashedName = urls[0].split("/").pop()!;
    expect(await legacy.text()).toBe(`import "./runtime/${hashedName}";\n`);
  }, 120000);

  it("adds a long-cache rule for the hashed folder to an existing nitro.config.ts, once", async () => {
    const root = path.join(os.tmpdir(), `resux-hashed-runtime-config-${Date.now()}`);
    await write(root, "package.json", JSON.stringify({ name: "cfg", private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }));
    await write(root, "pages/index.vue", "<template><main>Home</main></template>");
    await write(root, "resux.config.ts", "export default defineResuxConfig({})\n");
    await write(
      root,
      "nitro.config.ts",
      `export default {\n  routeRules: {\n    "/__resux/runtime-client.mjs": { headers: { "cache-control": "public, max-age=31536000, immutable" } },\n    "/api/**": { headers: { "cache-control": "no-store" } }\n  }\n};\n`,
    );
    await runResuxCli(["prepare", root]);
    const once = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(once).toContain('"/__resux/runtime/**"');
    await runResuxCli(["prepare", root]);
    const twice = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(twice.match(/"\/__resux\/runtime\/\*\*"/g)).toHaveLength(1);
    const template = await readFile(path.resolve(__dirname, "../templates/default/nitro.config.ts"), "utf8");
    expect(template).toContain('"/__resux/runtime/**"');
    expect(template).toMatch(/^\s*compressPublicAssets: true,$/m);

    // A config without an "/api/**" rule still gets the runtime rule, inserted at the top of routeRules.
    const bare = path.join(os.tmpdir(), `resux-hashed-runtime-config-bare-${Date.now()}`);
    await write(bare, "package.json", JSON.stringify({ name: "cfg-bare", private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }));
    await write(bare, "pages/index.vue", "<template><main>Home</main></template>");
    await write(bare, "resux.config.ts", "export default defineResuxConfig({})\n");
    await write(
      bare,
      "nitro.config.ts",
      `export default {\n  routeRules: {\n    "/**": { headers: { "cache-control": "no-store" } }\n  }\n};\n`,
    );
    await runResuxCli(["prepare", bare]);
    const patched = await readFile(path.join(bare, "nitro.config.ts"), "utf8");
    expect(patched).toContain('"/__resux/runtime/**"');
  }, 120000);
});
