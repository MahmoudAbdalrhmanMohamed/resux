import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject, compileVueSource } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A setup local is classified by the name of its initializer, so a ref a composable returned is invisible to the
// compiler. Every read of it used to be emitted as written, which printed the ref object in an interpolation, found
// `undefined` in a member read, and tested a ref (always truthy) in a condition. Only two shapes were covered: a bare
// name that is the whole interpolation, and a single member read. These tests pin the wider rule: every read of such a
// local goes through `unref`, in an interpolation, a dynamic attribute, v-if, v-for, v-show, v-text, v-html and a
// handler, including a member of a member and a member that is called.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "ExpressionProbe.vue", id: "c0", name: "ExpressionProbe" }).serverSource;
}

const composableSetup = [
  "function useStudio() { return useState('studio', () => ({ label: 'composable-label', nested: { deep: 'deep-label' } })); }",
  "const studio = useStudio();",
  "const config = { label: 'plain-label' };",
  "const count = useState('count', () => 1);",
  "const pick = (value: unknown) => [value];",
].join("\n");

describe("a read of a composable ref is unwrapped wherever it appears", () => {
  it("unwraps a local inside a larger interpolation", () => {
    expect(compile("{{ studio + '!' }}", composableSetup)).toContain("unref(studio) + '!'");
  });

  it("unwraps a local handed to a call", () => {
    expect(compile("{{ pick(studio) }}", composableSetup)).toContain("pick(unref(studio))");
  });

  it("unwraps a local used as a condition", () => {
    expect(compile('{{ studio ? "yes" : "no" }}', composableSetup)).toContain('unref(studio) ? "yes" : "no"');
  });

  it("unwraps a member of a member", () => {
    expect(compile("{{ studio.nested.deep }}", composableSetup)).toContain("unref(studio).nested.deep");
  });

  it("unwraps a member that is called, keeping the receiver", () => {
    expect(compile("{{ studio.label.toUpperCase() }}", composableSetup)).toContain("unref(studio).label.toUpperCase()");
  });

  it("unwraps an element access", () => {
    expect(compile('{{ studio["label"] }}', composableSetup)).toContain('unref(studio)["label"]');
  });

  it("unwraps a dynamic attribute", () => {
    expect(compile('<i :data-x="studio + 1"></i>', composableSetup)).toContain("unref(studio) + 1");
  });

  it("unwraps a dynamic attribute that is one bare name", () => {
    expect(compile('<i :data-x="studio"></i>', composableSetup)).toContain("unref(studio)");
  });

  it("unwraps a v-if condition", () => {
    expect(compile('<i v-if="pick(studio)"></i>', composableSetup)).toContain("pick(unref(studio))");
  });

  it("unwraps a v-for source", () => {
    expect(compile('<i v-for="item in pick(studio)"></i>', composableSetup)).toContain("pick(unref(studio))");
  });

  it("unwraps v-show, v-text and v-html", () => {
    expect(compile('<i v-show="studio + 1"></i>', composableSetup)).toContain("unref(studio) + 1");
    expect(compile('<i v-text="studio + 1"></i>', composableSetup)).toContain("unref(studio) + 1");
    expect(compile('<i v-html="studio + 1"></i>', composableSetup)).toContain("unref(studio) + 1");
  });

  it("unwraps a v-model member target", () => {
    expect(compile('<input v-model="studio.label">', composableSetup)).toContain("unref(studio).label");
  });

  it("leaves an explicit .value read exactly as written", () => {
    const source = compile("{{ studio.value.label }}", composableSetup);
    expect(source).toContain("studio.value.label");
    expect(source).not.toContain("unref(studio)");
  });

  it("keeps a classified ref reading through .value in a larger expression", () => {
    expect(compile("{{ pick(count) }}", composableSetup)).toContain("pick(count.value)");
    expect(compile("{{ count.a.b }}", composableSetup)).toContain("count.value.a.b");
  });

  it("leaves a plain local alone", () => {
    const source = compile("{{ config.label + '!' }}", composableSetup);
    expect(source).toContain("config.label + '!'");
    expect(source).not.toContain("unref(config)");
  });

  it("leaves a template local alone", () => {
    const source = compile('<i v-for="item in items" :key="item">{{ item + "!" }}</i>', "const items = ['a'];");
    expect(source).not.toContain("unref(item)");
  });

  it("leaves an assignment target in a handler alone", () => {
    const setup = "const draft = useStudio();\nfunction useStudio() { return useState('draft', () => ''); }";
    const source = compile('<button @click="draft = \'x\'"></button>', setup);
    expect(source).toContain("draft = 'x'");
    expect(source).not.toContain("unref(draft) =");
  });
});

describe("a page serving those reads prints values", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("serves every shape with the ref's value", async () => {
    const root = path.join(os.tmpdir(), `resux-expression-unwrap-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "composables"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "expression-unwrap", private: true, type: "module" }));
    await writeFile(
      path.join(root, "composables", "useStudio.ts"),
      'import { useState } from "resuxjs/runtime";\nexport function useStudio() {\n  return useState("studio", () => ({ label: "Studio", nested: { deep: "deep-label" } }));\n}\n',
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      [
        '<script setup lang="ts">',
        'import { useState } from "resuxjs/runtime";',
        'import { useStudio } from "../composables/useStudio";',
        "const studio = useStudio();",
        "const pick = (value: { label: string }) => [value.label];",
        "</script>",
        "<template>",
        "  <main>",
        '    <span id="concat">{{ studio.label + "!" }}</span>',
        '    <span id="member">{{ studio.nested.deep }}</span>',
        '    <span id="attr" :data-x="studio.label + \'!\'"></span>',
        '    <span id="condition">{{ pick(studio) ? "yes" : "no" }}</span>',
        '    <span id="loop" v-for="item in pick(studio)" :key="item">{{ item }}</span>',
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
      const after = html.split(`id="${id}"`)[1];
      if (!after) return "MISSING";
      return after.split("</span>")[0].replace(/^[^>]*>/, "").replace(/<[^>]*>/g, "").trim();
    };
    expect(textOf("concat")).toBe("Studio!");
    expect(textOf("member")).toBe("deep-label");
    expect(html).toContain('data-x="Studio!"');
    expect(textOf("condition")).toBe("yes");
    expect(textOf("loop")).toBe("Studio");
    expect(html).not.toContain("[object Object]");
  });
});
