import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

// v-for iterates arrays. `v-for="(value, key) in obj"` over a plain object rendered nothing at all, with no error
// and no warning, so an empty list looked like empty data. In development the render now names the expression and
// the file.

async function renderObjectFor(file = "pages/obj.vue") {
  const page = defineComponent({
    id: "p1", name: "Page", file, handlers: [],
    template: [{
      type: "element", tag: "ul", attrs: [], events: [],
      children: [{
        type: "element", tag: "li", attrs: [], events: [],
        for: { source: "obj", value: "value", index: "key", blockId: "b0" },
        children: [{ type: "interpolation", expression: "key", bindingId: "b1" }]
      }]
    }] as TemplateNode[],
    async script() {
      return { obj: { a: 1, b: 2 } };
    }
  });
  return renderAppAsync({
    page, components: {}, modules: { p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
  });
}

function objectForWarnings(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls
    .map((call) => String(call[0] ?? ""))
    .filter((line) => line.includes("rx-for"));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("v-for over a plain object is loud in development", () => {
  it("warns once, naming the expression and the file, and still renders nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await renderObjectFor();
    const lines = objectForWarnings(warn);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('rx-for="obj"');
    expect(lines[0]).toContain("pages/obj.vue");
    expect(lines[0]).toContain("arrays only");
    expect(result.html).not.toContain("<li");
  });

  it("does not repeat the same warning on a second render", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderObjectFor("pages/obj-twice.vue");
    await renderObjectFor("pages/obj-twice.vue");
    expect(objectForWarnings(warn)).toHaveLength(1);
  });

  it("stays quiet for an array, which is what v-for is for", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = defineComponent({
      id: "p2", name: "List", file: "pages/list.vue", handlers: [],
      template: [{
        type: "element", tag: "ul", attrs: [], events: [],
        children: [{
          type: "element", tag: "li", attrs: [], events: [],
          for: { source: "rows", value: "row", blockId: "b0" },
          children: [{ type: "interpolation", expression: "row", bindingId: "b1" }]
        }]
      }] as TemplateNode[],
      async script() {
        return { rows: ["a", "b"] };
      }
    });
    const result = await renderAppAsync({
      page, components: {}, modules: { p2: "/p2.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
    });
    expect(objectForWarnings(warn)).toHaveLength(0);
    expect(result.html).toContain(">a<");
  });
});
