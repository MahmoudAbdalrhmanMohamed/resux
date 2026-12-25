import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject, compileVueSource } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A bare `{{ studio }}` on a ref that a composable returned printed "[object Object]": the compiler classifies a setup
// local by its initializer name, so the composable's local was emitted as `return studio`, the ref object itself.
// The member read already goes through `unref`; the bare read uses the same function, so it adds no runtime bytes.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "BareRefProbe.vue", id: "c0", name: "BareRefProbe" }).serverSource;
}

const composableSetup = [
  "function useTitle() { return useState('title', () => 'composable-title'); }",
  "const title = useTitle();",
].join("\n");

describe("a bare read of a ref returned by a composable is unwrapped", () => {
  it("reads the composable local through unref", () => {
    expect(compile("{{ title }}", composableSetup)).toContain("return (unref(title))");
  });

  it("keeps the inline factory form reading through .value, as the control", () => {
    const source = compile("{{ inline }}", "const inline = useState('inline', () => 'x');");
    expect(source).toContain("inline.value");
    expect(source).not.toContain("unref(inline)");
  });

  it("leaves a bare local that is an object literal as the plain read", () => {
    const source = compile("{{ config }}", "const config = { label: 'x' };");
    expect(source).not.toContain("unref(config)");
  });

  it("reads a bare local inside a larger expression too", () => {
    // A bare name that is the whole interpolation and a bare name inside a larger one are the same read; both unwrap.
    expect(compile("{{ title + '!' }}", composableSetup)).toContain("unref(title) + '!'");
  });

  it("leaves a v-for alias as the plain read", () => {
    const source = compile('<i v-for="item in items" :key="item">{{ item }}</i>', "const items = ['a'];");
    expect(source).not.toContain("unref(item)");
  });
});

describe("a page serving a bare read of a composable ref prints the value", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("serves the value for the composable form, the inline form, and an object literal", async () => {
    const root = path.join(os.tmpdir(), `resux-bare-ref-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "composables"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "bare-ref", private: true, type: "module" }));
    await writeFile(
      path.join(root, "composables", "useTitle.ts"),
      'import { useState } from "resuxjs/runtime";\nexport function useTitle() {\n  return useState("title", () => "composable-title");\n}\n',
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      [
        '<script setup lang="ts">',
        'import { useState } from "resuxjs/runtime";',
        'import { useTitle } from "../composables/useTitle";',
        'const inline = useState("inline", () => "inline-title");',
        "const title = useTitle();",
        "const config = { label: 'x' };",
        "</script>",
        "<template>",
        "  <main>",
        '    <span id="composable">{{ title }}</span>',
        '    <span id="inline">{{ inline }}</span>',
        '    <span id="object">{{ config }}</span>',
        "  </main>",
        "</template>",
      ].join("\n"),
    );
    await buildProject(root);
    const handler = createResuxNodeHandler({ appRoot: root });
    const server = createServer((request, response) => handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    const textOf = (id: string): string => {
      const after = html.split(`id="${id}">`)[1];
      if (!after) return "MISSING";
      return after.split("</span></span>")[0].replace(/<[^>]*>/g, "").trim();
    };
    expect(textOf("composable")).toBe("composable-title");
    expect(textOf("inline")).toBe("inline-title");
    // A plain object prints as the runtime prints any object, which is what it did before this change.
    expect(textOf("object").replace(/&quot;/g, '"').replace(/\s+/g, "")).toBe('{"label":"x"}');
  });
});
