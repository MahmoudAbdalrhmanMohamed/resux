import { describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildProject } from "resuxjs/compiler";
import { renderDocument } from "../src/runtime/index.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

// The media guide documents a top-level `image: { provider, quality, format, cache, densities, providers }` block, and
// the client reads those settings from `runtimeConfig.public.image` - `readClientImageConfig` looks there and nowhere
// else. The block used to be read by nothing: the build warned that the key was not recognised and the client kept
// every default, which a test that only checks "the config resolves" would happily pass. So this builds a real project
// and asserts the value in the payload the browser parses.
describe("a top-level image block reaches the browser payload", () => {
  it("carries the configured provider and quality into the document payload", async () => {
    const root = path.join(os.tmpdir(), `resux-image-payload-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(
      path.join(root, "resux.config.ts"),
      `export default {
  image: { provider: "resux", quality: 82, format: "webp", densities: [1, 2] },
};\n`,
      "utf8",
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      `<script setup lang="ts">\nconst count = ref(0)\n</script>\n<template><button @click="count++">Count: {{ count }}</button></template>\n`,
      "utf8",
    );

    await buildProject(root);

    const manifest = await import(`${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`);
    const runtimeConfig = manifest.runtimeConfig as { public?: { image?: unknown } };
    const document = renderDocument(
      createRuntimeResult(`<button data-rx-on-click="s0:c0:go">Go</button>`, {
        config: runtimeConfig as never,
        scopes: { s0: { id: "s0", moduleId: "c0", state: { count: 0 }, asyncData: {} } },
        modules: { c0: "/__resux/handlers/c0.mjs" },
      } as never),
    );

    const payload = /<script type="application\/json" id="__rx_payload">(.*?)<\/script>/s.exec(document);
    expect(payload, "the document carries a payload").not.toBeNull();
    const parsed = JSON.parse(payload![1]) as { config?: { public?: { image?: unknown } } };
    expect(parsed.config?.public?.image).toEqual({ provider: "resux", quality: 82, format: "webp", densities: [1, 2] });
  }, 120_000);
});
