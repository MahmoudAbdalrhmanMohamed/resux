import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A component rendered outside a v-if/v-for block is server rendered and stays in the page. The parent's
// re-render only patched text and attribute bindings, so a child never received new props: changing a
// value the child reads left the child showing its first value, silently. The server now records which
// scope rendered each component, and the parent's re-render sends the child its new props so it renders
// again in place, the way a child inside a block already does.

const child = defineComponent({
  id: "m1", name: "Child", file: "Child.vue", handlers: [],
  template: [{
    type: "element", tag: "p", attrs: [{ kind: "static", name: "id", value: "child-label" }, { kind: "dynamic", name: "data-label", value: "props.label", bindingId: "b0" }],
    events: [], children: [{ type: "interpolation", expression: "props.label", bindingId: "b1" }]
  }] as TemplateNode[],
  async script(ctx) {
    const props = ctx.defineProps<{ label: string }>();
    return { props };
  }
});

const pageTemplate: TemplateNode[] = [
  {
    type: "element", tag: "p", attrs: [{ kind: "static", name: "id", value: "parent-label" }], events: [],
    children: [{ type: "interpolation", expression: "label.value", bindingId: "b0" }]
  },
  {
    type: "element", tag: "Child", attrs: [{ kind: "dynamic", name: "label", value: "label.value", bindingId: "b1" }],
    events: [], children: []
  }
];

const page = defineComponent({
  id: "p1", name: "Page", file: "Page.vue", handlers: ["next"],
  template: pageTemplate,
  async script(ctx) {
    const label = ctx.ref("first");
    function next() { label.value = "second"; }
    return { label, next };
  }
});

describe("server: a component outside a block records the scope that rendered it", () => {
  it("carries parentScopeId on the child scope", async () => {
    const result = await renderAppAsync({
      page, components: { Child: child },
      modules: { m1: "/m1.mjs", p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
    });
    const scopes = result.payload.scopes as Record<string, { moduleId: string; parentScopeId?: string }>;
    const pageScope = Object.entries(scopes).find(([, scope]) => scope.moduleId === "p1");
    const childScope = Object.entries(scopes).find(([, scope]) => scope.moduleId === "m1");
    expect(pageScope).toBeDefined();
    expect(childScope?.[1].parentScopeId).toBe(pageScope?.[0]);
    // The client finds the child by the position and tag the server recorded, so the payload the client
    // fixtures below hand-write has to carry them: without them a real page would not match either.
    expect((childScope?.[1] as { childOrdinal?: number }).childOrdinal).toBe(0);
    expect((childScope?.[1] as { childTag?: string }).childTag).toBe("Child");
    expect(result.html).toContain("first");
  });
});

describe("client runtime: a top-level child receives new props", () => {
  const setup = `
    const child = createClientComponent({
      id: "m1", name: "Child", handlers: [],
      declaredProps: ["label"],
      template: [{ type: "element", tag: "p", attrs: [{ kind: "dynamic", name: "data-label", value: "props.label", bindingId: "b0" }], events: [], children: [{ type: "interpolation", expression: "props.label", bindingId: "b1" }] }],
      async script(ctx) {
        const props = ctx.defineProps();
        return { props };
      }
    });
    globalThis.importComponent = async () => child;
    globalThis.__RESUX__ = { route: { path: "/" }, modules: { p1: "/p1.mjs", m1: "/m1.mjs" }, componentIds: { Child: "m1" }, scopes: {
      s1: { id: "s1", moduleId: "p1", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
      s2: { id: "s2", moduleId: "m1", parentScopeId: "s1", childOrdinal: 0, childTag: "Child", props: { label: "first" }, state: {}, globalStateKeys: [], asyncData: {} }
    } };
    document.body.innerHTML = '<p id="child"><span data-rx-text="s2:b1">first</span></p>';
  `;

  it("sends the new props to the child the server rendered", async () => {
    const results = await runClientEngineProbe(`${setup}
      const childText = () => document.querySelector('[data-rx-text="s2:b1"]').textContent;
      t("child starts at the server value", childText() === "first", childText());
      await refreshClientChildProps("s1", { ordinal: 0, tag: "Child", props: { label: "second" } });
      t("child shows the new prop", childText() === "second", childText());
      t("payload keeps the new prop", globalThis.__RESUX__.scopes.s2.props.label === "second", JSON.stringify(globalThis.__RESUX__.scopes.s2.props));
    `);
    expectAllPass(results);
  });

  it("leaves the child alone when the props did not change", async () => {
    const results = await runClientEngineProbe(`${setup}
      const childText = () => document.querySelector('[data-rx-text="s2:b1"]').textContent;
      await refreshClientChildProps("s1", { ordinal: 0, tag: "Child", props: { label: "first" } });
      t("child unchanged", childText() === "first", childText());
      t("payload unchanged", globalThis.__RESUX__.scopes.s2.props.label === "first", JSON.stringify(globalThis.__RESUX__.scopes.s2.props));
    `);
    expectAllPass(results);
  });

  it("emits a child patch for a component element outside a block", async () => {
    const results = await runClientEngineProbe(`${setup}
      const comp = createClientComponent({
        id: "p1", name: "Page", handlers: [],
        template: [{ type: "element", tag: "Child", attrs: [{ kind: "dynamic", name: "label", value: "label.value", bindingId: "b1" }], events: [], children: [] }],
        async script(ctx) {
          const label = ctx.ref("second");
          return { label };
        }
      });
      const record = await comp.createScope(globalThis.__RESUX__.scopes.s1, globalThis.__RESUX__.route);
      const patches = comp.render(record);
      const childPatch = patches.find((patch) => patch.type === "child");
      t("a child patch is rendered", !!childPatch, JSON.stringify(patches));
      t("it carries the new props", childPatch && childPatch.props && childPatch.props.label === "second", JSON.stringify(childPatch && childPatch.props));
      t("it points at the first component child", childPatch && childPatch.ordinal === 0, JSON.stringify(childPatch));
    `);
    expectAllPass(results);
  });
});
