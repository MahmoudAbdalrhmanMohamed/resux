import { describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, renderAppAsync, renderDocument, type TemplateNode, type VueIslandRenderer } from "resuxjs/runtime";

// The boundary this pins: outside an island the framework decides what a bound attribute renders as, and inside an
// island Vue does, because the island's markup comes from Vue's own server renderer and the framework passes it through
// untouched. The three values that make the difference visible are the string "false", the real boolean false, and the
// string "true". Nothing here changes either renderer; it records what each one does today so a change to one is caught.

const bound = (name: string, value: string): TemplateNode => ({ name, kind: "dynamic", value, bindingId: `b-${name}` } as never);

function page(children: TemplateNode[]): ReturnType<typeof defineComponent> {
  return defineComponent({
    id: "island-boundary-page",
    name: "IslandBoundaryPage",
    file: "IslandBoundaryPage.vue",
    handlers: [],
    async script() {
      return { stringFalse: "false", realFalse: false, stringTrue: "true" };
    },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children }] as TemplateNode[],
  });
}

const cases: TemplateNode[] = [
  {
    type: "element",
    tag: "div",
    attrs: [bound("data-open", "stringFalse")],
    events: [],
    children: [{ type: "text", value: "a" }],
  },
  {
    type: "element",
    tag: "div",
    attrs: [bound("hidden", "realFalse")],
    events: [],
    children: [{ type: "text", value: "b" }],
  },
  {
    type: "element",
    tag: "div",
    attrs: [bound("data-open", "stringTrue")],
    events: [],
    children: [{ type: "text", value: "c" }],
  },
] as TemplateNode[];

const attrsOf = (html: string, needle: string): string => {
  const index = html.indexOf(needle);
  expect(index).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<", index);
  return html.slice(open, html.indexOf(">", index) + 1);
};

describe("a bound attribute outside and inside an island", () => {
  it("renders the framework's rule outside an island", async () => {
    const result = await renderApp({
      page: page(cases),
      route: { path: "/", params: {}, query: {} },
    });
    const html = result.html;
    // A non-boolean attribute keeps the string "false", because the client patch writes that same string.
    expect(attrsOf(html, ">a<")).toContain('data-open="false"');
    // A real boolean attribute is absent when it is false, because its presence is the value. The binding marker that
    // names it stays, so the assertion is about the attribute itself rather than the substring.
    expect(attrsOf(html, ">b<")).not.toMatch(/\shidden[=\s>]/);
    expect(attrsOf(html, ">c<")).toContain('data-open="true"');
  }, 30000);

  it("leaves the island's own markup to Vue and keeps the framework rule on the container", async () => {
    // The renderer stands in for Vue's server renderer: what it returns is served as-is, so the fixture asserts that the
    // framework does not rewrite it, and that the container's own bound attributes follow the framework rule.
    const renderer: VueIslandRenderer = async () => '<div class="widget" data-open="false" data-empty="">w</div>';
    const islandPage = defineComponent({
      id: "island-boundary-island-page",
      name: "IslandBoundaryIslandPage",
      file: "IslandBoundaryIslandPage.vue",
      handlers: [],
      async script() {
        return { stringFalse: "false" };
      },
      template: [{
        type: "element",
        tag: "VueIsland",
        events: [],
        attrs: [
          { name: "name", kind: "static", value: "Widget" },
          bound("data-open", "stringFalse"),
        ],
        children: [],
      }] as TemplateNode[],
    });
    const result = await renderAppAsync({
      page: islandPage,
      modules: { "island-boundary-island-page": "/p.mjs" },
      vueIslands: { Widget: "/__resux/vue-islands/Widget.mjs" },
      vueIslandRenderers: { Widget: renderer },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
    });
    // Today a bound attribute on the island element itself is not rendered: the container carries the island's name,
    // trigger, props and hydration marker only, so an attribute there reaches neither the container nor the island.
    const container = attrsOf(result.html, 'data-rx-vue-island="Widget"');
    expect(container).toContain('data-rx-vue-props="{}"');
    expect(container).not.toContain("data-open");
    // The island's own markup is passed through exactly as Vue rendered it, including an attribute the framework would
    // have dropped if it had rendered that node itself.
    expect(result.html).toContain('<div class="widget" data-open="false" data-empty="">w</div>');
  }, 30000);

  it("reports a snapshot target inside an island and says nothing about one beside it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const renderer: VueIslandRenderer = async () => '<span id="inside-badge">0</span>';
    const meta = {
      snapshot: [
        { key: "nun-cart", path: "count", target: "#inside-badge" },
        { key: "nun-cart", path: "count", target: "#beside-badge" },
      ],
    };
    const islandPage = defineComponent({
      id: "island-boundary-snapshot-page",
      name: "IslandBoundarySnapshotPage",
      file: "IslandBoundarySnapshotPage.vue",
      handlers: [],
      async script() {
        return { count: 0 };
      },
      template: [
        {
          type: "element",
          tag: "VueIsland",
          events: [],
          attrs: [{ name: "name", kind: "static", value: "Widget" }],
          children: [],
        },
        {
          type: "element",
          tag: "span",
          attrs: [{ name: "id", kind: "static", value: "beside-badge" }],
          events: [],
          children: [{ type: "text", value: "0" }],
        },
      ] as TemplateNode[],
    });
    const result = await renderAppAsync({
      page: islandPage,
      modules: { "island-boundary-snapshot-page": "/p.mjs" },
      vueIslands: { Widget: "/__resux/vue-islands/Widget.mjs" },
      vueIslandRenderers: { Widget: renderer },
      pageMeta: meta as never,
      route: { path: "/cart", params: {}, query: {}, fullPath: "/cart" } as never,
    });
    const html = renderDocument(result, "Cart");
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    error.mockRestore();
    // Inside the island: the value is Vue's, so a snapshot there is reported.
    expect(message).toContain("#inside-badge");
    expect(message).toContain("island");
    // Beside it: plain static markup, which is what a snapshot is for, so nothing is said.
    expect(message).not.toContain("#beside-badge");
    expect(html).toContain('id="beside-badge"');
  }, 30000);
});
