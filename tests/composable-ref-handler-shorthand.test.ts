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

/** The expression the handler evaluates, run through the parser rather than only read as text. */
function expectHandlerParses(source: string): void {
  const match = /const __rx_handler_value = \(([\s\S]*?)\);\n/.exec(source);
  expect(match).not.toBeNull();
  expect(() => new Function(`return (${match![1]});`)).not.toThrow();
}

const setup = [
  "function useTitle() { return useState('title', () => 'composable-title'); }",
  "function useRest() { return useState('rest', () => 0); }",
  "const rest = useRest();",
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

  it("spells the shorthand out in a dynamic attribute, which is a render expression", () => {
    // A dynamic attribute reads its expression the same way a handler argument does, so the shorthand is written out
    // here too: the attribute value is built from the ref's value, not from the ref object.
    const source = compile('<p :data-x="{ title }">x</p>', setup);
    expect(source).toContain("{ title: unref(title) }");
  });
});

describe("a destructuring pattern in a handler argument", () => {
  // The first version of this guard walked one level, so a pattern nested inside a property, an array or a rest element
  // was rewritten and the build died on a parse error - three of these shapes were broken on main, not only here. Each
  // case asserts the pattern reaches the handler as written; the value reads beside them are what still get wrapped.

  it("leaves a flat object pattern alone", () => {
    const source = compile('<button @click="pick(({ title } = source))">x</button>', setup);
    expect(source).toMatch(/\(\{ title \} = source(\.value)?\)/);
    expect(source).not.toContain("title: unref(title)");
  });

  it("leaves a nested object pattern alone", () => {
    const source = compile('<button @click="pick(({ a: { title } } = source))">x</button>', setup);
    expect(source).toMatch(/\(\{ a: \{ title \} \} = source(\.value)?\)/);
    expect(source).not.toContain("title: unref(title)");
  });

  it("leaves an object rest element alone", () => {
    const source = compile('<button @click="pick(({ ...rest } = source))">x</button>', setup);
    expect(source).toMatch(/\(\{ \.\.\.rest \} = source(\.value)?\)/);
    expect(source).not.toContain("unref(rest)");
  });

  it("leaves a flat array pattern alone", () => {
    const source = compile('<button @click="pick(([title] = source))">x</button>', setup);
    expect(source).toMatch(/\(\[title\] = source(\.value)?\)/);
    expect(source).not.toContain("unref(title)");
  });

  it("leaves a nested array pattern alone", () => {
    const source = compile('<button @click="pick(([{ title }] = source))">x</button>', setup);
    expect(source).toMatch(/\(\[\{ title \}\] = source(\.value)?\)/);
    expect(source).not.toContain("unref(title)");
  });

  it("leaves an array pattern with a default alone", () => {
    const source = compile(`<button @click="pick(([title = 'x'] = source))">x</button>`, setup);
    expect(source).toMatch(/\(\[title = 'x'\] = source(\.value)?\)/);
    expect(source).not.toContain("unref(title)");
  });

  it("leaves a pattern with a nested array inside a property alone, which main mangles", () => {
    // On main this emitted a dangling `.value` and an extra argument: the `.value` for `source` was inserted at a
    // position measured before the pattern's own rewrite grew the string, so it landed inside the pattern.
    const source = compile('<button @click="pick(({ a: [title] } = source))">x</button>', setup);
    expect(source).toMatch(/\(\{ a: \[title\] \} = source(\.value)?\)/);
    expect(source).not.toContain("unref(title)");
    expectHandlerParses(source);
  });

  it("leaves an array pattern holding an object pattern alone, which main truncated into a broken identifier", () => {
    // Main emitted a truncated name (`titl`) here, which the resumability analysis then read as a capture - a different
    // failure from a parse error, and one an assertion on the emitted string alone would not have caught.
    const source = compile('<button @click="pick(([{ title }] = source))">x</button>', setup);
    expect(source).toMatch(/\(\[\{ title \}\] = source(\.value)?\)/);
    expect(source).not.toMatch(/\btitl\b/);
    expectHandlerParses(source);
  });

  it("still rewrites a nested object literal that is an argument, not a pattern", () => {
    // The boundary the walk must not cross: this object is being built and handed over, so its shorthand is a value read.
    const source = compile('<button @click="pick({ a: { title } })">x</button>', setup);
    expect(source).toContain("pick({ a: { title: unref(title) } })");
  });
});

describe("a handler with more than one edit in it", () => {
  // Spans and `.value` insertions were applied in two passes, the second using positions measured on the original text.
  // A span that grows the string moves everything after it, so a `.value` that came later landed in the wrong place.
  it("places a shorthand rewrite and a later .value insertion where they belong", () => {
    const source = compile('<button @click="pick({ title }, source)">x</button>', setup);
    expect(source).toContain("pick({ title: unref(title) }, source.value)");
    expectHandlerParses(source);
  });

  it("places a member read and a later .value insertion where they belong", () => {
    const source = compile('<button @click="pick(title.length, source)">x</button>', setup);
    expect(source).toContain("pick(unref(title).length, source.value)");
    expectHandlerParses(source);
  });

  // The shipped compiler got every argument wrong when the first one was a composable ref: the first became a double
  // read and the rest were left unwrapped, because the `.value` positions were measured before the first replacement
  // grew the string. Nothing in the suite compiled a handler with two arguments before these.
  it("wraps the first of two arguments and leaves the second as it was", () => {
    // A control: the second argument is a plain local, so there is no insertion for a replacement to shift. This shape
    // was already correct on the shipped compiler - it is here so a future change to the edit order cannot break it.
    const source = compile('<button @click="pick(title, label)">x</button>', setup);
    expect(source).toContain("pick(unref(title), label)");
    expect(source).not.toContain("unref(title).value");
    expectHandlerParses(source);
  });

  it("never emits the double read on the first of two arguments, where the second pass could fire", () => {
    // The same assertion exists on a single-argument expression in composable-ref-handler-argument.test.ts, where it
    // could never fail: with one argument there is no later insertion to shift.
    const source = compile('<button @click="pick(title, count)">x</button>', setup);
    expect(source).toContain("pick(unref(title), count.value)");
    expect(source).not.toContain("unref(title).value");
    expectHandlerParses(source);
  });

  it("wraps each of three arguments independently", () => {
    const source = compile('<button @click="pick(title, label, count)">x</button>', setup);
    expect(source).toContain("pick(unref(title), label, count.value)");
    expectHandlerParses(source);
  });

  it("keeps a composable ref in second position correct, which it already was", () => {
    const source = compile('<button @click="pick(label, title)">x</button>', setup);
    expect(source).toContain("pick(label, unref(title))");
    expectHandlerParses(source);
  });

  it("wraps the same local in both positions, where no insertion used to shift anything", () => {
    const source = compile('<button @click="pick(title, title)">x</button>', setup);
    expect(source).toContain("pick(unref(title), unref(title))");
    expectHandlerParses(source);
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
