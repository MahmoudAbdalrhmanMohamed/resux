import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A parent's dynamic class and style on a component tag are patched onto the child's root when they change, without
// losing the child's own class and style, and the parent's scoped-style marker is on the child's root.

const childRoot: TemplateNode[] = [{
  type: "element", tag: "div", events: [], children: [{ type: "text", value: "x" }],
  attrs: [{ kind: "static", name: "class", value: "c" }, { kind: "static", name: "style", value: "color: red" }],
}];
const tagAttrs = [
  { kind: "dynamic" as const, name: "class", value: "cls.value", bindingId: "b1" },
  { kind: "dynamic" as const, name: "style", value: "sty.value", bindingId: "b2" },
  { kind: "dynamic" as const, name: "title", value: "ttl.value", bindingId: "b3" },
];

async function render(styleScopeId?: string) {
  const child = defineComponent({
    id: "m1", name: "Child", file: "Child.vue", handlers: [], template: childRoot, declaredProps: [], inheritAttrs: true,
    async script() { return {}; },
  });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], styleScopeId,
    async script(ctx) { return { cls: ctx.ref("a b"), sty: ctx.ref("margin: 1px"), ttl: ctx.ref("t1") }; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Child", attrs: tagAttrs, events: [], children: [] }] }],
  });
  return renderAppAsync({
    page, components: { Child: child }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("live fallthrough patches", () => {
  it("server: the root carries markers and the applied class and style values", async () => {
    const { html } = await render();
    expect(html).toContain('class="c a b"');
    expect(html).toMatch(/data-rx-attr-b1="s\d+:b1"/);
    expect(html).toContain('data-rx-fv-b1="a b"');
    expect(html).toContain('data-rx-fv-b2="margin: 1px"');
    expect(html).toContain('title="t1"');
  });

  it("server: the parent's scoped-style marker is on the child's root", async () => {
    const { html } = await render("data-v-rx-test");
    expect(/<div [^>]*data-v-rx-test=""/.test(html)).toBe(true);
    expect((await render()).html).not.toContain("data-v-rx-test");
  });

  it("client: patches merge class and style and leave the child's own", async () => {
    const r = await render();
    const enc = encodeURIComponent;
    expectAllPass(await runClientEngineProbe(`
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(r.payload))}"));
      document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + r.html + "</div>")}");
      const div = () => document.querySelector("main div");
      const scope = document.querySelector("[data-rx-attr-b1]").getAttribute("data-rx-attr-b1").split(":")[0];
      applyPatches(scope, [{ type: "attr", id: "b1", attr: "class", value: "q r" }, { type: "attr", id: "b2", attr: "style", value: "margin: 4px; padding: 2px" }, { type: "attr", id: "b3", attr: "title", value: "t2" }]);
      t("class swapped, own kept", div().getAttribute("class") === "c q r", div().outerHTML);
      t("style swapped, own kept", div().style.color === "red" && div().style.margin === "4px" && div().style.padding === "2px", div().outerHTML);
      t("plain attribute patched", div().getAttribute("title") === "t2", div().outerHTML);
      applyPatches(scope, [{ type: "attr", id: "b1", attr: "class", value: "" }, { type: "attr", id: "b2", attr: "style", value: "" }]);
      t("emptied: only own class", div().getAttribute("class") === "c", div().outerHTML);
      t("emptied: only own style", div().style.color === "red" && div().style.margin === "", div().outerHTML);
      applyPatches(scope, [{ type: "attr", id: "b1", attr: "class", value: "z" }]);
      t("set again", div().getAttribute("class") === "c z", div().outerHTML);
    `));
  });
});
