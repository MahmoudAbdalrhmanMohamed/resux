import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// v-model on a <select> becomes a bound `value`. The server render must mark the matching option `selected`,
// otherwise the browser shows the first option until scripts run (and forever without them).

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function render(template: string, script = ""): Promise<string> {
  const source = `${script ? `<script setup>\n${script}\n</script>\n` : ""}<template>${template}</template>`;
  const component = compileVueSource(source, { file: "/tmp/Sel.vue", id: "sel", name: "Sel" });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".sel-"));
  tempDirs.push(dir);
  const file = path.join(dir, "Sel.mjs");
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page, components: {}, modules: { sel: "/sel.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return typeof result === "string" ? result : (result as { html: string }).html;
}

const selectedValues = (html: string) => Array.from(html.matchAll(/<option\b([^>]*)>([^<]*)/g))
  .filter((m) => / selected/.test(m[1]))
  .map((m) => /value="([^"]*)"/.exec(m[1])?.[1] ?? m[2].trim());

describe("server render marks the option that matches v-model", () => {
  it("marks the matching option", async () => {
    const html = await render(`<select v-model="v"><option value="a">A</option><option value="b">B</option></select>`, `const v = ref('b')`);
    expect(selectedValues(html)).toEqual(["b"]);
  });
  it("matches an option without a value attribute by its text", async () => {
    const html = await render(`<select v-model="v"><option>One</option><option>Two</option></select>`, `const v = ref('Two')`);
    expect(selectedValues(html)).toEqual(["Two"]);
  });
  it("marks options made by v-for", async () => {
    const html = await render(`<select v-model="v"><option v-for="o in list" :key="o" :value="o">{{ o }}</option></select>`, `const list = ['x', 'y', 'z']\nconst v = ref('z')`);
    expect(selectedValues(html)).toEqual(["z"]);
  });
  it("marks one option inside an optgroup", async () => {
    const html = await render(`<select v-model="v"><optgroup label="g"><option value="a">A</option><option value="b">B</option></optgroup></select>`, `const v = ref('a')`);
    expect(selectedValues(html)).toEqual(["a"]);
  });
  it("marks only the first of two matching options", async () => {
    const html = await render(`<select v-model="v"><option value="a">A1</option><option value="a">A2</option></select>`, `const v = ref('a')`);
    expect(selectedValues(html)).toEqual(["a"]);
  });
  it("marks a number value", async () => {
    const html = await render(`<select v-model="v"><option value="1">1</option><option value="2">2</option></select>`, `const v = ref(2)`);
    expect(selectedValues(html)).toEqual(["2"]);
  });
  it("escapes: a value with quotes and ampersands still matches", async () => {
    const html = await render(`<select v-model="v"><option value="a&amp;b">x</option><option value="c">y</option></select>`, `const v = ref('a&b')`);
    expect(selectedValues(html)).toEqual(["a&amp;b"]);
  });
  it("marks nothing when no option matches", async () => {
    const html = await render(`<select v-model="v"><option value="a">A</option></select>`, `const v = ref('nope')`);
    expect(selectedValues(html)).toEqual([]);
  });
  it("marks the empty option for an empty value, even when it is not the first option", async () => {
    const first = await render(`<select v-model="v"><option value="">Choose</option><option value="a">A</option></select>`, `const v = ref('')`);
    expect(selectedValues(first)).toEqual([""]);
    const later = await render(`<select v-model="v"><option value="a">A</option><option value="">Choose</option></select>`, `const v = ref('')`);
    expect(selectedValues(later)).toEqual([""]);
  });
  it("leaves a select without a bound value alone", async () => {
    const html = await render(`<select><option value="a">A</option><option value="b" selected>B</option></select>`);
    expect(selectedValues(html)).toEqual(["b"]);
  });
  it("does not touch options outside a select", async () => {
    const html = await render(`<datalist id="d"><option value="a">A</option></datalist>`);
    expect(selectedValues(html)).toEqual([]);
  });
});

describe("client runtime", () => {
  it("renders selected on the matching option and nothing when none matches", async () => {
    const results = await runClientEngineProbe(`
      const opt = (v, text) => ({ type: "element", tag: "option", attrs: [{ kind: "static", name: "value", value: v }], events: [], children: [{ type: "text", value: text }] });
      const select = { type: "element", tag: "select", events: [],
        attrs: [{ kind: "dynamic", name: "value", value: "'b'", bindingId: "b1" }], children: [opt("a", "A"), opt("b", "B")] };
      const d = document.createElement("div");
      d.innerHTML = renderNode(select, {}, {}, "", "s0", "p1");
      const el = d.querySelector("select");
      t("b selected", el.value === "b", el.outerHTML);
      const none = { ...select, attrs: [{ kind: "dynamic", name: "value", value: "'zz'", bindingId: "b1" }] };
      d.innerHTML = renderNode(none, {}, {}, "", "s0", "p1");
      t("no match, none marked", d.querySelectorAll("option[selected]").length === 0, d.innerHTML);
    `);
    expectAllPass(results);
  });
});

describe("the model wins over an explicit selected", () => {
  it("moves selected to the option that matches the model", async () => {
    const html = await render(`<select v-model="v"><option value="a">A</option><option value="b" selected>B</option></select>`, `const v = ref('a')`);
    expect(selectedValues(html)).toEqual(["a"]);
  });
  it("keeps an explicit selected on the option that already matches", async () => {
    const html = await render(`<select v-model="v"><option value="a">A</option><option value="b" selected>B</option></select>`, `const v = ref('b')`);
    expect(selectedValues(html)).toEqual(["b"]);
  });
  it("leaves an explicit selected alone when no option matches the model", async () => {
    const html = await render(`<select v-model="v"><option value="a">A</option><option value="b" selected>B</option></select>`, `const v = ref('zz')`);
    expect(selectedValues(html)).toEqual(["b"]);
  });
  it("leaves a select with multiple alone", async () => {
    const html = await render(`<select multiple v-model="v"><option value="a" selected>A</option><option value="b">B</option></select>`, `const v = ref('b')`);
    expect(selectedValues(html)).toEqual(["a"]);
  });
  it("marks only the first of several matching options and clears the others", async () => {
    const html = await render(`<select v-model="v"><option value="a" selected>A1</option><option value="a">A2</option><option value="b" selected>B</option></select>`, `const v = ref('a')`);
    expect(selectedValues(html)).toEqual(["a"]);
  });
});
