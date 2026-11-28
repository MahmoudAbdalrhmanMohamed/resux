import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Binding ids restart in every component, so a parent's marker on a child's root must not collide with the child
// root's own marker of the same id, and a live patch of the child's own class or style must keep what the parent
// of the component tag applied.

function childRoot(dynamicRoot: boolean): TemplateNode[] {
  return [{
    type: "element", tag: "div", events: [], children: [{ type: "text", value: "x" }],
    attrs: dynamicRoot
      ? [{ kind: "dynamic", name: "class", value: "on.value ? 'on' : 'off'", bindingId: "b1" }, { kind: "dynamic", name: "data-x", value: "dx.value", bindingId: "b2" }]
      : [{ kind: "static", name: "class", value: "c" }],
  }] as never;
}

async function render(dynamicRoot: boolean) {
  const child = defineComponent({
    id: "m1", name: "Child", file: "Child.vue", handlers: [], template: childRoot(dynamicRoot), declaredProps: [], inheritAttrs: true,
    async script(ctx) { return { on: ctx.ref(false), dx: ctx.ref("d") }; },
  });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [],
    async script(ctx) { return { ttl: ctx.ref("t1"), pcls: ctx.ref("p") }; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{
      type: "element", tag: "Child", events: [], children: [],
      attrs: [
        { kind: "static", name: "class", value: "row" },
        { kind: "static", name: "style", value: "margin: 1px" },
        { kind: "dynamic", name: "title", value: "ttl.value", bindingId: "b1" },
        { kind: "dynamic", name: "data-x", value: "ttl.value", bindingId: "b2" },
      ] as never,
    }] }],
  });
  return renderAppAsync({ page, components: { Child: child }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
}

describe("fallthrough markers", () => {
  it("server: the parent's markers name its scope and do not reuse the child's own marker names", async () => {
    const { html } = await render(true);
    expect(html).toContain('data-rx-attr-b1="s1:b1"');
    expect(html).toContain('data-rx-fa-s0-b1=""');
    expect(html).toContain('data-rx-fa-s0-b2=""');
    expect(html.match(/data-rx-attr-b1=/g)?.length).toBe(1);
    expect(html.match(/data-rx-attr-b2=/g)?.length).toBe(1);
  });

  it("server: the parent's static class and style are only remembered when the child's root has dynamic attributes", async () => {
    expect((await render(true)).html).toContain('data-rx-fc-static="row"');
    expect((await render(false)).html).not.toContain("data-rx-fc-static");
    expect((await render(false)).html).not.toContain("data-rx-fs-static");
  });

  it("client: a parent patch and a child patch with the same binding id each reach their own attribute", async () => {
    const r = await render(true);
    const enc = encodeURIComponent;
    expectAllPass(await runClientEngineProbe(`
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(r.payload))}"));
      document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + r.html + "</div>")}");
      const div = () => document.querySelector("main div");
      applyPatches("s0", [{ type: "attr", id: "b1", attr: "title", value: "t2" }, { type: "attr", id: "b2", attr: "data-x", value: "px" }]);
      t("parent title patched", div().getAttribute("title") === "t2", div().outerHTML);
      t("parent data-x patched", div().getAttribute("data-x") === "px", div().outerHTML);
      t("child class untouched by parent patch", div().getAttribute("class") === "off row", div().outerHTML);
      applyPatches("s1", [{ type: "attr", id: "b1", attr: "class", value: "on" }]);
      t("child patch keeps the parent's static class", div().getAttribute("class") === "on row", div().outerHTML);
      t("child patch did not touch title", div().getAttribute("title") === "t2", div().outerHTML);
      applyPatches("s1", [{ type: "attr", id: "b1", attr: "class", value: "" }]);
      t("emptied child class leaves the parent's", div().getAttribute("class") === "row", div().outerHTML);
    `));
  });
});
