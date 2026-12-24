import { createServer } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject, compileVueSource } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// `@click="pick(title)"` on a ref a composable returned called `pick` with the ref object. The compiler classifies a
// setup local by its initializer name, so `const title = useTitle()` is not a known ref: a classified `pick(count)`
// passes `count.value`, an explicit `pick(title.value)` passes the value, and the composable form passed the ref
// itself. The handler read now goes through `unref`, the same function the member read and the bare interpolation
// already use, which returns a non-ref unchanged: a plain local and a template local keep the argument they had.
//
// The interpolation keeps the narrower rule it had - one bare name, one member read - so a bare local inside a larger
// render expression is still emitted as written; that boundary is pinned by
// tests/composable-ref-bare-template-unwrap.test.ts and tests/composable-ref-member-template-unwrap.test.ts, and the
// last test here only guards that this change did not move it.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "HandlerRefProbe.vue", id: "c0", name: "HandlerRefProbe" }).serverSource;
}

const composableSetup = [
  "function useTitle() { return useState('title', () => 'composable-title'); }",
  "const title = useTitle();",
  "const label = 'plain-label';",
  "const count = ref(0);",
  "function pick(value: unknown) { console.log(value); }",
].join("\n");

describe("a handler argument that is a bare ref from a composable", () => {
  it("passes the value the ref holds, not the ref object", () => {
    const source = compile('<button @click="pick(title)">x</button>', composableSetup);
    expect(source).toContain("pick(unref(title))");
    expect(source).not.toContain("pick(title)");
  });

  it("keeps a classified ref on .value, as the control", () => {
    const source = compile('<button @click="pick(count)">x</button>', composableSetup);
    expect(source).toContain("pick(count.value)");
    expect(source).not.toContain("unref(count)");
  });

  it("keeps a plain local as the plain argument", () => {
    const source = compile('<button @click="pick(label)">x</button>', composableSetup);
    expect(source).toContain("pick(label)");
    expect(source).not.toContain("unref(label)");
  });

  it("keeps an explicit .value read exactly as written", () => {
    const source = compile('<button @click="pick(title.value)">x</button>', composableSetup);
    expect(source).toContain("pick(title.value)");
    expect(source).not.toContain("unref(title).value");
  });

  it("reads a bare ref inside a larger handler expression, not only as the whole argument", () => {
    expect(compile('<button @click="pick(title ? \'a\' : \'b\')">x</button>', composableSetup))
      .toContain("pick(unref(title) ? 'a' : 'b')");
  });

  it("reads it inside an arrow a handler returns", () => {
    expect(compile('<button @click="() => pick(title)">x</button>', composableSetup))
      .toContain("() => pick(unref(title))");
  });

  it("leaves a member read to the member rule, which already unwraps it", () => {
    expect(compile('<button @click="pick(title.length)">x</button>', composableSetup))
      .toContain("pick(unref(title).length)");
  });

  it("leaves a template local as the value it is serialized as", () => {
    const source = compile('<i v-for="item in [1]" :key="item" @click="pick(item)">x</i>', composableSetup);
    expect(source).toContain("pick(item)");
    expect(source).not.toContain("unref(item)");
  });

  it("leaves a name the expression declares itself alone", () => {
    const source = compile('<button @click="[1].map((title) => pick(title))">x</button>', composableSetup);
    expect(source).toContain(".map((title) => pick(title))");
    expect(source).not.toContain("unref(title)");
  });

  it("does not wrap a callee, which is the code rather than an argument", () => {
    const source = compile('<button @click="title()">x</button>', composableSetup);
    expect(source).toContain("(title())");
    expect(source).not.toContain("unref(title)()");
  });

  it("spells a shorthand property out rather than leaving the ref in it", () => {
    // A helper call cannot stand in place of a shorthand name, so the property is written out:
    // tests/composable-ref-handler-shorthand.test.ts owns that rewrite and its exclusions.
    const source = compile('<button @click="pick({ title })">x</button>', composableSetup);
    expect(source).toContain("pick({ title: unref(title) })");
    expect(source).not.toContain("pick({ title })");
  });

  it("does not move the interpolation's boundary, which is pinned elsewhere", () => {
    // The handler read is the one that was wrong. A bare local inside a larger render expression keeps the emission it
    // has today, so this change cannot silently widen the interpolation rule.
    const source = compile('{{ title + "!" }}', composableSetup);
    expect(source).toContain('return (title + "!")');
    expect(source).not.toContain("unref(title)");
  });
});

// The shape above says what the handler is compiled to call. This one says what the handler receives, because the
// defect was a value that arrived as a ref object and a shape assertion alone would not have caught a call that ran
// with the wrong argument. The page writes what it got into the DOM; the browser check in scripts/test-browser.mjs
// clicks it (route bt-handler-ref) and reads that back. This test builds the same page and proves it serves, so a
// fixture that stopped compiling fails here rather than in the browser job.

describe("a page whose handler takes a composable ref as its argument", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("serves the page with the handler compiled against the ref's value", async () => {
    const root = path.join(os.tmpdir(), `resux-handler-ref-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "composables"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "handler-ref", private: true, type: "module" }));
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
        "function record(value: unknown) {",
        "  seen.value = isRef(value) ? 'ref-object' : 'value:' + String(value);",
        "}",
        "</script>",
        "<template>",
        "  <main>",
        '    <button id="record" @click="record(title)">record</button>',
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
    expect(html).toContain('id="seen"');

    // The code the browser will run: the handler the page ships has to carry the unwrapped argument, or the click in
    // the browser check passes the ref object however the shape test above reads.
    const shipped: string[] = [];
    for (const dir of [".output", ".resux"]) {
      const base = path.join(root, dir);
      const stack = [base];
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
    expect(shipped.some((file) => file.includes("record(unref(title))"))).toBe(true);
    expect(shipped.some((file) => file.includes("record(title)"))).toBe(false);
  }, 60_000);
});
