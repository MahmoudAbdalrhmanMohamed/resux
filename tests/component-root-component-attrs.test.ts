import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A component whose only root is another component passes the attributes written on its tag to that component's
// root element, as Vue does. Cases the child cannot take (v-if on the root component, inheritAttrs false, several
// roots) still drop them and warn.

const el = (tag: string, attrs: any[] = [], extra: Record<string, unknown> = {}): TemplateNode =>
  ({ type: "element", tag, attrs, events: [], children: [{ type: "text", value: "x" }], ...extra }) as TemplateNode;
const attr = (name: string, value: string) => ({ kind: "static" as const, name, value });
let counter = 0;

async function render(outerTemplate: TemplateNode[], tagAttrs: any[], innerExtra: Record<string, unknown> = {}, innerTemplate?: TemplateNode[], tagEvents: any[] = []) {
  const id = `rc${++counter}`;
  const deep = defineComponent({ id: `${id}d`, name: "Deep", file: "Deep.vue", handlers: [], template: [el("section", [attr("class", "deep")])], async script() { return {}; } });
  const inner = defineComponent({ id: `${id}i`, name: "Inner", file: "Inner.vue", handlers: [], template: innerTemplate ?? [el("div", [attr("class", "in")])], async script() { return {}; }, ...innerExtra });
  const outer = defineComponent({ id, name: "Outer", file: "Outer.vue", handlers: [], template: outerTemplate, async script() { return {}; } });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], async script() { return {}; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Outer", attrs: tagAttrs, events: tagEvents, children: [] }] }],
  });
  return renderAppAsync({
    page, components: { Outer: outer, Inner: inner, Deep: deep },
    modules: { [id]: `/${id}.mjs`, [`${id}i`]: `/${id}i.mjs`, [`${id}d`]: `/${id}d.mjs`, p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("root component passes attributes on (server)", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());
  const dropped = () => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("another component as its root"));
  const tagAttrs = [attr("class", "x"), attr("id", "y")];

  it("puts class and id on the inner component's root and merges class", async () => {
    const { html } = await render([el("Inner")], tagAttrs);
    expect(html).toContain('<div class="in x" id="y">x</div>');
    expect(dropped()).toHaveLength(0);
  });

  it("passes a native listener on the tag to the inner component's root", async () => {
    const { html } = await render([el("Inner")], [], {}, undefined, [{ name: "click", handler: "go", native: true }]);
    expect(html).toMatch(/<div class="in" data-rx-on-click="[^"]+">x<\/div>/);
  });

  it("passes them through two root components", async () => {
    const { html } = await render([el("Inner")], tagAttrs, {}, [el("Deep")]);
    expect(html).toContain('<section class="deep x" id="y">x</section>');
  });

  it("does not pass them when the inner component sets inheritAttrs false, and warns", async () => {
    const { html } = await render([el("Inner")], tagAttrs, { inheritAttrs: false });
    expect(html).not.toContain('id="y"');
    expect(dropped()).toHaveLength(1);
  });

  it("does not pass them when the root component has v-if, and warns", async () => {
    const { html } = await render([el("Inner", [], { if: { expression: "true", blockId: "b0" } })], tagAttrs);
    expect(html).not.toContain('id="y"');
    expect(dropped()).toHaveLength(1);
  });

  it("does not pass them when the inner component has several roots, and warns", async () => {
    const { html } = await render([el("Inner")], tagAttrs, {}, [el("div"), el("p")]);
    expect(html).not.toContain('id="y"');
    expect(dropped()).toHaveLength(1);
  });
});

describe("root component passes attributes on (browser-created component)", () => {
  const setup = `
    const inner = createClientComponent({ id: "m2", name: "Inner", handlers: [],
      template: [{ type: "element", tag: "div", attrs: [{ kind: "static", name: "class", value: "in" }], events: [], children: [{ type: "text", value: "x" }] }],
      async script() { return {}; } });
    const outer = createClientComponent({ id: "m1", name: "Outer", handlers: [],
      template: [{ type: "element", tag: "Inner", attrs: [], events: [], children: [] }],
      async script() { return {}; } });
    globalThis.importComponent = async (id) => (id === "m1" ? outer : inner);
    globalThis.__RESUX__ = { route: { path: "/" }, scopes: {}, modules: { m1: "/m1.mjs", m2: "/m2.mjs" }, componentIds: { Outer: "m1", Inner: "m2" } };
    document.body.innerHTML = '<div id="host"><span data-rx-block="s0:b0" style="display: contents;"></span></div>';
    const blockNode = { type: "element", tag: "div", attrs: [], events: [], if: { expression: "show", blockId: "b0" },
      children: [{ type: "element", tag: "Outer", attrs: [{ kind: "static", name: "class", value: "x" }, { kind: "static", name: "id", value: "y" }], events: [], children: [] }] };
    const render = (show) => { const h = renderNode(blockNode, { show }, {}, "", "s0", "p1"); return h.slice(h.indexOf(">") + 1, h.lastIndexOf("</span>")); };
    const settle = () => new Promise((r) => setTimeout(r, 60));
  `;

  it("puts the tag's attributes on the inner component's root once it mounts", async () => {
    expectAllPass(await runClientEngineProbe(`${setup}
      applyPatches("s0", [{ type: "block", id: "b0", value: render(true) }]);
      await settle();
      const div = document.querySelector("#host div.in");
      t("inner rendered", !!div, document.body.innerHTML);
      t("id passed", div && div.getAttribute("id") === "y", document.body.innerHTML);
      t("class merged", div && div.getAttribute("class") === "in x", document.body.innerHTML);
      t("no placeholder left", !document.querySelector("[data-rx-child]"), document.body.innerHTML);
    `));
  });
});
