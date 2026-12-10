import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject, compileVueSource } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A directive that reads one bare name off a setup local the compiler cannot classify saw the ref object: `v-if` and
// `v-show` judged the object (always truthy), a bound attribute and `v-text`/`v-html` printed "[object Object]", and
// `v-for` could not iterate it. These reads now go through `unref`, the same function the bare interpolation and the
// member read use, so a local that really is a plain value is unchanged.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "DirectiveRefProbe.vue", id: "c0", name: "DirectiveRefProbe" }).serverSource;
}

const composableSetup = [
  "function useValue() { return useState('value', () => 'x'); }",
  "const title = useValue();",
  "const visible = useValue();",
  "const items = useValue();",
].join("\n");

describe("a bare directive read of a composable ref is unwrapped", () => {
  it("reads the v-if condition through unref", () => {
    expect(compile('<b v-if="title">a</b>', composableSetup)).toContain("return (unref(title));");
  });

  it("reads the v-show condition through unref, and negates the unwrapped value", () => {
    const source = compile('<b v-show="visible">a</b>', composableSetup);
    // The negation is applied to the unwrapped value: `!(unref(visible))`, not `unref(!visible)`.
    expect(source).toContain("return (!(unref(visible)));");
  });

  it("reads a bound attribute through unref", () => {
    expect(compile('<b :title="title">a</b>', composableSetup)).toContain("return (unref(title));");
  });

  it("reads a v-text expression through unref", () => {
    expect(compile('<b v-text="title"></b>', composableSetup)).toContain("return (unref(title));");
  });

  it("reads a v-html expression through unref", () => {
    expect(compile('<b v-html="title"></b>', composableSetup)).toContain("return (unref(title));");
  });

  it("reads the v-for source through unref", () => {
    expect(compile('<i v-for="item in items" :key="item">{{ item }}</i>', composableSetup)).toContain("return (unref(items));");
  });

  it("reads a v-else-if condition through unref", () => {
    const source = compile('<b v-if="title">a</b><b v-else-if="visible">b</b>', composableSetup);
    expect(source).toContain("unref(visible)");
  });

  it("leaves a plain local, a prop and a v-for alias as the plain read", () => {
    const local = compile('<b v-if="flag">a</b>', "const flag = true;");
    expect(local).toContain("return (flag);");
    expect(local).not.toContain("unref(flag)");

    const prop = compile('<b v-if="open">a</b>', "const { open } = defineProps<{ open: boolean }>();");
    expect(prop).toContain("return (open);");
    expect(prop).not.toContain("unref(open)");

    const alias = compile('<i v-for="item in items" :key="item">{{ item }}</i>', composableSetup);
    expect(alias).toContain("return (item);");
    expect(alias).not.toContain("unref(item)");
  });
});

describe("a page serving directive reads of composable refs renders the values", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("hides, shows, binds, fills and iterates by the ref's value", async () => {
    const root = path.join(os.tmpdir(), `resux-directive-ref-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "composables"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "directive-ref", private: true, type: "module" }));
    await writeFile(
      path.join(root, "composables", "useFlags.ts"),
      [
        'import { useState } from "resuxjs/runtime";',
        "export function useShown() {",
        '  return useState("shown", () => false);',
        "}",
        "export function useLabel() {",
        '  return useState("label", () => "hello");',
        "}",
        "export function useMarkup() {",
        '  return useState("markup", () => "<em>bold</em>");',
        "}",
        "export function useItems() {",
        '  return useState<string[]>("items", () => ["a", "b"]);',
        "}",
        "",
      ].join("\n"),
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      [
        '<script setup lang="ts">',
        'import { useShown, useLabel, useItems, useMarkup } from "../composables/useFlags";',
        "const shown = useShown();",
        "const label = useLabel();",
        "const markup = useMarkup();",
        "const items = useItems();",
        "</script>",
        "<template>",
        "  <main>",
        '    <span id="guarded" v-if="shown">guarded</span>',
        '    <span id="toggled" v-show="shown">toggled</span>',
        '    <b id="labelled" :title="label">t</b>',
        '    <span id="texted" v-text="label"></span>',
        '    <span id="filled" v-html="markup"></span>',
        '    <i v-for="item in items" :key="item" class="row">{{ item }}</i>',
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

    // A ref holding false must not render the v-if branch, and v-show must mark it hidden.
    expect(html).not.toContain('id="guarded"');
    expect(html).toContain('id="toggled"');
    const toggledStart = html.indexOf('id="toggled"');
    const toggledTag = html.slice(toggledStart, html.indexOf(">", toggledStart) + 1);
    expect(toggledTag).toContain("hidden");
    // The bound attribute, v-text and v-html carry the ref's value, not the ref object.
    expect(html).toContain('title="hello"');
    const textedStart = html.indexOf('id="texted"');
    const textedBlock = html.slice(textedStart, html.indexOf("</span></span>", textedStart));
    expect(textedBlock).toContain("hello");
    expect(html).toContain("<em>bold</em>");
    expect(html).not.toContain("[object Object]");
    // The v-for source is the ref's array.
    expect(html.match(/class="row"/g)?.length).toBe(2);
  });
});

describe("a template local named like the injected helper still reads the local", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("renders the alias, not the runtime helper", async () => {
    // `unref` is the name the compiler writes for its own call. A template that declares a local with that name means
    // the local, so the alias must be shadowed and rendered by value.
    const root = path.join(os.tmpdir(), `resux-directive-alias-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "directive-alias", private: true, type: "module" }));
    await writeFile(
      path.join(root, "pages", "index.vue"),
      [
        '<script setup lang="ts">',
        'const items = ["a", "b"];',
        "</script>",
        "<template>",
        "  <main>",
        '    <i v-for="unref in items" :key="unref" class="alias">{{ unref }}</i>',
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

    expect(html.match(/class="alias"/g)?.length).toBe(2);
    expect(html).not.toContain("function unref");
    const rows = [...html.matchAll(/class="alias"[^>]*>([\s\S]*?)<\/i>/g)].map((row) => row[1].replace(/<[^>]*>/g, "").trim());
    expect(rows).toEqual(["a", "b"]);
  });
});
