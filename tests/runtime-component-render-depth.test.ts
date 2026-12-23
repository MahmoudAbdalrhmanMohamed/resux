import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

// A component that draws itself, or two that draw each other, used to render until the heap ran out: the process died
// with nothing a request could answer. drawsTag closes the short-name path (a short name that resolves back to the
// component drawing it is an error there); these tests cover the exact-name path, where a tag can legitimately name a
// component that names it back.
//
// The ceiling is a ceiling on nesting, not a stack measurement: legitimate recursion was measured to depth 3,000, and
// 5,000 sits above it with margin. A cycle is infinite, so any finite ceiling catches it.

const element = (tag: string, children: TemplateNode[] = []): TemplateNode =>
  ({ type: "element", tag, attrs: [], events: [], children }) as TemplateNode;

const text = (value: string): TemplateNode => ({ type: "text", value }) as TemplateNode;

function component(name: string, id: string, template: TemplateNode[]) {
  return defineComponent({
    id,
    name,
    file: `${name}.vue`,
    handlers: [],
    template,
    async script() {
      return {};
    },
  });
}

function page(template: TemplateNode[]) {
  return defineComponent({
    id: "page",
    name: "Page",
    file: "Page.vue",
    handlers: [],
    template,
    async script() {
      return {};
    },
  });
}

async function render(pageDefinition: ReturnType<typeof page>, components: Record<string, unknown>) {
  const modules: Record<string, string> = { page: "/page.mjs" };
  for (const [name, definition] of Object.entries(components)) {
    modules[(definition as { id: string }).id] = `/${name}.mjs`;
  }
  const result = await renderAppAsync({
    page: pageDefinition,
    components: components as never,
    modules,
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return result.html;
}

// A chain of distinct components, each drawing the next by exact name: legitimate nesting with no cycle.
function chain(length: number) {
  const components: Record<string, unknown> = {};
  for (let index = 0; index < length; index += 1) {
    const name = `Level${index}`;
    const next = index + 1 < length ? [element(`Level${index + 1}`)] : [text("deep")];
    components[name] = component(name, `c${index}`, [element("div", next)]);
  }
  return components;
}

describe("component render depth", () => {
  it("rejects mutual recursion with an error that names the chain, and renders the next page", async () => {
    const components = {
      NodeA: component("NodeA", "a", [element("div", [element("NodeB")])]),
      NodeB: component("NodeB", "b", [element("div", [element("NodeA")])]),
    };

    await expect(render(page([element("NodeA")]), components)).rejects.toThrow(
      /Component render depth exceeded 5000: .*NodeA -> NodeB -> NodeA/,
    );

    // The failure is an error a request can answer, not a process that dies: the next render in the same process works.
    const html = await render(page([element("main", [text("still here")])]), {});
    expect(html).toContain("still here");
  }, 120_000);

  it("renders legitimate recursion at depth 50", async () => {
    const html = await render(page([element("Level0")]), chain(50));
    expect(html).toContain("deep");
    // Every level really rendered, one inside the next: the count is what makes this a depth test rather than a test
    // that a tag was ignored.
    expect((html.match(/<div/g) ?? []).length).toBe(50);
  }, 120_000);

  it("renders legitimate recursion at depth 3,000, which is the depth measured before the ceiling was set", async () => {
    const html = await render(page([element("Level0")]), chain(3000));
    expect(html).toContain("deep");
    expect((html.match(/<div/g) ?? []).length).toBe(3000);
  }, 120_000);
});
