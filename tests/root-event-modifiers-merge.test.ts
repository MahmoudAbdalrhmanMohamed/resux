import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";

// A component whose root listens with a modifier, used by a parent that listens with its own: the parent's handler is
// merged into the root's open tag, and each handler keeps its own modifier list. The merge read the parent's modifiers
// out of the root's open tag, so a root with @click.stop under a parent with @click.prevent merged as "stop|stop" - the
// parent's preventDefault was gone, and the default action ran.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function load(source: string, name: string) {
  const component = compileVueSource(source, { file: `${name}.vue`, id: name, name });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".rootmods-"));
  tempDirs.push(dir);
  const file = path.join(dir, `${name}.mjs`);
  await writeFile(file, component.serverSource);
  return (await import(pathToFileURL(file).href)).default;
}

// The root listens with a modifier of its own, and it is not a v-for root, so the parent's attributes fall through.
const rootSource = `<template><button class="btn" @click.stop="pick">Go</button></template>
<script setup>
function pick() {}
</script>`;

async function renderRootOpenTag(name: string, pageSource: string): Promise<string> {
  const page = await load(pageSource, name);
  const root = await load(rootSource, "ModifierRoot");
  const result = await renderAppAsync({
    page,
    components: { ModifierRoot: root },
    modules: {},
    route: { path: "/mods", params: {}, query: {}, fullPath: "/mods", origin: "https://example.com" } as never,
  });
  const html = (result as { html?: string }).html ?? String(result);
  const start = html.indexOf("<button");
  expect(start, `no button in ${html.slice(0, 200)}`).toBeGreaterThanOrEqual(0);
  return html.slice(start, html.indexOf(">", start) + 1);
}

describe("the parent's event modifiers survive the merge into a component root", () => {
  it("keeps one modifier per handler when the parent adds a modifier of its own", async () => {
    const tag = await renderRootOpenTag(
      "PagePrevent",
      `<template><div><ModifierRoot @click.prevent="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
    );
    expect(tag).toContain('data-rx-mod-click-each="stop|prevent"');
    // The event-level attribute the bootstrap reads carries the union, in the order the two sides wrote them.
    expect(tag).toContain('data-rx-mod-click="stop,prevent"');
  });

  it("keeps both of the parent's modifiers", async () => {
    const tag = await renderRootOpenTag(
      "PagePreventStop",
      `<template><div><ModifierRoot @click.prevent.stop="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
    );
    expect(tag).toContain('data-rx-mod-click-each="stop|prevent,stop"');
    expect(tag).toContain('data-rx-mod-click="stop,prevent"');
  });

  it("leaves a root with no parent listener exactly as it was", async () => {
    const tag = await renderRootOpenTag(
      "PagePlain",
      `<template><div><ModifierRoot /></div></template>
<script setup>
</script>`,
    );
    expect(tag).toContain('data-rx-mod-click="stop"');
    expect(tag).not.toContain("data-rx-mod-click-each");
  });

  it("does not gate the root's own handler with a modifier the parent wrote", async () => {
    // data-rx-mod-<event> is read as a gate for every handler on the element - by the resume bootstrap and by the
    // client dispatcher - so a per-handler token in it applies to handlers that never asked for it. `self` gates on
    // event.target, so a root with @click.stop under a parent with @click.self would stop firing its own handler.
    const tag = await renderRootOpenTag(
      "PageSelf",
      `<template><div><ModifierRoot @click.self="outer" /></div></template>
<script setup>
function outer() {}
</script>`,
    );
    expect(tag).toContain('data-rx-mod-click-each="stop|self"');
    expect(tag).toContain('data-rx-mod-click="stop"');
    expect(tag).not.toContain('data-rx-mod-click="stop,self"');
  });
});
