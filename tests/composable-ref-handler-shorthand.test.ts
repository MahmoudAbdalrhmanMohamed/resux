import { createServer } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject, compileVueSource } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The handler-argument fix wrapped a bare local in `unref(...)`, which a shorthand property cannot take: `{ unref(title) }`
// is not an object literal. The exclusion left the class half swept - `@click="pick({ title })"` on a ref a composable
// returned still passed the ref object, while the explicit spelling `@click="pick({ a: title })"` passed the value, so
// two spellings of the same object handed the handler two different things. The rewrite spells the property out and
// reads the local through the rule the explicit spelling already gets: `unref` for a local the compiler cannot
// classify, `.value` for one it can.
//
// A destructuring target is not a value read, so `({ title } = source)` keeps its shorthand: rewriting it would produce
// `({ title: unref(title) } = source)`, which is not an assignable pattern. That is also the only place a shorthand
// carries a default (`({ title = 'x' } = source)`), so that form is ruled out rather than covered - it is a binding, and
// no handler ever received a value from it.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "ShorthandRefProbe.vue", id: "c0", name: "ShorthandRefProbe" }).serverSource;
}

const setup = [
  "function useTitle() { return useState('title', () => 'composable-title'); }",
  "const title = useTitle();",
  "const count = ref(0);",
  "const label = 'plain-label';",
  "const source = ref({ title: 'from-source' });",
  "function pick(value: unknown) { console.log(value); }",
].join("\n");

describe("a shorthand property in a handler argument", () => {
  it("spells the property out and reads the composable ref through unref", () => {
    const source = compile('<button @click="pick({ title })">x</button>', setup);
    expect(source).toContain("pick({ title: unref(title) })");
    expect(source).not.toContain("pick({ title })");
  });

  it("passes the same thing as the explicit spelling of the same object", () => {
    const source = compile('<button @click="pick({ a: title })">x</button>', setup);
    expect(source).toContain("pick({ a: unref(title) })");
  });

  it("reads a classified ref through .value, as the bare argument does", () => {
    const source = compile('<button @click="pick({ count })">x</button>', setup);
    expect(source).toContain("pick({ count: count.value })");
    expect(source).not.toContain("unref(count)");
  });

  it("leaves a plain local's shorthand as it is", () => {
    const source = compile('<button @click="pick({ label })">x</button>', setup);
    expect(source).toContain("pick({ label })");
    expect(source).not.toContain("label: unref(label)");
  });

  it("leaves a template local's shorthand as it is", () => {
    const source = compile('<i v-for="item in [1]" :key="item" @click="pick({ item })">x</i>', setup);
    expect(source).toContain("pick({ item })");
    expect(source).not.toContain("unref(item)");
  });

  it("rewrites every shorthand in the object, not only the first", () => {
    const source = compile('<button @click="pick({ title, label, count })">x</button>', setup);
    expect(source).toContain("pick({ title: unref(title), label, count: count.value })");
  });

  it("leaves a destructuring target as the pattern it is", () => {
    const source = compile('<button @click="pick(({ title } = source))">x</button>', setup);
    expect(source).toMatch(/\(\{ title \} = source(\.value)?\)/);
    expect(source).not.toContain("title: unref(title)");
  });

  it("leaves a destructuring target with a default untouched, which is the shorthand-with-default case", () => {
    const source = compile('<button @click="pick(({ title = \'fallback\' } = source))">x</button>', setup);
    expect(source).toMatch(/\(\{ title = 'fallback' \} = source(\.value)?\)/);
    expect(source).not.toContain("unref(title)");
  });

  it("does not move the render-expression rule, which is pinned elsewhere", () => {
    const source = compile('<p :data-x="{ title }">x</p>', setup);
    expect(source).toContain("{ title }");
    expect(source).not.toContain("title: unref(title)");
  });
});

// The shape says what the page ships. This one builds the page the browser check clicks, so a fixture that stopped
// compiling fails here rather than in the browser job, and the shipped handler code is read rather than assumed.

describe("a page whose handler takes a shorthand object holding a composable ref", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("serves the page with the shorthand rewritten in the handler the browser runs", async () => {
    const root = path.join(os.tmpdir(), `resux-shorthand-ref-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "composables"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "shorthand-ref", private: true, type: "module" }));
    await writeFile(
      path.join(root, "composables", "useEchoTitle.ts"),
      'import { useState } from "resuxjs/runtime";\nexport function useEchoTitle() {\n  return useState("echo-title", () => "seed");\n}\n',
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      [
        '<script setup lang="ts">',
        'import { useState, isRef } from "resuxjs/runtime";',
        'import { useEchoTitle } from "../composables/useEchoTitle";',
        "const title = useEchoTitle();",
        "const seen = useState('seen', () => 'none');",
        "function record(value: { title: unknown }) {",
        "  seen.value = isRef(value.title) ? 'ref-object' : 'value:' + String(value.title);",
        "}",
        "</script>",
        "<template>",
        "  <main>",
        '    <button id="record" @click="record({ title })">record</button>',
        '    <span id="seen">{{ seen }}</span>',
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
    expect(html).toContain('id="record"');

    const shipped: string[] = [];
    for (const dir of [".output", ".resux"]) {
      const stack = [path.join(root, dir)];
      while (stack.length > 0) {
        const current = stack.pop() as string;
        let entries: Awaited<ReturnType<typeof readdir>>;
        try {
          entries = await readdir(current, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) {
            stack.push(full);
          } else if (/\.(mjs|js|json)$/.test(entry.name)) {
            shipped.push(await readFile(full, "utf8"));
          }
        }
      }
    }
    expect(shipped.some((file) => file.includes("record({ title: unref(title) })"))).toBe(true);
    expect(shipped.some((file) => file.includes("record({ title })"))).toBe(false);
  }, 60_000);
});
