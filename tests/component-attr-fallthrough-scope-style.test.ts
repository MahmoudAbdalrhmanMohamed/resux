import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A child with inheritAttrs: false still gets the parent's scoped-style marker on its root (like Vue), and a live
// style patch keeps a ";" inside url(...) or quotes in one piece.

async function render(inheritAttrs: boolean, styleScopeId?: string) {
  const child = defineComponent({
    id: "m1", name: "Child", file: "Child.vue", handlers: [], declaredProps: [], inheritAttrs,
    template: [{ type: "element", tag: "div", events: [], children: [{ type: "text", value: "x" }], attrs: [{ kind: "static", name: "class", value: "c" }] }] as never,
    async script() { return {}; },
  });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], styleScopeId,
    async script() { return {}; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{
      type: "element", tag: "Child", events: [], children: [], attrs: [{ kind: "static", name: "title", value: "t" }] as never,
    }] }] as TemplateNode[],
  });
  return renderAppAsync({ page, components: { Child: child }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
}

describe("fallthrough scoped marker and style parsing", () => {
  it("server: inheritAttrs false keeps the parent's scoped-style marker but passes no attributes", async () => {
    const { html } = await render(false, "data-v-rx-test");
    expect(/<div [^>]*data-v-rx-test=""/.test(html)).toBe(true);
    expect(html).not.toContain('title="t"');
    expect((await render(false)).html).not.toContain("data-v-");
  });

  it("client: inheritAttrs false still returns the scoped-style marker", async () => {
    const r = await render(false);
    const enc = encodeURIComponent;
    expectAllPass(await runClientEngineProbe(`
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(r.payload))}"));
      const off = clientFallthroughAttrs({ inheritAttrs: false }, [{ name: "title", value: "t", dynamic: false }], "s0", "data-v-x");
      t("marker kept", off.length === 1 && off[0] === 'data-v-x=""', JSON.stringify(off));
      t("no marker without scope", clientFallthroughAttrs({ inheritAttrs: false }, [], "s0", "").length === 0, "");
    `));
  });

  it("client: a ';' inside url(...) or quotes is not split by a live style patch", async () => {
    const r = await render(true);
    const enc = encodeURIComponent;
    expectAllPass(await runClientEngineProbe(`
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(r.payload))}"));
      document.body.innerHTML = '<main><div style="color: red; background: url(data:image/png;base64,AAA)"></div></main>';
      const el = document.querySelector("div");
      el.setAttribute("data-rx-fs-s0-b2", "content: 'a;b'");
      patchFallthroughAttribute(el, "style", "data-rx-fs-s0-b2", "margin: 2px");
      t("own url untouched", el.getAttribute("style").indexOf("url(data:image/png;base64,AAA)") >= 0, el.getAttribute("style"));
      t("new value added", el.getAttribute("style").indexOf("margin: 2px") >= 0, el.getAttribute("style"));
      el.setAttribute("style", "color: red; background: url(data:image/png;base64,BBB)");
      el.setAttribute("data-rx-fs-s0-b2", "background: url(data:image/png;base64,BBB)");
      patchFallthroughAttribute(el, "style", "data-rx-fs-s0-b2", "");
      t("parent url removed whole", el.getAttribute("style") === "color: red", el.getAttribute("style"));
    `));
  });
});
