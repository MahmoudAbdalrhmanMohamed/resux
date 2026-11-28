import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// `v-for="i in 5"` is valid in Vue and Nuxt and counts from 1. Resux expands a plain whole-number literal at
// compile time into an array, so the runtime stays arrays-only and pays nothing for it.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function compile(template: string, script = "") {
  const source = `${script ? `<script setup>\n${script}\n</script>\n` : ""}<template>${template}</template>`;
  return compileVueSource(source, { file: "/tmp/Range.vue", id: "range", name: "Range" });
}

// Compile, run the generated server module and render it, so the test covers the real output path.
async function render(template: string, script = ""): Promise<string> {
  const component = compile(template, script);
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".range-"));
  tempDirs.push(dir);
  const file = path.join(dir, "Range.mjs");
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page, components: {}, modules: { range: "/range.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return typeof result === "string" ? result : (result as { html: string }).html;
}

const items = (html: string, tag = "li") => Array.from(html.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "g")), (m) => m[1].replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, "").trim());

describe("compile: integer literal becomes an array", () => {
  it.each([
    ["0", "[]"],
    ["1", "[1]"],
    ["3", "[1, 2, 3]"],
  ])("in %s -> %s", (n, expected) => {
    expect(compile(`<ul><li v-for="x in ${n}">{{ x }}</li></ul>`).serverSource).toContain(`return (${expected});`);
  });

  it("accepts 1000 and builds all 1000 numbers", () => {
    const source = compile(`<ul><li v-for="x in 1000">{{ x }}</li></ul>`).serverSource;
    const match = /return \((\[1, 2, [^\]]*\])\);/.exec(source);
    expect(match).not.toBeNull();
    const list = JSON.parse(match![1]) as number[];
    expect(list).toHaveLength(1000);
    expect(list[0]).toBe(1);
    expect(list[999]).toBe(1000);
  });

  it("rejects 1001 with a clear error", () => {
    expect(() => compile(`<ul><li v-for="x in 1001">{{ x }}</li></ul>`)).toThrow(/limited to 1000/);
  });

  it("works with the 'of' form, an index alias and surrounding spaces", () => {
    expect(compile(`<ul><li v-for="(x, i) of 2">{{ x }}{{ i }}</li></ul>`).serverSource).toContain("return ([1, 2]);");
    expect(compile(`<ul><li v-for="x in   4  ">{{ x }}</li></ul>`).serverSource).toContain("return ([1, 2, 3, 4]);");
  });

  it("leaves identifiers, member expressions, arrays and calls unchanged", () => {
    const source = compile(
      `<ul><li v-for="a in list">{{ a }}</li><li v-for="b in obj.items">{{ b }}</li><li v-for="c in [7, 8]">{{ c }}</li><li v-for="d in make(2)">{{ d }}</li></ul>`,
      `const list = [1]\nconst obj = { items: [2] }\nconst make = (n) => [n]`,
    ).serverSource;
    expect(source).toContain("return (list);");
    expect(source).toContain("return (obj.items);");
    expect(source).toContain("return ([7, 8]);");
    expect(source).toContain("return (make(2));");
  });

  it("leaves a number held in a variable or expression unsupported (not expanded)", () => {
    const source = compile(`<ul><li v-for="a in count">{{ a }}</li><li v-for="b in 2 + 3">{{ b }}</li><li v-for="c in (3)">{{ c }}</li></ul>`, `const count = 3`).serverSource;
    expect(source).toContain("return (count);");
    expect(source).toContain("return (2 + 3);");
    expect(source).toContain("return ((3));");
  });

  it.each(["-3", "+3", "2.5", "3.", ".5", "1e3", "007", "0x10", "0b11", "3n"])("rejects the number-looking literal %s", (literal) => {
    expect(() => compile(`<ul><li v-for="x in ${literal}">{{ x }}</li></ul>`)).toThrow(/whole number written in plain digits/);
  });

  it("names the offending value in the error", () => {
    expect(() => compile(`<ul><li v-for="x in 2.5">{{ x }}</li></ul>`)).toThrow(/Got "2\.5"/);
  });
});

