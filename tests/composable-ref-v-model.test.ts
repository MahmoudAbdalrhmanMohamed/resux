import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject, compileVueSource } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// `v-model="title"` on a ref a composable returned did nothing. The compiler classifies a setup local by its
// initializer name, so `const title = useTitle()` was not a known ref: the handler emitted `title = $event.target.value`,
// an assignment to the const binding, and the model never changed. The read side had the same gap, so the input rendered
// the ref object as its value. A bare local the compiler cannot classify is now read through `unref` and written through
// `.value` when `isRef` says it is a ref, which is the same answer the interpolation gives.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "ModelRefProbe.vue", id: "c0", name: "ModelRefProbe" }).serverSource;
}

const composableSetup = [
  "function useTitle() { return useState('title', () => 'x'); }",
  "const title = useTitle();",
].join("\n");

describe("v-model on a ref returned by a composable", () => {
  it("writes through .value when the local is a ref, and reads it through unref", () => {
    const source = compile('<input v-model="title" />', composableSetup);
    expect(source).toContain("if (isRef(title)) {");
    expect(source).toContain("title.value = $event.target ? $event.target.value : \"\";");
    expect(source).toContain("return (unref(title))");
  });

  it("keeps the plain assignment for the inline factory form, as the control", () => {
    const source = compile('<input v-model="count" />', "const count = useState('count', () => 0);");
    expect(source).toContain("count.value = $event.target ? $event.target.value : \"\";");
    expect(source).not.toContain("isRef(count)");
  });

  it("keeps the plain assignment for a local the compiler can see is a value", () => {
    const source = compile('<input v-model="editing" />', "const editing = false;");
    expect(source).toContain("editing = $event.target ? $event.target.value : \"\";");
    expect(source).not.toContain("isRef(editing)");
  });

  it("reads a classified ref's value on the checkbox path, so an array model stays an array", () => {
    const source = compile('<input type="checkbox" v-model="tags" value="a" />', "const tags = ref([]);");
    // Reading the raw name here made `Array.isArray(tags)` false for a ref, so the handler took the boolean branch and
    // wrote `tags.value = true`, wiping the array.
    expect(source).toContain("const __rx_model = tags.value;");
    expect(source).toContain("Array.isArray(tags.value)");
    expect(source).not.toContain("Array.isArray(tags)");
  });

  it("reads a classified ref's value on the radio path", () => {
    const source = compile('<input type="radio" v-model="choice" value="a" />', "const choice = ref('');");
    expect(source).toContain("(String(choice.value) === String(\"a\"))");
  });

  it("refuses a template-local model rather than guessing, as it did before", () => {
    expect(() => compile('<input v-for="item in items" :key="item" v-model="item" />', "const items = ['a'];"))
      .toThrow(/v-model cannot assign through template-local binding "item"/);
  });

  it("keeps the plain assignment for a let local, and writes a ref through .value", () => {
    const source = compile('<input v-model="draft" />', 'let draft = "";');
    expect(source).toContain("draft = $event.target ? $event.target.value : \"\";");
    expect(source).not.toContain("isRef(draft)");
  });

  it("writes a checkbox model on a composable ref through .value", () => {
    const source = compile('<input type="checkbox" v-model="title" />', composableSetup);
    expect(source).toContain("if (isRef(title)) {");
    expect(source).toContain("title.value = __rx_checked;");
  });
});

describe("a page serving v-model on a composable ref", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("renders the value the ref holds, not the ref object", async () => {
    const root = path.join(os.tmpdir(), `resux-model-ref-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "composables"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "model-ref", private: true, type: "module" }));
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
        "</script>",
        "<template>",
        "  <main>",
        '    <input id="composable" v-model="title" />',
        '    <input id="inline" v-model="inline" />',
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
    const valueOf = (id: string): string => {
      const after = html.split(`id="${id}"`)[1];
      if (!after) return "MISSING";
      const match = /value="([^"]*)"/.exec(after);
      return match ? match[1] : "NO-VALUE";
    };
    expect(valueOf("composable")).toBe("composable-title");
    expect(valueOf("inline")).toBe("inline-title");
  }, 60_000);
});
