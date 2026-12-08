import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

// reference/api-index.md tells people to import the state and fetch composables from `resuxjs/runtime`, and
// reference/composables.md shows apiURL() called from a page. useGlobalState and apiURL existed only as
// setup-context methods, so the documented import failed the client build with MISSING_EXPORT.

describe("useGlobalState and apiURL are importable from the package", () => {
  it("runtime: both are exported as functions", async () => {
    const runtime = (await import("resuxjs/runtime")) as Record<string, unknown>;
    expect(typeof runtime.useGlobalState).toBe("function");
    expect(typeof runtime.apiURL).toBe("function");
    expect(typeof runtime.$fetch).toBe("function");
  });

  it("root: both are reachable from the package root", async () => {
    const root = (await import("resuxjs")) as Record<string, unknown>;
    expect(typeof root.useGlobalState).toBe("function");
    expect(typeof root.apiURL).toBe("function");
    expect(typeof root.$fetch).toBe("function");
  });

  it("names the composable when it is called outside a setup context", async () => {
    const runtime = (await import("resuxjs/runtime")) as Record<string, any>;
    expect(() => runtime.$fetch("/api/status")).toThrow(/\$fetch\(\) is only available/);
    expect(() => runtime.apiURL("/api/status")).toThrow(/apiURL\(\) is only available/);
    expect(() => runtime.useGlobalState("session")).toThrow(/useGlobalState\(\) is only available/);
  });

  it("a page calls the imported functions the way the docs show", async () => {
    const { useGlobalState, apiURL } = (await import("resuxjs/runtime")) as Record<string, any>;
    const page = defineComponent({
      id: "p1", name: "Page", file: "Page.vue", handlers: [],
      template: [{
        type: "element", tag: "p", attrs: [], events: [],
        children: [
          { type: "interpolation", expression: "hits", bindingId: "b0" },
          { type: "text", value: " " },
          { type: "interpolation", expression: "url", bindingId: "b1" }
        ]
      }] as TemplateNode[],
      async script() {
        const session = useGlobalState("session", () => ({ hits: 3 }));
        const url = apiURL("/api/status");
        return { hits: session.value.hits, url };
      }
    });
    const result = await renderAppAsync({
      page, components: {}, modules: { p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
    });
    expect(result.html).toContain(">3<");
    expect(result.html).toContain("/api/status");
  });
});