describe("server render: compile, run, render", () => {
  it("renders one item per number, counting from 1", async () => {
    expect(items(await render(`<ul><li v-for="n in 3">{{ n }}</li></ul>`))).toEqual(["1", "2", "3"]);
  });

  it("renders nothing for 0 and one item for 1", async () => {
    expect(items(await render(`<ul><li v-for="n in 0">{{ n }}</li></ul>`))).toEqual([]);
    expect(items(await render(`<ul><li v-for="n in 1">{{ n }}</li></ul>`))).toEqual(["1"]);
  });

  it("gives the 0-based index as the second alias", async () => {
    expect(items(await render(`<ul><li v-for="(n, i) in 3">{{ n }}-{{ i }}</li></ul>`))).toEqual(["1-0", "2-1", "3-2"]);
  });

  it("works with :key and with the 'of' form", async () => {
    expect(items(await render(`<ul><li v-for="n of 2" :key="n">k{{ n }}</li></ul>`))).toEqual(["k1", "k2"]);
  });

  it("renders 1000 items", async () => {
    const out = items(await render(`<ul><li v-for="n in 1000">{{ n }}</li></ul>`));
    expect(out).toHaveLength(1000);
    expect(out[999]).toBe("1000");
  });

  it("nests: outer and inner ranges multiply and both locals stay visible", async () => {
    const html = await render(`<div><section v-for="a in 2"><b v-for="b in 3">{{ a }}.{{ b }}</b></section></div>`);
    expect(items(html, "b")).toEqual(["1.1", "1.2", "1.3", "2.1", "2.2", "2.3"]);
  });

  it("nests a range inside an array loop and the reverse", async () => {
    const script = `const rows = ["x", "y"]`;
    expect(items(await render(`<div><p v-for="r in rows"><i v-for="n in 2">{{ r }}{{ n }}</i></p></div>`, script), "i")).toEqual(["x1", "x2", "y1", "y2"]);
    expect(items(await render(`<div><p v-for="n in 2"><i v-for="r in rows">{{ n }}{{ r }}</i></p></div>`, script), "i")).toEqual(["1x", "1y", "2x", "2y"]);
  });

  it("combines with v-if on a child and with state read inside the loop", async () => {
    const script = `import { ref } from "resuxjs"\nconst label = ref("L")`;
    const html = await render(`<ul><li v-for="n in 4"><span v-if="n % 2 === 0">{{ label }}{{ n }}</span></li></ul>`, script);
    expect(items(html).filter(Boolean)).toEqual(["L2", "L4"]);
  });

  it("is the same list as the equivalent array literal", async () => {
    const a = items(await render(`<ul><li v-for="n in 5">{{ n }}</li></ul>`));
    const b = items(await render(`<ul><li v-for="n in [1, 2, 3, 4, 5]">{{ n }}</li></ul>`));
    expect(a).toEqual(b);
  });
});

describe("client runtime: the same expression renders the same list", () => {
  it("renders a literal range source, the empty range, and a nested range in the browser block renderer", async () => {
    const results = await runClientEngineProbe(`
      const li = (source, extra = {}) => ({ type: "element", tag: "li", attrs: [], events: [],
        for: { source, value: "n", blockId: "b0", ...extra },
        children: [{ type: "interpolation", expression: "n", bindingId: "b1" }] });
      const ul = (child) => ({ type: "element", tag: "ul", attrs: [], events: [], children: [child] });
      const texts = (html) => { const d = document.createElement("div"); d.innerHTML = html; return Array.from(d.querySelectorAll("li")).map((e) => e.textContent.trim()).join(","); };
      const run = (node) => renderNode(node, {}, {}, "", "s0", "p1");
      t("range 3", texts(run(ul(li("[1, 2, 3]")))) === "1,2,3", texts(run(ul(li("[1, 2, 3]")))));
      t("range 0", texts(run(ul(li("[]")))) === "", texts(run(ul(li("[]")))));
      t("range 1", texts(run(ul(li("[1]")))) === "1", texts(run(ul(li("[1]")))));
      const withIndex = li("[1, 2]", { index: "i" });
      withIndex.children = [{ type: "interpolation", expression: "n", bindingId: "b1" }, { type: "text", value: "-" }, { type: "interpolation", expression: "i", bindingId: "b2" }];
      t("range with index", texts(run(ul(withIndex))) === "1-0,2-1", texts(run(ul(withIndex))));
    `);
    expectAllPass(results);
  });
});
