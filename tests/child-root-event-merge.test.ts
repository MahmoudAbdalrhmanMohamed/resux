import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

// A component's DOM listener falls through to its root. When the root already listens for the same event, the parent's
// handler used to be dropped - no error, no warning, nothing ran - which is the same silent shape as the duplicated
// attribute that made a v-model control lose its author's handler. The root's entries keep their place and the parent's
// are appended, so both run, in that order.

function fieldChild() {
  return defineComponent({
    id: "m2", name: "Field", file: "Field.vue", handlers: ["ownChange"],
    template: [{
      type: "element", tag: "select",
      attrs: [{ kind: "static", name: "id", value: "city" }],
      events: [{ name: "change", handler: "ownChange", modifiers: [] }],
      children: []
    }] as unknown as TemplateNode[],
    async script(ctx: any) {
      const city = ctx.ref("cairo");
      function ownChange() {}
      return { city, ownChange };
    }
  });
}

async function renderPage(events: TemplateNode["events"]) {
  const page = defineComponent({
    id: "m1", name: "Page", file: "Page.vue", handlers: ["recalculate", "log"],
    template: [{ type: "element", tag: "Field", attrs: [], events, children: [] }] as unknown as TemplateNode[],
    async script(ctx: any) {
      function recalculate() {}
      function log() {}
      return { recalculate, log };
    }
  });
  return renderAppAsync({
    page,
    components: { Field: fieldChild() } as never,
    modules: { m1: "/m1.mjs", m2: "/m2.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
  });
}

function changeAttribute(html: string): string {
  const matches = html.match(/data-rx-on-change="[^"]*"/g) ?? [];
  expect(matches.length, "the root should carry exactly one change attribute: " + matches.join(" | ")).toBe(1);
  return matches[0];
}

describe("server: a parent's handler merges into a root that already listens", () => {
  it("keeps the root's handler and appends the parent's", async () => {
    const result = await renderPage([{ name: "change", handler: "recalculate", modifiers: [], native: true }]);
    const attribute = changeAttribute(String(result.html));
    expect(attribute).toContain("ownChange");
    expect(attribute).toContain("recalculate");
    expect(attribute.indexOf("ownChange")).toBeLessThan(attribute.indexOf("recalculate"));
  });

  it("keeps the root's handler and both of the parent's", async () => {
    const result = await renderPage([
      { name: "change", handler: "recalculate", modifiers: [], native: true },
      { name: "change", handler: "log", modifiers: [], native: true }
    ]);
    const attribute = changeAttribute(String(result.html));
    expect(attribute).toContain("ownChange");
    expect(attribute).toContain("recalculate");
    expect(attribute).toContain("log");
  });
});
