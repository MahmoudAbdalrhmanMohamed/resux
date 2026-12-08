import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { compileVueSource } from "../src/compiler/index.js";

// A child component's own template reads its props by name, the way Vue does: `defineProps({ label })` plus
// `{{ label }}` in the template. The compiled template looks the name up in the render locals, then the
// component scope, then globals, and none of those held the props, so the child rendered an empty text node
// with no error. The child's props are now the template locals, and a scope that carries props is read too.

function badgeChild() {
  return defineComponent({
    id: "m1", name: "PropBadge", file: "PropBadge.vue", handlers: [],
    template: [{
      type: "element", tag: "span",
      attrs: [{ kind: "static", name: "data-testid", value: "badge" }],
      events: [],
      children: [{ type: "interpolation", expression: "label", bindingId: "b0" }]
    }] as TemplateNode[],
    async script(ctx: any) {
      const props = ctx.defineProps();
      return { props };
    }
  });
}

const localChild = defineComponent({
  id: "m2", name: "LocalChild", file: "LocalChild.vue", handlers: [],
  template: [{
    type: "element", tag: "span",
    attrs: [{ kind: "static", name: "data-testid", value: "local" }],
    events: [],
    children: [{ type: "interpolation", expression: "text", bindingId: "b0" }]
  }] as TemplateNode[],
  async script() {
    const text = "local-text";
    return { text };
  }
});

async function renderPage(template: TemplateNode[]) {
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [],
    template,
    async script(ctx: any) {
      const label = ctx.ref("prop-value");
      return { label };
    }
  });
  return renderAppAsync({
    page,
    components: { PropBadge: badgeChild(), LocalChild: localChild } as never,
    modules: { m1: "/m1.mjs", m2: "/m2.mjs", p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
  });
}

const boundChild: TemplateNode = {
  type: "element", tag: "PropBadge",
  attrs: [{ kind: "dynamic", name: "label", value: "label.value", bindingId: "b1" }],
  events: [], children: []
};

describe("server: a child's own template reads its props by name", () => {
  it("renders a bound prop in the child's text", async () => {
    const result = await renderPage([boundChild]);
    expect(result.html).toContain(">prop-value<");
  });

  it("renders a literal prop in the child's text", async () => {
    const result = await renderPage([{
      type: "element", tag: "PropBadge",
      attrs: [{ kind: "static", name: "label", value: "literal-value" }],
      events: [], children: []
    }]);
    expect(result.html).toContain(">literal-value<");
  });

  it("renders the prop of a child inside a v-if", async () => {
    const result = await renderPage([{
      ...boundChild,
      if: { expression: "label.value", blockId: "i0" }
    } as TemplateNode]);
    expect(result.html).toContain(">prop-value<");
  });

  it("still renders a child binding that is a local value and not a prop", async () => {
    const result = await renderPage([{
      type: "element", tag: "LocalChild", attrs: [], events: [], children: []
    }]);
    expect(result.html).toContain(">local-text<");
  });
});

describe("server: each child carries the position and tag the browser will look it up by", () => {
  it("records the position of the children it rendered and marks a block's child", async () => {
    const result = await renderPage([
      boundChild,
      { ...boundChild } as TemplateNode,
      { ...boundChild } as TemplateNode,
      { ...boundChild, if: { expression: "label.value", blockId: "i0" } } as TemplateNode
    ]);
    const scopes = Object.entries(result.payload.scopes as Record<string, { moduleId: string; childOrdinal?: number; childTag?: string; childInBlock?: boolean }>)
      .filter(([, scope]) => scope.moduleId === "m1");
    const positions = scopes.filter(([, scope]) => scope.childInBlock !== true).map(([, scope]) => scope.childOrdinal).sort();
    expect(positions).toEqual([0, 1, 2]);
    expect(scopes.filter(([, scope]) => scope.childInBlock === true)).toHaveLength(1);
    expect(scopes.every(([, scope]) => scope.childTag === "PropBadge")).toBe(true);
  });

  it("counts a built-in that renders without a scope, so the positions after it still line up", async () => {
    const result = await renderPage([
      { type: "element", tag: "Icon", attrs: [{ kind: "static", name: "name", value: "lucide:check" }], events: [], children: [] } as TemplateNode,
      boundChild
    ]);
    const child = Object.values(result.payload.scopes as Record<string, { moduleId: string; childOrdinal?: number }>)
      .find((scope) => scope.moduleId === "m1");
    expect(child?.childOrdinal).toBe(1);
  });
});

describe("server: a child rendered into a slot is one of the page's own positions", () => {
  const wrapper = defineComponent({
    id: "m3", name: "Wrapper", file: "Wrapper.vue", handlers: [],
    template: [{
      type: "element", tag: "div", attrs: [], events: [],
      children: [{ type: "element", tag: "slot", attrs: [], events: [], children: [] }]
    }] as TemplateNode[],
    async script() { return {}; }
  });

  async function renderWithSlot() {
    const page = defineComponent({
      id: "p1", name: "Page", file: "Page.vue", handlers: [],
      template: [{
        type: "element", tag: "Wrapper", attrs: [], events: [],
        children: [boundChild]
      }] as TemplateNode[],
      async script(ctx: any) {
        const label = ctx.ref("prop-value");
        return { label };
      }
    });
    return renderAppAsync({
      page,
      components: { PropBadge: badgeChild(), Wrapper: wrapper } as never,
      modules: { m1: "/m1.mjs", m3: "/m3.mjs", p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
    });
  }

  it("renders the slot child's prop", async () => {
    const result = await renderWithSlot();
    expect(result.html).toContain(">prop-value<");
  });

  it("records the slot child after the wrapper, under the page scope", async () => {
    const result = await renderWithSlot();
    const scopes = Object.entries(result.payload.scopes as Record<string, { moduleId: string; parentScopeId?: string; childOrdinal?: number; childTag?: string; props?: Record<string, unknown> }>);
    const page = scopes.find(([, scope]) => scope.moduleId === "p1");
    const child = scopes.find(([, scope]) => scope.moduleId === "m1");
    const wrapperScope = scopes.find(([, scope]) => scope.moduleId === "m3");
    expect(child?.[1].parentScopeId).toBe(page?.[0]);
    expect(child?.[1].childOrdinal).toBe(1);
    expect(child?.[1].childTag).toBe("PropBadge");
    expect(child?.[1].props).toEqual({ label: "prop-value" });
    expect(wrapperScope?.[1].childOrdinal).toBe(0);
  });
});

describe("compiler: a bare prop name in a child template falls back to the scope props", () => {
  it("emits a scope.props lookup for the reference", () => {
    const compiled = compileVueSource(
      `<script setup>\nconst props = defineProps({ label: { type: String, default: "" } })\n</script>\n<template><span>{{ label }}</span></template>`,
      { file: "PropBadge.vue", id: "m1", name: "PropBadge" }
    );
    const code = Object.values(compiled as Record<string, unknown>)
      .filter((value) => typeof value === "string")
      .join("\n");
    expect(code).toContain('"label" in scope.props');
  });
});
