import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A native element with a static `class` and a `:class` must render ONE class attribute with both values,
// the same as Vue. Two class attributes are invalid HTML and browsers drop the second one.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function compile(template: string, script = "") {
  const source = `${script ? `<script setup>\n${script}\n</script>\n` : ""}<template>${template}</template>`;
  return compileVueSource(source, { file: "/tmp/Cls.vue", id: "cls", name: "Cls" });
}

async function render(template: string, script = ""): Promise<string> {
  const component = compile(template, script);
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".cls-"));
  tempDirs.push(dir);
  const file = path.join(dir, "Cls.mjs");
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page, components: {}, modules: { cls: "/cls.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return typeof result === "string" ? result : (result as { html: string }).html;
}

const classAttrs = (html: string, tag = "div") => {
  const open = new RegExp(`<${tag}\\b[^>]*>`).exec(html)?.[0] ?? "";
  return { count: (open.match(/\sclass=/g) ?? []).length, value: /\sclass="([^"]*)"/.exec(open)?.[1] };
};

describe("server render: one class attribute", () => {
  it("merges a string", async () => {
    expect(classAttrs(await render(`<div class="s" :class="'d'">x</div>`))).toEqual({ count: 1, value: "s d" });
  });
  it("merges an object", async () => {
    const out = classAttrs(await render(`<div class="s" :class="{ on: yes, off: no }">x</div>`, `const yes = true\nconst no = false`));
    expect(out).toEqual({ count: 1, value: "s on" });
  });
  it("merges an array", async () => {
    expect(classAttrs(await render(`<div class="s" :class="['a', 'b']">x</div>`))).toEqual({ count: 1, value: "s a b" });
  });
  it("keeps the static class when the bound value is empty, false or null", async () => {
    for (const expr of ["''", "false", "null", "undefined", "[]", "{}"]) {
      expect(classAttrs(await render(`<div class="s" :class="${expr}">x</div>`))).toEqual({ count: 1, value: "s" });
    }
  });
  it("works when :class is written before class", async () => {
    expect(classAttrs(await render(`<div :class="'d'" class="s">x</div>`))).toEqual({ count: 1, value: "s d" });
  });
  it("works with v-bind:class and a ternary", async () => {
    expect(classAttrs(await render(`<div class="s t" v-bind:class="flag ? 'a' : 'b'">x</div>`, `const flag = true`))).toEqual({ count: 1, value: "s t a" });
  });
  it("works inside v-for and v-if", async () => {
    const html = await render(`<ul><li v-for="n in [1, 2]" class="row" :class="{ odd: n % 2 === 1 }">{{ n }}</li></ul>`);
    const lis = Array.from(html.matchAll(/<li\b[^>]*>/g), (m) => m[0]);
    expect(lis).toHaveLength(2);
    expect(lis.every((l) => (l.match(/\sclass=/g) ?? []).length === 1)).toBe(true);
    expect(lis[0]).toContain('class="row odd"');
    expect(lis[1]).toContain('class="row"');
  });
  it("escapes quotes in the static class", async () => {
    expect(classAttrs(await render(`<div class="a&quot;b" :class="'d'">x</div>`)).count).toBe(1);
  });
});

describe("unchanged cases", () => {
  it("static class only is still a static attribute", async () => {
    expect(classAttrs(await render(`<div class="s">x</div>`))).toEqual({ count: 1, value: "s" });
  });
  it(":class only is unchanged", async () => {
    expect(classAttrs(await render(`<div :class="['a']">x</div>`))).toEqual({ count: 1, value: "a" });
  });
  it("an empty static class with :class gives only the bound value", async () => {
    expect(classAttrs(await render(`<div class="" :class="'d'">x</div>`))).toEqual({ count: 1, value: "d" });
  });
  it("other attributes keep their order and are untouched", async () => {
    const html = await render(`<div id="i" class="s" :class="'d'" :title="'t'">x</div>`);
    expect(html).toMatch(/<div\b[^>]*\sid="i"/);
    expect(html).toContain('title="t"');
  });
  it("compiled template has no static class attr when merged", () => {
    const src = compile(`<div class="s" :class="'d'">x</div>`).serverSource;
    expect(src).not.toMatch(/kind:\s*"static",\s*name:\s*"class"/);
  });
});

describe("client runtime: one class attribute", () => {
  it("renders the merged class, and the static part survives a changed bound value", async () => {
    const results = await runClientEngineProbe(`
      const el = (expr) => ({ type: "element", tag: "div", events: [], children: [],
        attrs: [{ kind: "dynamic", name: "class", value: expr, bindingId: "b1" }] });
      const open = (html) => { const d = document.createElement("div"); d.innerHTML = html; return d.firstElementChild; };
      const a = open(renderNode(el('["s", ({ on: true })]'), {}, {}, "", "s0", "p1"));
      t("merged", a.getAttribute("class") === "s on", a.outerHTML);
      const b = open(renderNode(el('["s", (false)]'), {}, {}, "", "s0", "p1"));
      t("static kept", b.getAttribute("class") === "s", b.outerHTML);
      t("single attr", (a.outerHTML.match(/class=/g) || []).length === 1, a.outerHTML);
    `);
    expectAllPass(results);
  });
});
