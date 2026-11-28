import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Review probes for the live fallthrough patch: overlap between the parent's and the child's own class and style,
// and a child root that has its own dynamic class.

async function render(childRoot: TemplateNode[], tagAttrs: unknown[], childScript?: () => Record<string, unknown>) {
  const child = defineComponent({
    id: "m1", name: "Child", file: "Child.vue", handlers: [], template: childRoot, declaredProps: [], inheritAttrs: true,
    async script(ctx) { return childScript ? childScript.call(null, ctx) : {}; },
  });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [],
    async script(ctx) { return { cls: ctx.ref("c x"), sty: ctx.ref("color: blue") }; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Child", attrs: tagAttrs as never, events: [], children: [] }] }],
  });
  return renderAppAsync({ page, components: { Child: child }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
}

const own: TemplateNode[] = [{ type: "element", tag: "div", events: [], children: [{ type: "text", value: "x" }],
  attrs: [{ kind: "static", name: "class", value: "c" }, { kind: "static", name: "style", value: "color: red" }] }];
const attrs = [
  { kind: "dynamic", name: "class", value: "cls.value", bindingId: "b1" },
  { kind: "dynamic", name: "style", value: "sty.value", bindingId: "b2" },
];

async function probe(r: Awaited<ReturnType<typeof render>>, body: string) {
  const enc = encodeURIComponent;
  return runClientEngineProbe(`
    globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(r.payload))}"));
    document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + r.html + "</div>")}");
    const div = () => document.querySelector("main div");
    const scope = document.querySelector("[data-rx-attr-b1]").getAttribute("data-rx-attr-b1").split(":")[0];
    ${body}
  `);
}

describe("live fallthrough review", () => {
  it("parent class equal to the child's own token keeps the child's own", async () => {
    const r = await render(own, attrs);
    const out = await probe(r, `
      applyPatches(scope, [{ type: "attr", id: "b1", attr: "class", value: "y" }]);
      t("own c kept", div().classList.contains("c"), div().outerHTML);`);
    expect(out.filter((x) => !x.pass).map((x) => x.name + " :: " + x.detail)).toEqual([]);
  });
  it("parent style property equal to the child's own keeps the child's own", async () => {
    const r = await render(own, attrs);
    const out = await probe(r, `
      applyPatches(scope, [{ type: "attr", id: "b2", attr: "style", value: "margin: 1px" }]);
      t("own color kept", div().style.color === "red", div().outerHTML);`);
    expect(out.filter((x) => !x.pass).map((x) => x.name + " :: " + x.detail)).toEqual([]);
  });
});
