import { describe, expect, it } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Review probes for component attribute fallthrough: directive-like attributes stay off the root, and keyed children
// the server rendered keep their attributes (and state) when the block first re-renders in the browser.

const childRoot: TemplateNode[] = [{
  type: "element", tag: "button", events: [{ name: "click", handler: "inc" }],
  attrs: [{ kind: "static", name: "class", value: "c" }],
  children: [{ type: "interpolation", expression: "n.value", bindingId: "b0" }],
}];
const child = () => defineComponent({
  id: "m1", name: "Child", file: "Child.vue", handlers: ["inc"], template: childRoot, declaredProps: ["label"], inheritAttrs: true,
  async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc }; },
});
const CLIENT_CHILD = `createClientComponent({ id: "m1", name: "Child", handlers: ["inc"], declaredProps: ["label"], inheritAttrs: true,
  template: [{ type: "element", tag: "button", attrs: [{ kind: "static", name: "class", value: "c" }], events: [{ name: "click", handler: "inc" }],
    children: [{ type: "interpolation", expression: "n.value", bindingId: "b0" }] }],
  async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc }; } })`;

const listNode = {
  type: "element", tag: "Child", events: [], children: [], for: { source: "items.value", value: "r", blockId: "b0" },
  attrs: [{ kind: "dynamic", name: "key", value: "r" }, { kind: "static", name: "label", value: "L" }, { kind: "static", name: "class", value: "p" },
    { kind: "static", name: "data-row", value: "1" }],
};

async function renderList(items: string[]) {
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], async script(ctx) { return { items: ctx.ref(items) }; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [listNode as never] }],
  });
  return renderAppAsync({
    page, components: { Child: child() }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("directive-like attributes", () => {
  it("v-* attributes on a component tag are not copied to the root (server)", async () => {
    const page = defineComponent({
      id: "p1", name: "Page", file: "Page.vue", handlers: [], async script() { return {}; },
      template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Child", events: [], children: [],
        attrs: [{ kind: "dynamic", name: "v-show", value: "true" }, { kind: "static", name: "v-custom", value: "" }, { kind: "static", name: "title", value: "t" }] }] }],
    });
    const { html } = await renderAppAsync({
      page, components: { Child: child() }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
    });
    expect(html).not.toContain("v-show");
    expect(html).not.toContain("v-custom");
    expect(html).toContain('title="t"');
  });
});

describe("server-rendered keyed children keep their attributes", () => {
  it("adopted children keep class, data-* and state; a new child gets the same attributes", async () => {
    const r = await renderList(["a", "b"]);
    expect(r.html).toContain('class="c p"');
    const enc = encodeURIComponent;
    expectAllPass(await runClientEngineProbe(`
      const comps = { m1: ${CLIENT_CHILD} };
      globalThis.importComponent = async (id) => comps[id];
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(r.payload))}"));
      document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + r.html + "</div>")}");
      const node = ${JSON.stringify(listNode)};
      const settle = () => new Promise((res) => setTimeout(res, 40));
      const btns = () => Array.from(document.querySelectorAll("main button"));
      t("two rendered", btns().length === 2, document.body.innerHTML);
      await handleDelegatedEvent("click", { target: btns()[0], preventDefault() {}, stopPropagation() {} });
      await settle();
      const h = renderNode(node, { items: { value: ["a", "b", "c"] } }, {}, "", "s0", "p1");
      applyPatches("s0", [{ type: "block", id: "b0", value: h.slice(h.indexOf(">") + 1, h.lastIndexOf("<")) }]);
      await settle();
      const now = btns();
      t("three buttons", now.length === 3, document.body.innerHTML);
      t("all have class c p and data-row", now.every((b) => b.getAttribute("class") === "c p" && b.getAttribute("data-row") === "1"), now.map((b) => b.outerHTML).join("|"));
      t("first keeps its state", now[0].textContent.trim() === "1", now[0].outerHTML);
      t("declared label not on the root", now.every((b) => !b.hasAttribute("label")), "");
    `));
  });
});

describe("compiler: props that cannot be read", () => {
  const declared = (script: string) => {
    const src = compileVueSource(`<script setup lang="ts">\n${script}\n</script>\n<template><div>x</div></template>`, { file: "C.vue", id: "m1", name: "C" }).serverSource;
    return JSON.parse(/declaredProps: (null|\[[^\]]*\])/.exec(src)![1]);
  };
  it("a bare defineProps() is treated as unknown, so only class, style, id, aria-* and data-* fall through", () => {
    expect(declared("const props = defineProps();")).toBeNull();
    expect(declared("const props = defineProps<{ a: string }>();")).toEqual(["a"]);
  });
});
