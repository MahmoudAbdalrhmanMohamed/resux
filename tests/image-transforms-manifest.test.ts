import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "../src/compiler/index.js";

interface BuildManifest {
  imageTransforms?: Array<{ tag: string; file: string; line: number; props: Record<string, string> }>;
  imageTransformsUnread?: { dynamicTags: number; computedOptions: number };
}

async function app(name: string, page: string): Promise<{ root: string; outDir: string }> {
  const root = path.join(os.tmpdir(), `resux-image-transforms-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const outDir = path.join(root, ".resux");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({ compatibilityDate: "2026-05-20" });\n`, "utf8");
  await writeFile(path.join(root, "pages", "index.vue"), page, "utf8");
  return { root, outDir };
}

async function manifestOf(outDir: string): Promise<BuildManifest> {
  return JSON.parse(await readFile(path.join(outDir, "manifest", "build-manifest.json"), "utf8")) as BuildManifest;
}

describe("image transforms in the build manifest", () => {
  it("records the literal transform of an image tag, with the file and line it was written on", async () => {
    const { root, outDir } = await app(
      "literal",
      `<template>
  <main>
    <ResuxImg src="/hero.png" width="640" height="360" quality="70" fit="cover" />
  </main>
</template>
`,
    );
    try {
      await buildProject(root, outDir, { vite: "build", server: "modules" });
      const manifest = await manifestOf(outDir);
      expect(manifest.imageTransforms).toHaveLength(1);
      const [transform] = manifest.imageTransforms!;
      expect(transform.tag).toBe("ResuxImg");
      expect(transform.props).toMatchObject({ src: "/hero.png", width: "640", height: "360", quality: "70", fit: "cover" });
      expect(transform.file.endsWith("index.vue")).toBe(true);
      expect(transform.line).toBe(3);
      expect(manifest.imageTransformsUnread).toEqual({ dynamicTags: 0, computedOptions: 0 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120000);

  it("counts an image tag whose transform prop is a binding, and records no literal for it", async () => {
    const { root, outDir } = await app(
      "bound",
      `<template>
  <main>
    <ResuxImg src="/hero.png" :width="width" />
  </main>
</template>
<script setup lang="ts">
const width = 640;
</script>
`,
    );
    try {
      await buildProject(root, outDir, { vite: "build", server: "modules" });
      const manifest = await manifestOf(outDir);
      expect(manifest.imageTransforms).toHaveLength(1);
      // The source is literal and is recorded; the width is a binding and is only counted.
      expect(manifest.imageTransforms![0].props).toEqual({ src: "/hero.png" });
      expect(manifest.imageTransformsUnread?.dynamicTags).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120000);

  it("does not count a binding that cannot be a transform", async () => {
    const { root, outDir } = await app(
      "alt-binding",
      `<template>
  <main>
    <ResuxImg src="/hero.png" width="64" :alt="label" class="hero" />
  </main>
</template>
<script setup lang="ts">
const label = "a vase";
</script>
`,
    );
    try {
      await buildProject(root, outDir, { vite: "build", server: "modules" });
      const manifest = await manifestOf(outDir);
      expect(manifest.imageTransforms![0].props).toMatchObject({ src: "/hero.png", width: "64" });
      expect(manifest.imageTransformsUnread).toEqual({ dynamicTags: 0, computedOptions: 0 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120000);

  it("counts the useResuxImage call sites whose options the build cannot read", async () => {
    const { root, outDir } = await app(
      "computed",
      `<template>
  <main><img :src="src" alt="" /></main>
</template>
<script setup lang="ts">
const size = 320;
const src = useResuxImage({ src: "/hero.png", width: size, format: "webp" });
</script>
`,
    );
    try {
      await buildProject(root, outDir, { vite: "build", server: "modules" });
      const manifest = await manifestOf(outDir);
      expect(manifest.imageTransforms).toEqual([]);
      expect(manifest.imageTransformsUnread).toEqual({ dynamicTags: 0, computedOptions: 1 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120000);

  it("starts each build from nothing, so a page with no image does not inherit the last build's transforms", async () => {
    const first = await app(
      "reset-first",
      `<template>
  <main><ResuxImg src="/first.png" width="100" /></main>
</template>
`,
    );
    const second = await app(
      "reset-second",
      `<template>
  <main><h1>No image here</h1></main>
</template>
`,
    );
    try {
      await buildProject(first.root, first.outDir, { vite: "build", server: "modules" });
      expect((await manifestOf(first.outDir)).imageTransforms).toHaveLength(1);

      // Same process, second build: module-level state that survived would report the first app's transform here.
      await buildProject(second.root, second.outDir, { vite: "build", server: "modules" });
      const manifest = await manifestOf(second.outDir);
      expect(manifest.imageTransforms).toEqual([]);
      expect(manifest.imageTransformsUnread).toEqual({ dynamicTags: 0, computedOptions: 0 });
    } finally {
      await rm(first.root, { recursive: true, force: true });
      await rm(second.root, { recursive: true, force: true });
    }
  }, 180000);
});
