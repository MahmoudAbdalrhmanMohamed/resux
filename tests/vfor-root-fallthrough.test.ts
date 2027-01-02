import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A component whose root carries v-for renders one element per item, and every one of them is a root of that component.
// The parent's attributes and listeners were dropped for all of them, silently: `hasFallthroughRoot` bailed on
// `root.for`, so `<Loop @click="outer" />` rendered two buttons with no listener at all.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function load(source: string, name: string) {
  const component = compileVueSource(source, { file: `${name}.vue`, id: name, name });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".vforroot-"));
  tempDirs.push(dir);
  const file = path.join(dir, `${name}.mjs`);
  await writeFile(file, component.serverSource);
  return (await import(pathToFileURL(file).href)).default;
}

async function renderLoop(name: string, rootSource: string, pageSource: string, extraSource?: string): Promise<string> {
  const page = await load(pageSource, name);
  const loop = await load(rootSource, `Loop${name}`);
  const extra = extraSource ? { Inner: await load(extraSource, `Inner${name}`) } : {};
  const result = await renderAppAsync({
    page,
    components: { [`Loop${name}`]: loop, ...extra },
    modules: {},
    route: { path: "/loop", params: {}, query: {}, fullPath: "/loop", origin: "https://example.com" } as never,
  });
  return (result as { html?: string }).html ?? String(result);
}

const openTags = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))].map((match) => match[0]);

const plainRoot = `<template><button class="item" v-for="row in rows" :key="row">{{ row }}</button></template>
<script setup>
const rows = ["a", "b"];
</script>`;

const listeningRoot = `<template><button class="item" v-for="row in rows" :key="row" @click.stop="pick(row)">{{ row }}</button></template>
<script setup>
const rows = ["a", "b"];
function pick(row) {}
</script>`;

describe("a v-for root takes the parent's attributes and listeners", () => {
  it("puts the parent's listener on every root the loop renders", async () => {
    const html = await renderLoop(
      "Plain",
      plainRoot,
      `<template><div><LoopPlain @click="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
    );
    const buttons = openTags(html, "button");
    expect(buttons).toHaveLength(2);
    for (const tag of buttons) expect(tag).toContain('data-rx-on-click="s0:Plain:outer"');
  });

  it("merges into a root that listens for the same event, keeping one modifier list per handler", async () => {
    const html = await renderLoop(
      "Listening",
      listeningRoot,
      `<template><div><LoopListening @click.prevent="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
    );
    const buttons = openTags(html, "button");
    expect(buttons).toHaveLength(2);
    for (const tag of buttons) {
      expect(tag).toContain("s1:LoopListening:");
      expect(tag).toContain("s0:Listening:outer");
      expect(tag).toContain('data-rx-mod-click-each="stop|prevent"');
    }
    // Each item keeps its own locals: the root's handler reads the loop value of the element it is on.
    expect(buttons[0]).toContain('data-rx-locals-click="[{&quot;row&quot;:&quot;a&quot;},{}]"');
    expect(buttons[1]).toContain('data-rx-locals-click="[{&quot;row&quot;:&quot;b&quot;},{}]"');
  });

  it("carries what a re-render needs on the block wrapper", async () => {
    const html = await renderLoop(
      "Wrapper",
      plainRoot,
      `<template><div><LoopWrapper @click="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
    );
    expect(html).toContain("data-rx-fall=");
    expect(html).toContain("data-rx-block=");
    // The marker sits on the wrapper, ahead of the block marker, so the browser can find it after a re-render.
    expect(html.indexOf("data-rx-fall=")).toBeLessThan(html.indexOf("data-rx-block="));
  });

  it("leaves a loop with no parent listener exactly as it was", async () => {
    const html = await renderLoop(
      "Alone",
      plainRoot,
      `<template><div><LoopAlone /></div></template>
<script setup>
</script>`,
    );
    expect(html).not.toContain("data-rx-fall=");
    for (const tag of openTags(html, "button")) expect(tag).not.toContain("data-rx-on-");
  });

  it("takes them on a root whose block cannot sit in a span", async () => {
    // A table row cannot live inside a <span>, so its block is a comment range instead: <!--rx-block:...--> ... <!--/rx-block-->.
    const html = await renderLoop(
      "Rows",
      `<template><tr v-for="row in rows" :key="row"><td>{{ row }}</td></tr></template>
<script setup>
const rows = ["a", "b"];
</script>`,
      `<template><div><LoopRows @click="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
    );
    expect(html).toContain("<!--rx-fall:");
    const rows = openTags(html, "tr");
    expect(rows).toHaveLength(2);
    for (const tag of rows) expect(tag).toContain('data-rx-on-click="s0:Rows:outer"');
  });

  it("takes them on a root that is itself a component inside a loop", async () => {
    // The component's whole root is <Inner v-for=... />, so each item is the Inner component's own root element. They are
    // rendered as a comment-range block with each child between its own markers, and every child root takes the attrs.
    const html = await renderLoop(
      "CompRoot",
      `<template><Inner v-for="row in rows" :key="row">{{ row }}</Inner></template>
<script setup>
const rows = ["a", "b"];
</script>`,
      `<template><div><LoopCompRoot @click="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
      `<template><p class="item"><slot /></p></template>
<script setup>
</script>`,
    );
    expect(html).toContain("<!--rx-fall:");
    const paragraphs = openTags(html, "p");
    expect(paragraphs).toHaveLength(2);
    for (const tag of paragraphs) expect(tag).toContain('data-rx-on-click="s0:CompRoot:outer"');
  });
});

describe("the browser applies a block's fallthrough attributes to every root in it", () => {
  it("merges each top-level element, not only the first", async () => {
    const results = await runClientEngineProbe(`
      const attrs = ['data-rx-on-click="s0:m:h"'];
      const html = '<button class="a">x</button><button class="b">y</button>';
      const merged = injectAttrsIntoEachRoot(html, attrs);
      t("both roots carry the listener", (merged.match(/data-rx-on-click="s0:m:h"/g) || []).length === 2, merged);
      t("the first root keeps its own content", merged.indexOf('<button class="a" data-rx-on-click="s0:m:h">x</button>') === 0, merged);
    `);
    expectAllPass(results);
  });

  it("handles a root that contains elements of its own name, and a void root", async () => {
    const results = await runClientEngineProbe(`
      const attrs = ['data-rx-on-click="s0:m:h"'];
      const nested = injectAttrsIntoEachRoot('<div class="outer"><div class="inner">x</div></div><img src="/a.png">', attrs);
      t("the wrapper is one element, not two", (nested.match(/data-rx-on-click/g) || []).length === 2, nested);
      t("the nested div is not treated as a root", nested.indexOf('class="inner" data-rx-on-click') === -1, nested);
      t("a void element takes it too", nested.indexOf('<img src="/a.png" data-rx-on-click') === 0 || nested.includes('<img src="/a.png" data-rx-on-click'), nested);
    `);
    expectAllPass(results);
  });
});

