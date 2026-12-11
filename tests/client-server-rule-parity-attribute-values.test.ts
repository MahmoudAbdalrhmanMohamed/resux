import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type TemplateNode } from "resuxjs/runtime";
import { writeClientRuntimeModule, nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// The client carries its own copy of the attribute-value rules (client-source/part-09: stringifyValue,
// stringifyAttributeValue, stringifyClassValue, stringifyStyleValue). A copy can drift, and then the server and the
// browser disagree about what a value becomes inside an attribute.
//
// This probe renders the same bindings twice, once by the server renderer and once by the mounted client runtime, and
// compares the attributes that come out. It compares what each side's element actually holds, read through the DOM on
// both sides, not the markup text: the two serializers escape differently (the server writes &lt; for a < in a value,
// the DOM serializer leaves it literal) while the parsed value is the same. Comparing markup would flag that escaping
// difference as a bug, and would also trip over the data-rx-* binding markers each side carries.
//
// The values are the ones the rules treat specially rather than plain strings: a plain object, an array, null,
// undefined, 0, false, a value that has to be escaped, a class map and a style map. The probe mounts, because the
// client applies attributes through the DOM and a value rule that only ever ran on the server would be skipped by a
// comparison of two strings.

const values = {
  obj: { a: 1, b: "x" },
  list: [1, 2],
  nil: null,
  undef: undefined,
  zero: 0,
  no: false,
  quote: 'a"b<c&d',
  cls: { on: true, off: false },
  sty: { fontSize: "12px", color: null },
};

const scriptSource = `const v = ${JSON.stringify(values)};`;

const bindings = [
  { name: "title", expression: "v.obj" },
  { name: "data-list", expression: "v.list" },
  { name: "data-nil", expression: "v.nil" },
  { name: "data-undef", expression: "v.undef" },
  { name: "data-zero", expression: "v.zero" },
  { name: "data-no", expression: "v.no" },
  { name: "data-quote", expression: "v.quote" },
  { name: "class", expression: "v.cls" },
  { name: "style", expression: "v.sty" },
];

const attrNodes = bindings.map((binding) => ({
  kind: "dynamic",
  name: binding.name,
  value: binding.expression,
  bindingId: `b-${binding.name}`,
}));

/** What an element holds, as data: attribute name to value, markers excluded, plus the marker names it carries. */
function describeElement(element: Element): { attrs: Record<string, string>; markers: string[] } {
  const attrs: Record<string, string> = {};
  const markers: string[] = [];
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.name.startsWith("data-rx-")) {
      markers.push(attribute.name);
      continue;
    }
    attrs[attribute.name] = attribute.value;
  }
  return { attrs, markers: markers.sort() };
}

async function serverElement(): Promise<ReturnType<typeof describeElement>> {
  const page = defineComponent({
    id: "p1",
    name: "ParityPage",
    file: "ParityPage.vue",
    handlers: [],
    script: async () => ({ v: values }),
    template: [
      { type: "element", tag: "div", attrs: attrNodes, events: [], children: [] },
    ] as unknown as TemplateNode[],
  });
  const result = await renderApp({
    page,
    components: {},
    modules: { p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = result.html;
  const element = window.document.querySelector("div");
  if (!element) {
    throw new Error("the server render produced no div");
  }
  return describeElement(element as unknown as Element);
}

async function clientElement(): Promise<ReturnType<typeof describeElement>> {
  const tempDir = path.join(os.tmpdir(), `resux-attr-parity-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);
  await writeFile(
    handlerFile,
    `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
${scriptSource}
const __template = [
  { type: "element", tag: "button", attrs: [], events: [{ name: "click", handler: "toggle" }], children: [{ type: "text", value: "Toggle" }] },
  { type: "element", tag: "section", attrs: [], events: [], if: { expression: "show.value", blockId: "b0" }, children: [
    { type: "element", tag: "div", attrs: ${JSON.stringify(attrNodes)}, events: [], children: [] } ] }
];
async function script(ctx) {
  const show = ctx.useState("show", () => false);
  function toggle() { show.value = !show.value; }
  return { v, show, toggle };
}
export default createClientComponent({ id: "m0", name: "Attrs", file: "Attrs.vue", script, template: __template, handlers: ["toggle"] });
`,
    "utf8",
  );
  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `<button data-rx-on-click="s0:m0:toggle">Toggle</button><span data-rx-block="s0:b0"></span>`;
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: { s0: { id: "s0", moduleId: "m0", state: {}, asyncData: {} } },
      modules: { m0: pathToFileURL(handlerFile).href },
    },
    __RESUX_INSTALLED__: false,
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  window.document.querySelector("button")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !window.document.querySelector("div")) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const element = window.document.querySelector("div");
  if (!element) {
    throw new Error("the client mount produced no div");
  }
  return describeElement(element as unknown as Element);
}

describe("client and server agree on what an attribute value becomes", () => {
  it("puts the same values in the same attributes for the same bindings", async () => {
    const server = await serverElement();
    const client = await clientElement();
    // Spelled out, so the test also records the rule it found rather than only that the two sides match. A plain
    // object becomes indented JSON, an array the same, null and undefined drop the attribute, 0 and false stay.
    expect(server.attrs).toEqual({
      title: '{\n  "a": 1,\n  "b": "x"\n}',
      "data-list": "[\n  1,\n  2\n]",
      "data-zero": "0",
      "data-no": "false",
      "data-quote": 'a"b<c&d',
      class: "on",
      style: "font-size:12px",
    });
    expect(client.attrs).toEqual(server.attrs);
  }, 20000);
});
